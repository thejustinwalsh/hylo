//! A Blitz document driven from JavaScript through a small C ABI.
//!
//! The tree lives here. JavaScript holds integer handles for the nodes it has
//! seen and releases them when its wrappers are collected. Every call must come
//! from the thread that created the document.
//!
//! Strings are UTF-8 pointer and length pairs. A returned string stays valid in
//! the document's scratch buffer until the next call.

use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}},
    time::Duration,
};

use anyrender::{AntiAliasing, PaintScene, RenderContext, Scene};
use blitz_dom::{ NodeData,
    Attribute, DocumentConfig, LocalName, NodeId, QualName, ScrollBehavior, Widget,
    node::{ComputedStyles, TextBrush, TextInputData}, ns,
};
use blitz_html::{HtmlDocument, HtmlProvider};
use blitz_paint::paint_scene;
use blitz_traits::{
    navigation::{NavigationOptions, NavigationProvider},
    net::{Bytes, NetHandler, NetProvider, Request, Url},
    shell::{ColorScheme, Viewport},
    time::Timestamp,
};
use peniko::{
    BlendMode, Compose, Fill, Mix,
    color::palette::css::BLACK,
    kurbo::{Affine, Rect},
};

use parley_web::{Affinity, TextEditorDriver};
use style_dom::ElementState;

mod backdrop;
#[macro_use]
mod api;
mod boxes;
mod cover;
mod cssom;
#[cfg(any(target_os = "ios", all(test, target_os = "macos")))]
mod core_text;
mod emoji;
mod events;
mod filters;
mod history;
mod net;
mod renderer;
mod outline;
mod style_settings;
#[cfg(feature = "shared-gpu")]
mod shared;
#[cfg(any(feature = "shared-gpu", test))]
mod worker;
#[cfg(any(feature = "shared-gpu", test))]
mod damage;
use blitz_traits::events::{BlitzDataTransferArc, BlitzPointerId};
use events::{Listener, Shell};
use backdrop::{Backdrop, Layer};
use filters::Filters;
use renderer::Renderer;
use style::computed_values::visibility::T as Visibility;
use style::url::ComputedUrl;
use style::values::computed::Image;

/// A canvas whose pixels are presented underneath the document. It erases what
/// was painted before it, so the host sees the game exactly where the canvas is
/// in paint order and the elements after it stay on top.
///
/// With `object-fit` the picture can be smaller than the canvas, whose background then
/// shows beside it. The hole is that part of the content box: left, top, right, bottom.
struct Cutout(Hole);
type Hole = Arc<Mutex<Option<[f64; 4]>>>;

impl Widget for Cutout {
    fn handles_events(&self) -> bool {
        false
    }
    fn paint(
        &mut self,
        _: &mut dyn RenderContext,
        _: &ComputedStyles,
        width: u32,
        height: u32,
        _: f64,
    ) -> Scene {
        let whole = Rect::new(0., 0., f64::from(width), f64::from(height));
        let hole = *self.0.lock().unwrap();
        let area = hole.map_or(whole, |[left, top, right, bottom]| Rect::new(left, top, right, bottom));
        let mut scene = Scene::new();
        scene.push_layer(
            Fill::NonZero,
            BlendMode::new(Mix::Normal, Compose::DestOut),
            1.0,
            Affine::IDENTITY,
            &area,
            None,
            None,
        );
        scene.fill(Fill::NonZero, Affine::IDENTITY, BLACK, None, &area, AntiAliasing::Disabled);
        scene.pop_layer();
        scene
    }
}

/// The name of a font file that the bundler saved for a URL: 64-bit FNV-1a.
fn hash(url: &str) -> u64 {
    url.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3)
    })
}

/// What the document waits for from the network. JavaScript downloads it.
#[derive(Default)]
struct Downloads {
    last: u32,
    asked: VecDeque<(u32, String)>,
    handlers: HashMap<u32, (String, Box<dyn NetHandler>)>,
}

/// Decodes downloads on a few threads, because a large picture takes longer than a frame.
#[derive(Default)]
struct Decoder {
    jobs: Mutex<(VecDeque<(String, Bytes, Box<dyn NetHandler>)>, usize)>,
    /// Set when a file is decoded, which the document has yet to use.
    arrived: AtomicBool,
}

impl Decoder {
    /// Each picture needs memory while it is decoded, so a page with many gets them in turn.
    const THREADS: usize = 3;

    fn add(self: &Arc<Self>, address: String, bytes: Bytes, handler: Box<dyn NetHandler>) {
        let mut jobs = self.jobs.lock().unwrap();
        jobs.0.push_back((address, bytes, handler));
        if jobs.1 < Self::THREADS {
            let decoder = self.clone();
            if std::thread::Builder::new().spawn(move || decoder.run()).is_ok() {
                jobs.1 += 1;
            }
        }
    }

    fn run(&self) {
        loop {
            let (address, bytes, handler) = {
                let mut jobs = self.jobs.lock().unwrap();
                match jobs.0.pop_front() {
                    Some(job) => job,
                    None => {
                        jobs.1 -= 1;
                        return;
                    }
                }
            };
            let shown: String = address.chars().take(200).collect();
            let decode = std::panic::AssertUnwindSafe(|| handler.bytes(address, bytes));
            if std::panic::catch_unwind(decode).is_err() {
                eprintln!("{shown} failed to load: its decoder stopped");
            }
            self.arrived.store(true, Ordering::Release);
        }
    }
}

/// Loads the images and fonts of a document from `data:` URLs, and from the files beside the
/// page. What the build did not save goes to `downloads`. Blitz decodes them.
struct PageFiles {
    root: Option<PathBuf>,
    /// Set when a file was read, which the document has yet to use.
    loaded: Arc<AtomicBool>,
    downloads: Arc<Mutex<Downloads>>,
}

impl PageFiles {
    fn saved(&self, url: &Url) -> Option<PathBuf> {
        let name = format!("hylo-fonts/{:016x}", hash(url.as_str()));
        Some(self.root.as_ref()?.join(name)).filter(|path| path.is_file())
    }

    fn read(&self, request: &Request) -> Result<Vec<u8>, String> {
        let url = &request.url;
        match url.scheme() {
            "data" => data_url::DataUrl::process(url.as_str())
                .map_err(|error| format!("{error:?}"))?
                .decode_to_vec()
                .map(|(bytes, _)| bytes)
                .map_err(|error| format!("{error:?}")),
            "http" | "https" => {
                let path = self.saved(url).ok_or("the build did not add it to the app")?;
                std::fs::read(path).map_err(|error| error.to_string())
            }
            "file" => {
                let path = url.to_file_path().map_err(|()| "not a local file")?;
                let path = path.canonicalize().map_err(|error| error.to_string())?;
                match &self.root {
                    Some(root) if path.starts_with(root) => {
                        std::fs::read(path).map_err(|error| error.to_string())
                    }
                    _ => Err("the file is outside the page's folder".into()),
                }
            }
            scheme => Err(format!("{scheme}: URLs do not load in a document")),
        }
    }
}

