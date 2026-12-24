//! A Blitz document driven from JavaScript through a small C ABI.
//!
//! The tree lives here. JavaScript holds integer handles for the nodes it has
//! seen and releases them when its wrappers are collected. Every call must come
//! from the thread that created the document.
//!
//! Strings are UTF-8 pointer and length pairs. A returned string stays valid in
//! the document's scratch buffer until the next call.

use std::{collections::HashMap, sync::Arc, time::Duration};

use anyrender::{AntiAliasing, PaintScene, RenderContext, Scene};
use blitz_dom::{
    Attribute, DocumentConfig, LocalName, NodeId, QualName, Widget,
    node::ComputedStyles, ns,
};
use blitz_html::{HtmlDocument, HtmlProvider};
use blitz_paint::paint_scene;
use blitz_traits::{
    shell::{ColorScheme, Viewport},
    time::Timestamp,
};
use peniko::{
    BlendMode, Compose, Fill, Mix,
    color::palette::css::BLACK,
    kurbo::{Affine, Rect},
};

mod renderer;
use renderer::Renderer;

/// A canvas whose pixels are presented underneath the document. It erases what
/// was painted before it, so the host sees the game exactly where the canvas is
/// in paint order and the elements after it stay on top.
struct Cutout;

impl Widget for Cutout {
    fn paint(
        &mut self,
        _: &mut dyn RenderContext,
        _: &ComputedStyles,
        width: u32,
        height: u32,
        _: f64,
    ) -> Scene {
        let area = Rect::new(0., 0., f64::from(width), f64::from(height));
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

pub struct Dom {
    doc: HtmlDocument,
    renderer: Renderer,
    size: (u32, u32),
    dirty: bool,
    laid_out: bool,
    now: Duration,
    nodes: HashMap<u32, NodeId>,
    handles: HashMap<NodeId, u32>,
    next: u32,
    text: String,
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

    fn touch(&mut self) {
        self.dirty = true;
        self.laid_out = false;
    }

    fn layout(&mut self) {
        if !self.laid_out {
            self.doc.resolve_frame(Timestamp::from_duration(self.now));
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
/// `html` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_new(
    html: *const u8,
    len: usize,
    width: u32,
    height: u32,
    scale: f32,
) -> *mut Dom {
    let html = unsafe { str_arg(html, len) };
    let config = DocumentConfig {
        viewport: Some(Viewport::new(width, height, scale, ColorScheme::Dark)),
        html_parser_provider: Some(Arc::new(HtmlProvider)),
        ..Default::default()
    };
    Box::into_raw(Box::new(Dom {
        doc: HtmlDocument::from_html(html, config),
        renderer: Renderer::new(width, height),
        size: (width, height),
        dirty: true,
        laid_out: false,
        now: Duration::ZERO,
        nodes: HashMap::new(),
        handles: HashMap::new(),
        next: 1,
        text: String::new(),
    }))
}

/// # Safety
/// `dom` must come from [`dom_new`] and must not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_free(dom: *mut Dom) {
    if !dom.is_null() {
        drop(unsafe { Box::from_raw(dom) });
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

// Every function below requires a live pointer from `dom_new` and readable
// string arguments. Unknown handles are ignored.
macro_rules! api {
    ($($(#[$meta:meta])* fn $name:ident($dom:ident $(, $arg:ident: $ty:ty)*) $(-> $ret:ty)? $body:block)*) => {$(
        $(#[$meta])*
        ///
        /// # Safety
        /// See the note above the `api` macro.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(dom: *mut Dom $(, $arg: $ty)*) $(-> $ret)? {
            #[allow(unused_variables)]
            let $dom = unsafe { &mut *dom };
            $body
        }
    )*};
}

api! {
    fn dom_release(dom, handle: u32) {
        if let Some(node) = dom.nodes.remove(&handle) {
            dom.handles.remove(&node);
            dom.collect(node);
        }
    }

    fn dom_resize(dom, width: u32, height: u32, scale: f32) {
        dom.size = (width, height);
        dom.doc.set_viewport(Viewport::new(width, height, scale, ColorScheme::Dark));
        dom.renderer.resize(width, height);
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
            .and_then(|node| node.element_data())
            .map_or(String::new(), |element| element.name.local.to_string());
        dom.return_text(tag, len)
    }

    /// `textContent`: replace the children of an element, or the data of a text node.
    fn dom_set_text(dom, handle: u32, text: *const u8, len: usize) {
        let Some(node) = dom.node(handle) else { return };
        let text = unsafe { str_arg(text, len) };
        let is_text = |dom: &Dom, id| dom.doc.get_node(id).is_some_and(|n| n.is_text_node());
        let children = dom.doc.mutate().child_ids(node);
        let target = match children[..] {
            _ if is_text(dom, node) => Some(node),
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
            .map_or(String::new(), |node| node.text_content());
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

    /// Write up to `capacity` child handles and return the child count.
    fn dom_children(dom, handle: u32, out: *mut u32, capacity: usize) -> usize {
        let Some(node) = dom.node(handle) else { return 0 };
        let children = dom.doc.mutate().child_ids(node);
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
        for (index, node) in found.iter().take(capacity).enumerate() {
            let handle = dom.hold(*node);
            // SAFETY: the caller supplies `capacity` words.
            unsafe { *out.add(index) = handle };
        }
        found.len()
    }

    /// Border box in CSS pixels, after flushing style and layout.
    fn dom_rect(dom, handle: u32, out: *mut f64) {
        dom.layout();
        let rect = dom.node(handle).and_then(|node| dom.doc.get_client_bounding_rect(node));
        let rect = rect.map_or([0.; 4], |r| [r.x, r.y, r.width, r.height]);
        // SAFETY: the caller supplies four doubles.
        unsafe { std::ptr::copy_nonoverlapping(rect.as_ptr(), out, 4) };
    }

    /// Move the pointer, update `:hover` and `:active`, and return the element hit.
    fn dom_pointer(dom, x: f32, y: f32, pressed: bool) -> u32 {
        dom.layout();
        let mut changed = dom.doc.set_hover_to(x, y);
        changed |= if pressed { dom.doc.active_node() } else { dom.doc.unactive_node() };
        if changed {
            dom.touch();
        }
        let mut hit = dom.doc.hit(x, y).map(|hit| hit.node_id);
        while let Some(id) = hit {
            let Some(node) = dom.doc.get_node(id) else { return 0 };
            if node.is_element() && !node.is_anonymous() {
                return dom.hold(id);
            }
            hit = node.parent;
        }
        0
    }

    fn dom_focus(dom, handle: u32) {
        match dom.node(handle) {
            Some(node) => { dom.doc.set_focus_to(node); }
            None => dom.doc.clear_focus(),
        }
        dom.touch();
    }

    /// Present this canvas's pixels underneath the document.
    fn dom_cutout(dom, handle: u32) {
        let Some(node) = dom.node(handle) else { return };
        dom.doc.mutate().set_custom_widget(node, Box::new(Cutout));
        dom.touch();
    }

    /// Paint premultiplied RGBA into `out` when something changed.
    fn dom_paint(dom, millis: f64, out: *mut u8, len: usize) -> bool {
        dom.now = Duration::from_secs_f64((millis / 1000.).max(0.));
        if !dom.dirty && !dom.doc.is_animating() {
            return false;
        }
        let (width, height) = dom.size;
        if len != width as usize * height as usize * 4 {
            return false;
        }
        dom.laid_out = false;
        dom.layout();
        dom.dirty = false;
        // SAFETY: the caller supplies `len` writable bytes.
        let pixels = unsafe { std::slice::from_raw_parts_mut(out, len) };
        let doc = &mut dom.doc;
        dom.renderer.render(|scene| paint_scene(scene, doc, 1.0, width, height, 0, 0), pixels);
        true
    }
}