impl NetProvider for PageFiles {
    fn fetch(&self, _: usize, request: Request, handler: Box<dyn NetHandler>) {
        #[cfg(test)]
        assert!(!request.url.path().ends_with("/panic-on-purpose"));
        let url = request.url.to_string();
        // The page would wait for a stylesheet, and only the build translates one.
        let sheet = request.headers.get("accept").is_some_and(|kinds| kinds.as_bytes().starts_with(b"text/css"));
        if matches!(request.url.scheme(), "http" | "https") && !sheet && self.saved(&request.url).is_none() {
            let mut downloads = self.downloads.lock().unwrap();
            downloads.last += 1;
            let id = downloads.last;
            downloads.asked.push_back((id, url.clone()));
            downloads.handlers.insert(id, (url, handler));
            return;
        }
        self.loaded.store(true, Ordering::Relaxed);
        match self.read(&request) {
            Ok(bytes) => handler.bytes(url, Bytes::from(bytes)),
            Err(error) => {
                let shown: String = url.chars().take(200).collect();
                eprintln!("{shown} failed to load: {error}");
                handler.error(url, error);
            }
        }
    }
}

pub struct Dom {
    doc: HtmlDocument,
    /// With a device of its own, for `dom_layer`.
    renderer: Option<Renderer>,
    #[cfg(feature = "shared-gpu")]
    shared: Option<shared::Shared>,
    net: net::Net,
    emoji: emoji::Emoji,
    filters: Filters,
    size: (u32, u32),
    scale: f32,
    layers: Vec<Layer>,
    /// Whether each layer differs from its previous pixels.
    changed: Vec<bool>,
    dirty: bool,
    laid_out: bool,
    /// Whether the last layout or its scene ended in a panic.
    broken: bool,
    /// See `PageFiles`.
    loaded: Arc<AtomicBool>,
    downloads: Arc<Mutex<Downloads>>,
    decoder: Arc<Decoder>,
    now: Duration,
    nodes: HashMap<u32, NodeId>,
    handles: HashMap<NodeId, u32>,
    next: u32,
    text: String,
    listener: Option<Listener>,
    shell: Arc<Shell>,
    links: Arc<Links>,
    /// What the player drags over the page.
    drag: Option<BlitzDataTransferArc>,
    /// Whether the player last used the keyboard, so that focus shows.
    keyboard: bool,
    history: history::History,
    hole: Hole,
}

fn html_name(name: &str) -> QualName {
    QualName::new(None, ns!(html), LocalName::from(name))
}

fn attr_name(name: &str) -> QualName {
    QualName::new(None, ns!(), LocalName::from(name))
}

unsafe fn str_arg<'a>(ptr: *const u8, len: usize) -> &'a str {
    if len == 0 {
        return "";
    }
    // SAFETY: the caller passes a live buffer of `len` bytes for this call.
    std::str::from_utf8(unsafe { std::slice::from_raw_parts(ptr, len) }).unwrap_or("")
}

/// Paths that each end with a zero byte.
fn file_paths(text: &str) -> Vec<PathBuf> {
    text.split_terminator('\0').map(PathBuf::from).collect()
}

/// The links that pages in an `<iframe>` follow. JavaScript follows those of the page itself.
#[derive(Default)]
struct Links(Mutex<Option<String>>);

impl NavigationProvider for Links {
    fn navigate_to(&self, options: NavigationOptions) {
        *self.0.lock().unwrap() = Some(options.url.to_string());
    }
}

/// The byte offset of an offset in UTF-16 units.
fn byte_at(text: &str, units: u32) -> usize {
    let mut count = 0;
    text.char_indices()
        .find(|(_, c)| { let at = count; count += c.len_utf16() as u32; at >= units })
        .map_or(text.len(), |(index, _)| index)
}

/// A CSS replacement still has a box, but its DOM descendants do not.
fn replaces_descendant_boxes(node: &blitz_dom::Node, subject: NodeId) -> bool {
    node.id != subject
        && node.element_data().is_some_and(|element| element.content_image().is_some())
}

#[test]
fn css_content_image_accessibility_follows_replacement() {
    let mut doc = HtmlDocument::from_html(
        r#"<div id="owner" aria-label="ARIA label"><button id="child">Original child</button></div>"#,
        DocumentConfig::default(),
    );
    let owner = doc.query_selector("#owner").unwrap().unwrap();
    let child = doc.query_selector("#child").unwrap().unwrap();
    let frame = Timestamp::from_duration(Duration::ZERO);
    doc.resolve_frame(frame);
    assert!(doc.set_focus_to(child));
    let tree = doc.build_accessibility_tree();
    assert_eq!(tree.focus.0, child.as_u64());
    assert!(tree.nodes.iter().any(|(id, _)| id.0 == child.as_u64()));

    doc.mutate().set_attribute(
        owner,
        attr_name("style"),
        r#"content: url("data:image/svg+xml,%3Csvg/%3E") / "CSS alternative""#,
    );
    doc.resolve_frame(frame);
    let tree = doc.build_accessibility_tree();
    let row = &tree.nodes.iter().find(|(id, _)| id.0 == owner.as_u64()).unwrap().1;
    assert_eq!(format!("{:?}", row.role()), "Image");
    assert_eq!(row.label(), Some("CSS alternative"));
    assert!(!tree.nodes.iter().any(|(id, _)| id.0 == child.as_u64()));
    assert_eq!(doc.query_selector("#child").unwrap(), Some(child));
    assert_eq!(tree.focus.0, u64::MAX);

    doc.mutate().set_attribute(owner, attr_name("style"), "content: none");
    doc.resolve_frame(frame);
    let tree = doc.build_accessibility_tree();
    let row = &tree.nodes.iter().find(|(id, _)| id.0 == owner.as_u64()).unwrap().1;
    assert_eq!(row.label(), Some("ARIA label"));
    assert!(tree.nodes.iter().any(|(id, _)| id.0 == child.as_u64()));
}

#[test]
fn css_content_image_accessibility_preserves_a_link_role_and_name() {
    let mut doc = HtmlDocument::from_html(
        r##"<a id="link" href="#target">Link text</a>"##,
        DocumentConfig::default(),
    );
    let link = doc.query_selector("#link").unwrap().unwrap();
    let frame = Timestamp::from_duration(Duration::ZERO);
    let image = r#"content: url("data:image/svg+xml,%3Csvg/%3E")"#;
    for (alternative, expected) in [("", "Link text"), (r#" / "CSS alt""#, "CSS alt")] {
        doc.mutate().set_attribute(link, attr_name("style"), &format!("{image}{alternative}"));
        doc.resolve_frame(frame);
        let tree = doc.build_accessibility_tree();
        let row = &tree.nodes.iter().find(|(id, _)| id.0 == link.as_u64()).unwrap().1;
        assert_eq!(format!("{:?}", row.role()), "Link");
        assert_eq!(row.label(), Some(expected));
        assert!(row.children().is_empty());
    }
}

impl Dom {
    fn hold(&mut self, node: NodeId) -> u32 {
        if let Some(handle) = self.handles.get(&node) {
            return *handle;
        }
        let handle = self.next;
        self.next += 1;
        self.handles.insert(node, handle);
        self.nodes.insert(handle, node);
        handle
    }

    fn node(&self, handle: u32) -> Option<NodeId> {
        self.nodes.get(&handle).copied()
    }

    /// Whether an element is in the page and not hidden. Blitz keeps the last layout of one
    /// that is, or whose parent is.
    fn has_box(&self, handle: u32) -> bool {
        let Some(subject) = self.node(handle) else { return false };
        let mut at = Some(subject);
        while let Some(node) = at.and_then(|id| self.doc.get_node(id)) {
            if node.id == self.doc.root_node().id {
                return true;
            }
            if replaces_descendant_boxes(node, subject)
                || node.primary_styles().is_some_and(|style| style.get_box().display.is_none())
            {
                return false;
            }
            at = node.parent;
        }
        false
    }

    /// The inline root around a text, and where in the root's text an offset is.
    fn text_place(&self, handle: u32, units: u32) -> Option<(NodeId, usize)> {
        let id = self.node(handle)?;
        let node = self.doc.get_node(id)?;
        let NodeData::Text(data) = &node.data else { return None };
        let root = node.inline_root_ancestor()?;
        let layout = root.element_data()?.inline_layout_data.as_ref()?;
        Some((root.id, layout.offset_map.layout_offset(id.as_u64(), byte_at(&data.content, units))?))
    }

    /// The handle of the text at a place in an inline root, and the UTF-16 offset in it.
    fn text_source(&mut self, root: NodeId, offset: usize, side: Affinity) -> Option<(u32, u32)> {
        let layout = self.doc.get_node(root)?.element_data()?.inline_layout_data.as_ref()?;
        let (id, at) = layout.offset_map.source_position(offset, side)?;
        let id = NodeId::from_u64(id);
        let NodeData::Text(data) = &self.doc.get_node(id)?.data else { return None };
        let units = data.content.get(..at)?.encode_utf16().count() as u32;
        Some((self.hold(id), units))
    }

    fn element_at(&mut self, x: f32, y: f32) -> u32 {
        let mut hit = self.doc.hit(x, y).map(|hit| hit.node_id);
        while let Some(id) = hit {
            let Some(node) = self.doc.get_node(id) else { return 0 };
            if node.is_element() && !node.is_anonymous() && !events::is_part(node) {
                return self.hold(id);
            }
            hit = node.parent;
        }
        0
    }

    fn text_input(&self, handle: u32) -> Option<&TextInputData> {
        self.doc.get_node(self.node(handle)?)?.element_data()?.text_input_data()
    }

    /// Change the text or the selection of a text field, and keep the caret in view.
    fn edit(&mut self, handle: u32, change: impl FnOnce(&mut TextEditorDriver<TextBrush>)) {
        self.layout();
        let Some(id) = self.node(handle) else { return };
        self.doc.with_text_input(id, |mut driver| {
            change(&mut driver);
            driver.refresh_layout();
        });
        let Some(node) = self.doc.get_node_mut(id) else { return };
        let layout = node.final_layout();
        let (width, height) = (layout.content_box_width(), layout.content_box_height());
        if let Some(input) = node.element_data_mut().and_then(|el| el.text_input_data_mut()) {
            input.clamp_scroll_offset(width, height);
        }
        // Only the pixels change.
        self.dirty = true;
    }

    fn touch(&mut self) {
        self.dirty = true;
        self.laid_out = false;
    }

    fn layout(&mut self) {
        if self.decoder.arrived.swap(false, Ordering::Acquire) {
            self.touch();
        }
        if !self.laid_out {
            // The styles can ask for an image, which is there at once. A second pass uses it.
            let done = self.net.catch(|| {
                for _ in 0..2 {
                    self.loaded.store(false, Ordering::Relaxed);
                    self.doc.resolve_frame(Timestamp::from_duration(self.now));
                    if !self.loaded.load(Ordering::Relaxed) {
                        break;
                    }
                }
            });
            self.broken = done.is_none();
            self.laid_out = true;
        }
    }

    /// Free the detached tree containing `node` when JavaScript can no longer
    /// reach any part of it.
    fn collect(&mut self, node: NodeId) {
        let mut root = node;
        while let Some(parent) = self.doc.get_node(root).and_then(|n| n.parent) {
            root = parent;
        }
        if root == self.doc.root_node().id || self.doc.get_node(root).is_none() {
            return;
        }
        let mut pending = vec![root];
        while let Some(id) = pending.pop() {
            if self.handles.contains_key(&id) {
                return;
            }
            if let Some(node) = self.doc.get_node(id) {
                pending.extend(node.children.iter().copied());
            }
        }
        self.doc.mutate().remove_and_drop_node(root);
    }

    fn clear(&mut self, node: NodeId) {
        let children = self.doc.mutate().child_ids(node);
        for child in children {
            self.doc.mutate().remove_node(child);
            self.collect(child);
        }
    }

    fn return_text(&mut self, text: String, len: *mut usize) -> *const u8 {
        self.text = text;
        // SAFETY: `len` points to a caller-owned word.
        unsafe { *len = self.text.len() };
        self.text.as_ptr()
    }
}

/// # Safety
/// `html` and `base` must point to `len` and `base_len` readable bytes. `base` is
/// the file URL of the page, or empty when the document has no files.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_new(
    html: *const u8,
    len: usize,
    base: *const u8,
    base_len: usize,
    width: u32,
    height: u32,
    scale: f32,
) -> *mut Dom {
    let html = unsafe { str_arg(html, len) };
    let base = unsafe { str_arg(base, base_len) };
    let root = Url::parse(base)
        .ok()
        .and_then(|url| url.to_file_path().ok())
        .and_then(|page| page.parent()?.canonicalize().ok());
    style_settings::switch_on();
    net::keep_place();
    let shell = Arc::new(Shell::default());
    let links = Arc::new(Links::default());
    let loaded = Arc::new(AtomicBool::new(false));
    let downloads = Arc::new(Mutex::new(Downloads::default()));
    let config = DocumentConfig {
        shell_provider: Some(shell.clone()),
        navigation_provider: Some(links.clone()),
        viewport: Some(Viewport::new(width, height, scale, ColorScheme::Light)),
        html_parser_provider: Some(Arc::new(HtmlProvider)),
        net_provider: Some(Arc::new(PageFiles {
            root,
            loaded: loaded.clone(),
            downloads: downloads.clone(),
        })),
        base_url: (!base.is_empty()).then(|| base.to_owned()),
        ..Default::default()
    };
    Box::into_raw(Box::new(Dom {
        doc: HtmlDocument::from_html(html, config),
        // The host can share its device before the first paint.
        renderer: (!cfg!(feature = "shared-gpu")).then(|| Renderer::new(width, height)),
        #[cfg(feature = "shared-gpu")]
        shared: None,
        net: Default::default(),
        emoji: Default::default(),
        filters: Filters::default(),
        size: (width, height),
        scale,
        layers: Vec::new(),
        changed: Vec::new(),
        dirty: true,
        laid_out: false,
        broken: false,
        loaded,
        downloads,
        decoder: Default::default(),
        now: Duration::ZERO,
        nodes: HashMap::new(),
        handles: HashMap::new(),
        next: 1,
        text: String::new(),
        listener: None,
        shell,
        links,
        drag: None,
        keyboard: true,
        history: Default::default(),
        hole: Hole::default(),
    }))
}

/// # Safety
/// `dom` must come from [`dom_new`] and must not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_free(dom: *mut Dom) {
    if !dom.is_null() {
        let dom = unsafe { Box::from_raw(dom) };
        dom.decoder.jobs.lock().unwrap().0.clear();
    }
}

/// Decode to straight-alpha RGBA. Returns null when the format is unsupported,
/// otherwise a buffer of `size[0] * size[1] * 4` bytes for [`image_free`].
///
/// # Safety
/// `bytes` must point to `len` readable bytes and `size` to two words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn image_decode(bytes: *const u8, len: usize, size: *mut u32) -> *mut u8 {
    let bytes = unsafe { std::slice::from_raw_parts(bytes, len) };
    let Ok(image) = image::load_from_memory(bytes) else {
        return std::ptr::null_mut();
    };
    let image = image.into_rgba8();
    unsafe {
        *size = image.width();
        *size.add(1) = image.height();
    }
    Box::into_raw(image.into_raw().into_boxed_slice()).cast()
}

/// # Safety
/// `pixels` must come from [`image_decode`] with `len` bytes, and is freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn image_free(pixels: *mut u8, len: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pixels, len)) });
}

api! {
    fn dom_release(dom, handle: u32) {
        if let Some(node) = dom.nodes.remove(&handle) {
            dom.handles.remove(&node);
            dom.collect(node);
        }
    }

    fn dom_resize(dom, width: u32, height: u32, scale: f32, dark: bool) {
        dom.size = (width, height);
        dom.scale = scale;
        dom.layers.clear();
        #[cfg(feature = "shared-gpu")]
        if let Some(shared) = &mut dom.shared { shared.invalidate(); }
        let scheme = if dark { ColorScheme::Dark } else { ColorScheme::Light };
        dom.doc.set_viewport(Viewport::new(width, height, scale, scheme));
        if let Some(renderer) = &mut dom.renderer {
            renderer.resize(width, height);
        }
        dom.touch();
    }

    fn dom_create_element(dom, name: *const u8, len: usize) -> u32 {
        let name = html_name(unsafe { str_arg(name, len) });
        let node = dom.doc.mutate().create_element(name, Vec::<Attribute>::new());
        dom.hold(node)
    }

    fn dom_create_text(dom, text: *const u8, len: usize) -> u32 {
        let node = dom.doc.mutate().create_text_node(unsafe { str_arg(text, len) });
        dom.hold(node)
    }

    fn dom_create_comment(dom, text: *const u8, len: usize) -> u32 {
        let node = dom.doc.mutate().create_comment_node(unsafe { str_arg(text, len) });
        dom.hold(node)
    }

    /// Insert before `anchor`, or append when it is 0.
    fn dom_insert(dom, parent: u32, child: u32, anchor: u32) {
        let (Some(parent), Some(child)) = (dom.node(parent), dom.node(child)) else { return };
        let anchor = dom.node(anchor);
        let mut mutator = dom.doc.mutate();
        if mutator.node_has_parent(child) {
            mutator.remove_node(child);
        }
        match anchor {
            Some(anchor) => mutator.insert_nodes_before(anchor, &[child]),
            None => mutator.append_children(parent, &[child]),
        }
        drop(mutator);
        dom.touch();
    }

    fn dom_remove(dom, handle: u32) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.mutate().remove_node(node);
        dom.touch();
    }

    fn dom_set_attribute(dom, handle: u32, name: *const u8, name_len: usize, value: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        let (name, value) = unsafe { (str_arg(name, name_len), str_arg(value, len)) };
        dom.doc.mutate().set_attribute(node, attr_name(name), value);
        dom.touch();
    }

    fn dom_remove_attribute(dom, handle: u32, name: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.mutate().clear_attribute(node, attr_name(unsafe { str_arg(name, len) }));
        dom.touch();
    }

    /// Returns null when the attribute is absent.
    fn dom_get_attribute(dom, handle: u32, name: *const u8, name_len: usize, len: *mut usize) -> *const u8 {
        let name = LocalName::from(unsafe { str_arg(name, name_len) });
        let value = dom.node(handle)
            .and_then(|node| dom.doc.get_node(node))
            .and_then(|node| node.attr(name))
            .map(str::to_owned);
        match value {
            Some(value) => dom.return_text(value, len),
            None => std::ptr::null(),
        }
    }

    fn dom_tag(dom, handle: u32, len: *mut usize) -> *const u8 {
        let tag = dom.node(handle)
            .and_then(|node| dom.doc.get_node(node))
            .map_or(String::new(), |node| match (&node.data, node.element_data()) {
                (NodeData::Comment { .. }, _) => "#comment".into(),
                (_, Some(element)) => element.name.local.to_string(),
                _ => String::new(),
            });
        dom.return_text(tag, len)
    }

    /// The CSS name of the pointer's shape at its place, or `none`.
    ///
    /// Each image of the cursor has a line after the name: its hotspot and its address.
    fn dom_cursor(dom, len: *mut usize) -> *const u8 {
        let name = dom.doc.get_cursor().map_or("none", |cursor| cursor.name());
        let mut text = name.to_owned();
        let node = dom.doc.get_hover_node_id().and_then(|id| dom.doc.get_node(id));
        if let Some(style) = node.and_then(|node| node.primary_styles()) {
            for cursor in style.get_cursor().images.iter() {
                if let Image::Url(ComputedUrl::Valid(url)) = &cursor.image {
                    let (x, y) = (cursor.hotspot_x, cursor.hotspot_y);
                    text += &format!("\n{x} {y} {}", url.as_str());
                }
            }
        }
        dom.return_text(text, len)
    }

    /// `textContent`: replace the children of an element, or the data of a text node.
    fn dom_set_text(dom, handle: u32, text: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        let text = unsafe { str_arg(text, len) };
        let is_text = |dom: &Dom, id| dom.doc.get_node(id).is_some_and(|n| n.is_text_node());
        let is_comment = |dom: &Dom, id| {
            dom.doc.get_node(id).is_some_and(|n| matches!(n.data, NodeData::Comment { .. }))
        };
        let children = dom.doc.mutate().child_ids(node);
        let target = match children[..] {
            _ if is_text(dom, node) => Some(node),
            _ if is_comment(dom, node) => {
                return dom.doc.mutate().set_node_text(node, text);
            }
            [only] if !text.is_empty() && is_text(dom, only) => Some(only),
            _ => None,
        };
        if let Some(target) = target {
            if dom.doc.get_node(target).is_some_and(|n| n.text_content() == text) {
                return;
            }
            dom.doc.mutate().set_node_text(target, text);
        } else {
            if children.is_empty() && text.is_empty() {
                return;
            }
            dom.clear(node);
            if !text.is_empty() {
                let mut mutator = dom.doc.mutate();
                let child = mutator.create_text_node(text);
                mutator.append_children(node, &[child]);
            }
        }
        dom.touch();
    }

    fn dom_get_text(dom, handle: u32, len: *mut usize) -> *const u8 {
        let text = dom.node(handle)
            .and_then(|node| dom.doc.get_node(node))
            .map_or(String::new(), |node| match &node.data {
                NodeData::Comment { contents } => contents.to_string(),
                _ => node.text_content(),
            });
        dom.return_text(text, len)
    }

    fn dom_set_inner_html(dom, handle: u32, html: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        dom.clear(node);
        dom.doc.mutate().set_inner_html(node, unsafe { str_arg(html, len) });
        dom.touch();
    }

    fn dom_parent(dom, handle: u32) -> u32 {
        match dom.node(handle).and_then(|node| dom.doc.get_node(node)).and_then(|n| n.parent) {
            Some(parent) => dom.hold(parent),
            None => 0,
        }
    }

    /// The top of the tree that a node is in.
    fn dom_root(dom, handle: u32) -> u32 {
        let Some(mut root) = dom.node(handle) else { return 0 };
        while let Some(parent) = dom.doc.get_node(root).and_then(|node| node.parent) {
            root = parent;
        }
        dom.hold(root)
    }

    /// Write up to `capacity` handles that JavaScript has of a node and of what is
    /// in it, and return their count.
    fn dom_held(dom, handle: u32, out: *mut u32, capacity: usize) -> usize {
        let mut pending = Vec::from_iter(dom.node(handle));
        let mut count = 0;
        while let Some(id) = pending.pop() {
            if let Some(handle) = dom.handles.get(&id) {
                if count < capacity {
                    // SAFETY: the caller supplies `capacity` words.
                    unsafe { *out.add(count) = *handle };
                }
                count += 1;
            }
            if let Some(node) = dom.doc.get_node(id) {
                pending.extend(node.children.iter().copied());
            }
        }
        count
    }

    /// The first match under `scope`, or 0. An invalid selector returns `u32::MAX`.
    fn dom_query_first(dom, scope: u32, selector: *const u8, len: usize) -> u32 {
        let scope = dom.node(scope).unwrap_or(dom.doc.root_node().id);
        match dom.doc.query_selector_in(scope, unsafe { str_arg(selector, len) }) {
            // Nothing follows a part of a file input that the page could mean instead.
            Ok(Some(found)) if dom.doc.get_node(found).is_some_and(events::is_part) => 0,
            Ok(found) => found.map_or(0, |node| dom.hold(node)),
            Err(_) => u32::MAX,
        }
    }

    fn dom_by_id(dom, id: *const u8, len: usize) -> u32 {
        let Some(found) = dom.doc.get_element_by_id(unsafe { str_arg(id, len) }) else { return 0 };
        // Blitz also knows the nodes that are not in the page.
        let mut root = found;
        while let Some(parent) = dom.doc.get_node(root).and_then(|node| node.parent) {
            root = parent;
        }
        if root == dom.doc.root_node().id { dom.hold(found) } else { 0 }
    }

    /// A node beside this one: the first or last child, or the next or previous sibling.
    /// Skips what is not an element with `elements`.
    fn dom_near(dom, handle: u32, place: u32, elements: bool) -> u32 {
        let Some(node) = dom.node(handle).and_then(|node| dom.doc.get_node(node)) else { return 0 };
        let fits = |node: &&blitz_dom::Node| {
            (!elements || node.is_element()) && !events::is_part(node)
        };
        let child = |id: &NodeId| dom.doc.get_node(*id);
        let found = match place {
            0 => node.children.iter().filter_map(child).find(fits),
            1 => node.children.iter().rev().filter_map(child).find(fits),
            _ => {
                let step = |node: &blitz_dom::Node| {
                    let next = if place == 2 { node.forward(1) } else { node.backward(1) };
                    next.and_then(|node| dom.doc.get_node(node.id))
                };
                std::iter::successors(step(node), |node| step(node)).find(fits)
            }
        };
        let found = found.map(|node| node.id);
        found.map_or(0, |node| dom.hold(node))
    }

    /// Write up to `capacity` child handles and return the child count.
    fn dom_children(dom, handle: u32, out: *mut u32, capacity: usize) -> usize {
        let Some(node) = dom.node(handle) else { return 0 };
        let mut children = dom.doc.mutate().child_ids(node);
        children.retain(|child| dom.doc.get_node(*child).is_none_or(|child| !events::is_part(child)));
        if children.len() <= capacity {
            for (index, child) in children.iter().enumerate() {
                let child = dom.hold(*child);
                // SAFETY: the caller supplies `capacity` words.
                unsafe { *out.add(index) = child };
            }
        }
        children.len()
    }

    /// Write up to `capacity` matches under `scope` and return the match count.
    /// An invalid selector returns `usize::MAX`.
    fn dom_query(dom, scope: u32, selector: *const u8, len: usize, out: *mut u32, capacity: usize) -> usize {
        let scope = dom.node(scope).unwrap_or(dom.doc.root_node().id);
        let Ok(found) = dom.doc.query_selector_all_in(scope, unsafe { str_arg(selector, len) }) else {
            return usize::MAX;
        };
        let mut found = found;
        found.retain(|node| dom.doc.get_node(*node).is_none_or(|node| !events::is_part(node)));
        for (index, node) in found.iter().take(capacity).enumerate() {
            let handle = dom.hold(*node);
            // SAFETY: the caller supplies `capacity` words.
            unsafe { *out.add(index) = handle };
        }
        found.len()
    }

    /// Whether an element matches a selector: 1, 0, or -1 for an invalid selector.
    fn dom_matches(dom, handle: u32, selector: *const u8, len: usize) -> i32 {
        let Some(node) = dom.node(handle) else { return 0 };
        match dom.doc.matches_selector(node, unsafe { str_arg(selector, len) }) {
            Ok(matches) => matches.into(),
            Err(_) => -1,
        }
    }

    /// Copy a node, and with `deep` everything inside it.
    fn dom_clone(dom, handle: u32, deep: bool) -> u32 {
        let Some(node) = dom.node(handle) else { return 0 };
        let copy = dom.doc.mutate().deep_clone_node(node);
        if !deep {
            dom.clear(copy);
        }
        dom.hold(copy)
    }

    /// The names of an element's attributes, one per line.
    fn dom_attribute_names(dom, handle: u32, len: *mut usize) -> *const u8 {
        let names = dom
            .node(handle)
            .and_then(|node| dom.doc.get_node(node)?.element_data())
            .map(|element| element.attrs().iter().map(|attr| attr.name.local.to_string()).collect::<Vec<_>>());
        dom.return_text(names.unwrap_or_default().join("\n"), len)
    }

    /// The scroll offset, the size of the content and the size of the box that
    /// shows it: left, top, width, height, width, height.
    fn dom_scroll(dom, handle: u32, out: *mut f64) {
        dom.layout();
        if !dom.has_box(handle) {
            // SAFETY: the caller supplies six values.
            unsafe { std::slice::from_raw_parts_mut(out, 6) }.fill(0.);
            return;
        }
        let Some(node) = dom.node(handle).and_then(|node| dom.doc.get_node(node)) else { return };
        let offset = node.scroll_offset();
        let values = [
            offset.x,
            offset.y,
            node.scroll_width().into(),
            node.scroll_height().into(),
            node.client_width().into(),
            node.client_height().into(),
        ];
        // SAFETY: the caller supplies six values.
        unsafe { std::slice::from_raw_parts_mut(out, 6) }.copy_from_slice(&values);
    }

    /// `behavior` is 0 for what the style says, 1 for at once and 2 for smooth.
    fn dom_scroll_to(dom, handle: u32, x: f64, y: f64, behavior: u32) {
        dom.layout();
        let Some(node) = dom.node(handle) else { return };
        dom.doc.scroll_to(node, x, y, match behavior {
            0 => ScrollBehavior::Auto,
            1 => ScrollBehavior::Instant,
            _ => ScrollBehavior::Smooth,
        });
        dom.touch();
    }

    /// A property as `getComputedStyle` gives it, after flushing style and layout.
    fn dom_computed(dom, handle: u32, name: *const u8, name_len: usize, len: *mut usize) -> *const u8 {
        dom.layout();
        let name = unsafe { str_arg(name, name_len) };
        let node = dom.node(handle).and_then(|id| dom.doc.get_node(id));
        // A property of a pseudo-element has its name in front.
        let (node, name) = if let Some(name) = name.strip_prefix("::before ") {
            (node.and_then(|node| node.before()), name)
        } else if let Some(name) = name.strip_prefix("::after ") {
            (node.and_then(|node| node.after()), name)
        } else {
            (node.map(|node| node.id), name)
        };
        let value = node.map(|node| dom.doc.resolved_style_value(node, name));
        dom.return_text(value.unwrap_or_default(), len)
    }

    /// Whether the element has a box. With flag 1 it must also have `visibility:
    /// visible`, and with flag 2 no `opacity: 0` on it or around it.
    fn dom_visible(dom, handle: u32, flags: u32) -> bool {
        dom.layout();
        let Some(id) = dom.node(handle) else { return false };
        let mut at = Some(id);
        while let Some(node) = at.and_then(|id| dom.doc.get_node(id)) {
            if replaces_descendant_boxes(node, id) {
                return false;
            }
            if node.is_element() {
                let Some(styles) = node.primary_styles() else { return false };
                let hidden = flags & 1 != 0
                    && node.id == id
                    && styles.get_inherited_box().visibility != Visibility::Visible;
                let clear = flags & 2 != 0 && styles.get_effects().opacity == 0.;
                if styles.get_box().display.is_none() || hidden || clear {
                    return false;
                }
            }
            if node.parent.is_none() {
                return node.id != id && !node.is_element();
            }
            at = node.parent;
        }
        false
    }

    /// Border box in CSS pixels without transforms, and the matrix of the transforms, after
    /// flushing style and layout. See boxes.rs.
    fn dom_place(dom, handle: u32, out: *mut f64) {
        dom.layout();
        let shown = dom.node(handle).filter(|_| dom.has_box(handle));
        let place = shown.and_then(|node| boxes::place(&dom.doc, node, dom.scale as f64));
        let place = place.unwrap_or([0., 0., 0., 0., 1., 0., 0., 1., 0., 0.]);
        // SAFETY: the caller supplies ten doubles.
        unsafe { std::ptr::copy_nonoverlapping(place.as_ptr(), out, place.len()) };
    }

    /// The element at a point, without a change to the hover state.
    fn dom_hit(dom, x: f32, y: f32) -> u32 {
        dom.layout();
        dom.element_at(x, y)
    }

    /// Write up to `capacity` elements at a point, from the top one down, and return their
    /// number.
    fn dom_hits(dom, x: f32, y: f32, out: *mut u32, capacity: usize) -> usize {
        dom.layout();
        let hits = dom.doc.elements_from_point(x, y);
        for (index, node) in hits.iter().take(capacity).enumerate() {
            let handle = dom.hold(*node);
            // SAFETY: the caller supplies `capacity` words.
            unsafe { *out.add(index) = handle };
        }
        hits.len()
    }

    /// The text of a text field, or null for an element that has no editor.
    fn dom_value(dom, handle: u32, len: *mut usize) -> *const u8 {
        dom.layout();
        match dom.text_input(handle).map(|input| input.editor.raw_text().to_owned()) {
            Some(value) => dom.return_text(value, len),
            None => std::ptr::null(),
        }
    }

    /// Replace the text of a text field. The caret moves to its end.
    fn dom_set_value(dom, handle: u32, value: *const u8, len: usize) {
        let value = unsafe { str_arg(value, len) };
        if let Some(node) = dom.node(handle) {
            dom.history.forget_composition(node);
        }
        dom.edit(handle, |driver| {
            driver.select_all();
            driver.insert_or_replace_selection(value);
        });
    }

    /// Select the page's text between two places. Selects nothing when one is not shown.
    fn dom_select_text(dom, anchor: u32, anchor_at: u32, focus: u32, focus_at: u32) {
        dom.layout();
        match (dom.text_place(anchor, anchor_at), dom.text_place(focus, focus_at)) {
            (Some(a), Some(b)) => dom.doc.set_text_selection(a.0, a.1, b.0, b.1),
            _ => dom.doc.clear_text_selection(),
        }
        dom.touch();
    }

    /// The text and offset where the selection starts and ends, in the player's direction.
    /// Returns false when nothing is selected.
    fn dom_selected_text(dom, out: *mut u32) -> bool {
        dom.layout();
        let Some([anchor, focus]) = dom.doc.text_selection_endpoints() else { return false };
        let ranges = dom.doc.get_text_selection_ranges();
        // The start of a selection belongs to the text after it, the end to that before.
        let forward = ranges.first().is_none_or(|first| *first == (anchor.0, anchor.1, first.2));
        let (a, b) = match (anchor == focus, forward) {
            (true, _) => (Affinity::Upstream, Affinity::Upstream),
            (_, true) => (Affinity::Downstream, Affinity::Upstream),
            _ => (Affinity::Upstream, Affinity::Downstream),
        };
        let Some(from) = dom.text_source(anchor.0, anchor.1, a) else { return false };
        let Some(to) = dom.text_source(focus.0, focus.1, b) else { return false };
        // SAFETY: the caller supplies four words.
        unsafe { std::slice::from_raw_parts_mut(out, 4) }
            .copy_from_slice(&[from.0, from.1, to.0, to.1]);
        true
    }

    /// The text at a point and the offset in it. Returns false when there is none.
    fn dom_text_at(dom, x: f32, y: f32, out: *mut u32) -> bool {
        dom.layout();
        let Some((root, offset)) = dom.doc.find_text_position(x, y) else { return false };
        let Some(at) = dom.text_source(root, offset, Affinity::Upstream) else { return false };
        // SAFETY: the caller supplies two words.
        unsafe { *out = at.0; *out.add(1) = at.1 };
        true
    }

    /// The boxes of a part of a text, one per line, as four doubles each. Returns their
    /// number, which can be larger than `capacity`.
    fn dom_text_rects(dom, handle: u32, start: u32, end: u32, out: *mut f64, capacity: u32) -> u32 {
        dom.layout();
        if !dom.has_box(handle) {
            return 0;
        }
        let (Some(a), Some(b)) = (dom.text_place(handle, start), dom.text_place(handle, end)) else {
            return 0;
        };
        let rects = dom.doc.text_range_rects(a.0, a.1, b.1);
        for (i, rect) in rects.iter().take(capacity as usize).enumerate() {
            let values = [rect.x, rect.y, rect.width, rect.height];
            // SAFETY: the caller supplies room for `capacity` boxes.
            unsafe { std::ptr::copy_nonoverlapping(values.as_ptr(), out.add(i * 4), 4) };
        }
        rects.len() as u32
    }

    /// Write up to `capacity` boxes of an inline element, one for each line that it is in, and
    /// return their number. They are as if nothing had a transform.
    fn dom_line_rects(dom, handle: u32, out: *mut f64, capacity: u32) -> u32 {
        dom.layout();
        let Some(node) = dom.node(handle) else { return 0 };
        let rects = dom.doc.node_client_rects(node);
        for (i, rect) in rects.iter().take(capacity as usize).enumerate() {
            let values = [rect.x, rect.y, rect.width, rect.height];
            // SAFETY: the caller supplies room for `capacity` boxes.
            unsafe { std::ptr::copy_nonoverlapping(values.as_ptr(), out.add(i * 4), 4) };
        }
        rects.len() as u32
    }

    /// The start and end of the selection in UTF-16 units, as JavaScript counts.
    fn dom_selection(dom, handle: u32, out: *mut u32) {
        dom.layout();
        let Some(input) = dom.text_input(handle) else { return };
        let range = input.selection_data().utf16_range;
        // SAFETY: the caller supplies two words.
        unsafe { *out = range.start as u32; *out.add(1) = range.end as u32 };
    }

    fn dom_select(dom, handle: u32, start: u32, end: u32) {
        dom.layout();
        let Some(input) = dom.text_input(handle) else { return };
        let text = input.editor.raw_text();
        let (start, end) = (byte_at(text, start), byte_at(text, end));
        dom.edit(handle, |driver| driver.select_byte_range(start, end));
    }

    /// Whether a checkbox or radio button is on, or -1 for another element.
    fn dom_checked(dom, handle: u32) -> i32 {
        dom.node(handle)
            .and_then(|node| dom.doc.get_node(node)?.element_data()?.checkbox_input_checked())
            .map_or(-1, i32::from)
    }

    fn dom_set_checked(dom, handle: u32, on: bool) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.snapshot_node_and(node, ElementState::CHECKED, |node| {
            if let Some(element) = node.element_data_mut() {
                element.set_checkbox_input_checked(on);
            }
            node.mark_ancestors_dirty();
        });
        dom.touch();
    }

    /// The element that has the focus, or 0.
    fn dom_focused(dom) -> u32 {
        match dom.focused() {
            Some(node) => dom.hold(node),
            None => 0,
        }
    }

    /// Whether the player can type in the focused element.
    fn dom_typing(dom) -> bool {
        dom.focused().is_some_and(|node| dom.is_text_field(node))
    }

    /// Whether the player asked to paste since the last call.
    fn dom_wants_paste(dom) -> bool {
        dom.shell.paste.swap(false, Ordering::Relaxed)
    }

    /// The text that the player copied since the last call, or null.
    /// The files of a file input. A zero byte ends each path.
    fn dom_set_files(dom, handle: u32, paths: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.set_files(node, file_paths(unsafe { str_arg(paths, len) }));
        dom.touch();
    }

    /// Give the controls of a form the values of the page's HTML.
    fn dom_reset(dom, handle: u32) {
        let Some(node) = dom.node(handle) else { return };
        dom.layout();
        dom.doc.reset_form(node);
        dom.touch();
    }

    fn dom_css_supports(dom, condition: *const u8, len: usize) -> bool {
        dom.doc.css_supports_condition(unsafe { str_arg(condition, len) })
    }

    /// `CSS.registerProperty()`. Returns 0, or why it failed.
    fn dom_register_property(
        dom, name: *const u8, name_len: usize, syntax: *const u8, syntax_len: usize,
        inherits: bool, initial: *const u8, initial_len: usize, has_initial: bool
    ) -> u32 {
        let (name, syntax) = unsafe { (str_arg(name, name_len), str_arg(syntax, syntax_len)) };
        let initial = has_initial.then(|| unsafe { str_arg(initial, initial_len) });
        let result = dom.doc.register_custom_property(name, syntax, inherits, initial);
        dom.touch();
        result as u32
    }

    /// Whether a media query matches, and in `len` and the result the query as CSS writes it.
    fn dom_media(dom, query: *const u8, query_len: usize, matches: *mut u32, len: *mut usize) -> *const u8 {
        let query = blitz_dom::parse_media_query(unsafe { str_arg(query, query_len) });
        // SAFETY: the caller supplies a word.
        unsafe { *matches = query.matches(&mut dom.doc).into() };
        dom.return_text(query.css_text(), len)
    }

    /// Write the 16 numbers of a CSS transform. Returns 0 for no transform, 1 for one in
    /// three dimensions and 2 for one in two.
    fn dom_matrix(dom, text: *const u8, len: usize, out: *mut f64) -> u32 {
        let Some((matrix, flat)) = blitz_dom::parse_transform_matrix(unsafe { str_arg(text, len) }) else {
            return 0;
        };
        // SAFETY: the caller supplies 16 numbers.
        unsafe { std::ptr::copy_nonoverlapping(matrix.as_ptr(), out, 16) };
        1 + u32::from(flat)
    }

    /// The title that the page has set since the last call, or null.
    fn dom_title(dom, len: *mut usize) -> *const u8 {
        let title = dom.shell.title.lock().unwrap().take();
        title.map_or(std::ptr::null(), |title| dom.return_text(title, len))
    }

    /// The address of the next image or font to download, and its number for `dom_downloaded`,
    /// or null.
    fn dom_download(dom, id: *mut u32, len: *mut usize) -> *const u8 {
        let next = dom.downloads.lock().unwrap().asked.pop_front();
        let Some((number, address)) = next else { return std::ptr::null() };
        // SAFETY: the caller supplies one word.
        unsafe { *id = number };
        dom.return_text(address, len)
    }

    /// Give the document a file that it asked for. An empty one is a failure.
    fn dom_downloaded(dom, id: u32, bytes: *const u8, len: usize) {
        let found = dom.downloads.lock().unwrap().handlers.remove(&id);
        let Some((address, handler)) = found else { return };
        if len == 0 {
            handler.error(address, "it did not load".into());
            dom.touch();
            return;
        }
        // SAFETY: the caller passes a live buffer of `len` bytes for this call.
        let bytes = Bytes::copy_from_slice(unsafe { std::slice::from_raw_parts(bytes, len) });
        dom.decoder.add(address, bytes, handler);
    }

    /// The address that a page in an `<iframe>` has asked for since the last call, or null.
    fn dom_navigation(dom, len: *mut usize) -> *const u8 {
        let address = dom.links.0.lock().unwrap().take();
        address.map_or(std::ptr::null(), |address| dom.return_text(address, len))
    }

    fn dom_copied(dom, len: *mut usize) -> *const u8 {
        let copied = dom.shell.copied.lock().unwrap().take();
        match copied {
            Some(text) => dom.return_text(text, len),
            None => std::ptr::null(),
        }
    }

    /// Send the pointer's events to an element, wherever the pointer is.
    fn dom_capture(dom, handle: u32, on: bool) {
        let Some(node) = dom.node(handle) else { return };
        if on {
            dom.doc.set_pointer_capture(node, BlitzPointerId::MOUSE);
        } else {
            dom.doc.release_pointer_capture(BlitzPointerId::MOUSE, Some(node));
        }
    }

    fn dom_has_capture(dom, handle: u32) -> bool {
        dom.node(handle)
            .is_some_and(|node| dom.doc.has_pointer_capture(node, BlitzPointerId::MOUSE))
    }

    /// Present this canvas's pixels underneath the document.
    fn dom_cutout(dom, handle: u32) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.mutate().set_custom_widget(node, Box::new(Cutout(dom.hole.clone())));
        dom.touch();
    }

    /// The part of the canvas's content box that its picture covers, in pixels. All of it
    /// when the right edge is negative.
    fn dom_hole(dom, left: f64, top: f64, right: f64, bottom: f64) {
        let hole = (right >= 0.).then_some([left, top, right, bottom]);
        if std::mem::replace(&mut *dom.hole.lock().unwrap(), hole) != hole {
            dom.touch();
        }
    }

    /// Paint the document. Returns its number of layers, or 0 when all of their
    /// pixels are still current. Read the layers with `dom_layer`.
    fn dom_paint(dom, millis: f64) -> u32 {
        let time = Duration::from_secs_f64((millis / 1000.).max(0.));
        let advanced = std::mem::replace(&mut dom.now, time) != time;
        if dom.decoder.arrived.swap(false, Ordering::Acquire) {
            dom.touch();
        }
        // After a panic, only a changed page is worth another try.
        // Canvas acquisition and presentation can sample one frame twice. An
        // unchanged animation has the same scene and must keep its pending replay.
        if !dom.dirty && (!advanced || dom.broken || !dom.doc.is_animating()) {
            return if dom.net.is_due(&dom.changed) { dom.layers.len() as u32 } else { 0 };
        }
        let (width, height) = dom.size;
        // Observer callbacks may have read the new layout already. A later
        // mutation or decoder completion invalidates it even at this timestamp.
        if advanced {
            dom.laid_out = false;
        }
        dom.layout();
        dom.dirty = false;
        if dom.broken {
            return 0;
        }
        let layers = dom.net.catch(|| {
            let mut scene = Scene::new();
            paint_scene(&mut scene, &mut dom.doc, 1.0, width, height, 0, 0);
            let scene = dom.emoji.lower(scene);
            let mut scene = dom.filters.lower(scene);
            // The limit of the GPU comes later, see `Painter::paint`.
            filters::fit(&mut scene, dom.size, filters::LARGEST);
            let page = Rect::new(0., 0., f64::from(width), f64::from(height));
            backdrop::split(scene, page, dom.scale)
        });
        let Some(layers) = layers else {
            dom.broken = true;
            return 0;
        };
        #[cfg(feature = "shared-gpu")]
        let committed = dom.changed == [false];
        dom.changed.resize(layers.len(), true);
        for (i, layer) in layers.iter().enumerate() {
            // An animation can run without a visible change, such as in a hidden
            // element. A layer that was not read yet stays changed.
            if dom.layers.get(i).is_none_or(|before| before.scene != layer.scene) {
                dom.changed[i] = true;
            }
        }
        #[cfg(feature = "shared-gpu")]
        if let Some(shared) = &mut dom.shared {
            shared.prepare(&dom.layers, &layers, committed, &dom.changed, dom.size, &mut dom.net);
        }
        dom.layers = layers;
        dom.layers.len() as u32
    }

    /// Write the areas of the page that a layer can draw to: left, top, right and
    /// bottom in device pixels. They do not overlap. Returns how many there are, at
    /// most 1024. A layer without any has nothing to draw but its backdrop.
    fn dom_layer_areas(dom, index: u32, out: *mut cover::Area, len: usize) -> u32 {
        let Some(layer) = dom.layers.get(index as usize) else { return 0 };
        let count = layer.areas.len().min(len);
        // SAFETY: the caller supplies `len` writable areas.
        unsafe { std::ptr::copy_nonoverlapping(layer.areas.as_ptr(), out, count) };
        layer.areas.len() as u32
    }

    /// Copy one layer's `Backdrop` to `backdrop`, with a blur below 0 for none.
    /// Write premultiplied RGBA into `out` and return true if the pixels changed.
    fn dom_layer(dom, index: u32, backdrop: *mut Backdrop, out: *mut u8, len: usize) -> bool {
        let index = index as usize;
        let Some(layer) = dom.layers.get(index) else { return false };
        // SAFETY: the caller supplies space for one `Backdrop`.
        unsafe { *backdrop = layer.backdrop.unwrap_or(Backdrop::NONE) };
        if !dom.changed[index] || len != dom.size.0 as usize * dom.size.1 as usize * 4 {
            return false;
        }
        if dom.net.rests(index) {
            return false;
        }
        #[cfg(feature = "shared-gpu")]
        if let Some(shared) = &mut dom.shared { shared.invalidate(); }
        dom.changed[index] = false;
        // SAFETY: the caller supplies `len` writable bytes.
        let pixels = unsafe { std::slice::from_raw_parts_mut(out, len) };
        let (width, height) = dom.size;
        let renew = || Renderer::new(width, height);
        dom.net.paint(index, &mut dom.renderer, renew, |it| it.render(&layer.scene, pixels))
    }
}
