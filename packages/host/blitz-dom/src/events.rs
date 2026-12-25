//! Sends the player's input to Blitz, and Blitz's DOM events to JavaScript.
//!
//! Blitz finds the target of each event and runs its default action: typing,
//! selection, focus, forms and scrolling. In between it calls the page's
//! listener, which can change the document through the C ABI.

use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

use blitz_dom::{
    DocGuard, DocGuardMut, Document, EventDriver, EventHandler, Node, NodeId, node::TextInputData,
};
use blitz_traits::{
    SmolStr,
    events::{
        BlitzDataTransfer, BlitzDragDataStoreMode, BlitzDragEvent, BlitzDragOperation, BlitzImeEvent,
        BlitzInputType, BlitzKeyEvent, BlitzPointerEvent, BlitzPointerId,
        BlitzWheelDelta, BlitzWheelEvent, DomEvent, DomEventData, EventDispatchSource, EventState,
        KeyState, MouseEventButton, MouseEventButtons, Point, PointerCoords, UiEvent, UiEventData,
    },
    shell::{ClipboardError, ShellProvider},
    time::Timestamp,
};
use style_dom::ElementState;
use keyboard_types::{Code, Key, Location, Modifiers};

use crate::{Dom, file_paths, history::shortcut, str_arg};

/// Receives the name of an event, the handle of its target, another handle or key
/// code, and text. Returns whether the page prevented the default action.
pub type Listener = extern "C" fn(*const u8, usize, u32, u32, *const u8, usize) -> bool;

/// What Blitz asked of the window during an event.
#[derive(Default)]
pub struct Shell {
    redraw: AtomicBool,
    pub title: Mutex<Option<String>>,
    pub paste: AtomicBool,
    pub copied: Mutex<Option<String>>,
}

impl ShellProvider for Shell {
    fn request_redraw(&self) {
        self.redraw.store(true, Ordering::Relaxed);
    }
    fn set_window_title(&self, title: String) {
        *self.title.lock().unwrap() = Some(title);
    }
    fn request_clipboard_text(&self) -> Result<(), ClipboardError> {
        self.paste.store(true, Ordering::Relaxed);
        Ok(())
    }
    fn set_clipboard_text(&self, text: String) -> Result<(), ClipboardError> {
        *self.copied.lock().unwrap() = Some(text);
        Ok(())
    }
}

/// Whether a node is a part of a file input, which the page does not see.
pub fn is_part(node: &Node) -> bool {
    node.element_data().is_some_and(|element| element.name.local.starts_with("hylo-file-"))
}

/// The document, borrowed again for each use. The listener changes the document
/// between two uses, so the driver must not hold a reference to it.
struct Page(*mut Dom);

impl Document for Page {
    fn inner(&self) -> DocGuard<'_> {
        // SAFETY: the caller of `drive` passes a live document, and Blitz drops
        // each guard before it calls the listener.
        DocGuard::Ref(unsafe { &(&*self.0).doc })
    }
    fn inner_mut(&mut self) -> DocGuardMut<'_> {
        // SAFETY: as above.
        DocGuardMut::Ref(unsafe { &mut (&mut *self.0).doc })
    }
}

struct Handler {
    dom: *mut Dom,
    /// The hovered element before this input.
    hovered: Option<NodeId>,
    /// The text that a key typed, when the system reported it.
    text: Option<SmolStr>,
}

impl Dom {
    pub fn focused(&self) -> Option<NodeId> {
        // Blitz gives the root element when nothing has the focus.
        let root = self.doc.try_root_element().map(|root| root.id);
        self.doc.get_focussed_node_id().filter(|node| Some(*node) != root)
    }

    pub fn is_text_field(&self, node: NodeId) -> bool {
        self.doc
            .get_node(node)
            .and_then(|node| node.element_data()?.text_input_data())
            .is_some()
    }

    /// The handle of a node, or of the element around text or an anonymous box.
    fn element_of(&mut self, mut node: Option<NodeId>) -> u32 {
        while let Some(id) = node {
            let Some(found) = self.doc.get_node(id) else { return 0 };
            if found.is_element() && !found.is_anonymous() && !is_part(found) {
                return self.hold(id);
            }
            node = found.parent;
        }
        0
    }

    /// Apply the limits of a text field to an edit. Returns false when nothing is left.
    fn limit(&self, target: NodeId, input: &mut Option<SmolStr>, kind: BlitzInputType) -> bool {
        let Some(element) = self.doc.get_node(target).and_then(|node| node.element_data()) else {
            return true;
        };
        let attribute =
            |name: &str| element.attrs().iter().find(|a| &*a.name.local == name).map(|a| &*a.value);
        if attribute("readonly").is_some() || attribute("disabled").is_some() {
            return false;
        }
        let Some(field) = element.text_input_data() else { return true };
        let line_break =
            matches!(kind, BlitzInputType::InsertLineBreak | BlitzInputType::InsertParagraph);
        if input.is_none() && !line_break {
            return true;
        }
        let mut text = input.as_deref().unwrap_or("\n").to_owned();
        if !field.is_multiline {
            text.retain(|c| c != '\n' && c != '\r');
        }
        if attribute("type").is_some_and(|kind| kind.eq_ignore_ascii_case("number")) {
            text.retain(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E'));
        }
        if let Some(max) = attribute("maxlength").and_then(|max| max.parse::<usize>().ok()) {
            let units = |text: &str| text.encode_utf16().count();
            let selected = field.editor.selected_text().map_or(0, units);
            let mut room = (max + selected).saturating_sub(units(field.editor.raw_text()));
            let mut fits = true;
            text.retain(|c| {
                fits &= c.len_utf16() <= room;
                if fits {
                    room -= c.len_utf16();
                }
                fits
            });
        }
        let some = !text.is_empty();
        if !line_break {
            *input = Some(text.into());
        }
        some
    }
}

impl EventHandler for Handler {
    fn handle_event(
        &mut self,
        _: &[NodeId],
        event: &mut DomEvent,
        _: &mut dyn Document,
        state: &mut EventState,
    ) {
        // SAFETY: Blitz holds no guard now. This borrow ends before the listener runs.
        let dom = unsafe { &mut *self.dom };
        let Some(listener) = dom.listener else { return };
        let name = event.name();
        let mut detail = String::new();
        let mut other = 0;
        if let DomEventData::BeforeInput(input) = &mut event.data {
            if input.input_type == BlitzInputType::InsertText
                && let Some(text) = self.text.take()
            {
                input.data = Some(text);
            }
        }
        if matches!(event.data, DomEventData::Input(_))
            && let Some(field) = field_of(&dom.doc, event.target)
        {
            dom.history.finish(event.target, field, |node| dom.doc.get_node(node).is_some());
        }
        if matches!(event.data, DomEventData::CompositionEnd(_))
            && let Some(field) = field_of(&dom.doc, event.target)
        {
            dom.history.give_up(event.target, field, |node| dom.doc.get_node(node).is_some());
        }
        match &event.data {
            // The page's own code reports these.
            DomEventData::Load | DomEventData::Error => return,
            DomEventData::BeforeInput(input) => {
                detail = format!(
                    "{}\n{}",
                    input.input_type.as_str(),
                    input.data.as_deref().unwrap_or_default()
                );
            }
            DomEventData::CompositionStart(_) => detail = dom.history.replaced(event.target).into(),
            DomEventData::CompositionUpdate(input)
            | DomEventData::CompositionEnd(input) => detail = input.data.to_string(),
            DomEventData::Paste(paste) => {
                detail = paste.clipboard_data().get_data("text/plain").unwrap_or_default().into();
            }
            DomEventData::Submit(submit) => other = dom.element_of(submit.submitter),
            DomEventData::KeyDown(key) | DomEventData::KeyUp(key) => other = key.key_code(),
            DomEventData::KeyPress(key) => other = key.char_code(),
            DomEventData::AnimationStart(data)
            | DomEventData::AnimationIteration(data)
            | DomEventData::AnimationEnd(data)
            | DomEventData::AnimationCancel(data) => {
                detail = format!(
                    "{}\n{}\n{}",
                    data.animation_name, data.elapsed_time, data.pseudo_element
                );
            }
            DomEventData::TransitionRun(data)
            | DomEventData::TransitionStart(data)
            | DomEventData::TransitionEnd(data)
            | DomEventData::TransitionCancel(data) => {
                detail = format!(
                    "{}\n{}\n{}",
                    data.property_name, data.elapsed_time, data.pseudo_element
                );
            }
            DomEventData::PointerOut(_)
            | DomEventData::PointerLeave(_)
            | DomEventData::MouseOut(_)
            | DomEventData::MouseLeave(_) => {
                other = dom.element_of(dom.doc.get_hover_node_id());
            }
            DomEventData::PointerOver(_)
            | DomEventData::PointerEnter(_)
            | DomEventData::MouseOver(_)
            | DomEventData::MouseEnter(_) => other = dom.element_of(self.hovered),
            _ => {}
        }
        // An enter or leave event does not bubble, so it is for one element only.
        let target = match dom.doc.get_node(event.target) {
            // The document has no handle. The page sends this event there.
            Some(node)
                if matches!(event.data, DomEventData::SelectionChange) && !node.is_element() =>
            {
                let root = dom.doc.try_root_element().map(|root| root.id);
                dom.element_of(root)
            }
            Some(node) if !event.bubbles && !node.is_element() => return,
            _ => dom.element_of(Some(event.target)),
        };
        if target != 0
            && listener(name.as_ptr(), name.len(), target, other, detail.as_ptr(), detail.len())
        {
            state.prevent_default();
        }
        // As in browsers, the page hears about text that does not fit.
        if let DomEventData::BeforeInput(input) = &mut event.data {
            // SAFETY: as above. The listener has returned.
            let dom = unsafe { &mut *self.dom };
            if !dom.limit(event.target, &mut input.data, input.input_type) {
                state.prevent_default();
            }
        }
        match &event.data {
            DomEventData::BeforeInput(input) if !state.is_cancelled() => {
                // SAFETY: as above.
                let dom = unsafe { &mut *self.dom };
                if let Some(field) = field_of(&dom.doc, event.target) {
                    dom.history.start(event.target, field, input.input_type);
                }
            }
            DomEventData::KeyDown(key) if !state.is_cancelled() => {
                if let Key::Character(name) = &key.key
                    && let Some(redo) = shortcut(name, key.modifiers)
                    // SAFETY: no reference to the document is in use here.
                    && unsafe { step(self.dom, event.target, target, redo, listener) }
                {
                    state.prevent_default();
                }
            }
            _ => {}
        }
    }
}

/// Undo or redo an edit of a text field, with the events of browsers. Returns whether the element
/// is a text field.
///
/// # Safety
/// `dom` must be live, and the caller must hold no reference to it: the listener changes it.
unsafe fn step(dom: *mut Dom, node: NodeId, handle: u32, redo: bool, listener: Listener) -> bool {
    {
        let dom = unsafe { &mut *dom };
        if !dom.is_text_field(node) {
            return false;
        }
        if dom.history.is_composing(node)
            || !dom.history.has(node, redo)
            || !dom.limit(node, &mut None, BlitzInputType::DeleteContentBackward)
        {
            return true;
        }
    }
    let kind = if redo { "historyRedo\n" } else { "historyUndo\n" };
    let send =
        |name: &str| listener(name.as_ptr(), name.len(), handle, 0, kind.as_ptr(), kind.len());
    if send("beforeinput") {
        return true;
    }
    {
        let dom = unsafe { &mut *dom };
        // The page's listener can have removed the field.
        let Some(field) = field_of(&dom.doc, node) else { return true };
        if let Some((text, anchor, focus)) = dom.history.take(node, redo, field.editor.raw_text()) {
            dom.edit(handle, |driver| {
                driver.select_all();
                driver.insert_or_replace_selection(&text);
                driver.select_byte_range(anchor, focus);
            });
        }
    }
    send("input");
    true
}

fn field_of(doc: &blitz_dom::BaseDocument, node: NodeId) -> Option<&TextInputData> {
    doc.get_node(node)?.element_data()?.text_input_data()
}

/// Run `work` with a driver, then have the page laid out and painted again if needed.
///
/// # Safety
/// `dom` must be live, and the caller must hold no reference to it.
unsafe fn drive(
    dom: *mut Dom,
    text: Option<SmolStr>,
    work: impl FnOnce(&mut EventDriver<'_, Handler>),
) {
    let state = |dom: &Dom| (dom.doc.get_hover_node_id(), dom.focused());
    let before = {
        let dom = unsafe { &mut *dom };
        dom.layout();
        state(dom)
    };
    let hovered = unsafe { &*dom }.doc.get_hover_node_id();
    let mut page = Page(dom);
    work(&mut EventDriver::new(&mut page, Handler { dom, hovered, text }));
    let dom = unsafe { &mut *dom };
    let focused = dom.focused();
    // As in browsers, `:focus-visible` matches after a click only in a text field.
    if !dom.keyboard
        && focused != before.1
        && let Some(node) = focused
        && !dom.is_text_field(node)
    {
        dom.doc.snapshot_node_and(node, ElementState::FOCUSRING, |node| {
            if let Some(element) = node.element_data_mut() {
                element.element_state.remove(ElementState::FOCUSRING);
            }
            node.mark_ancestors_dirty();
        });
    }
    if dom.shell.redraw.swap(false, Ordering::Relaxed) || state(dom) != before {
        dom.touch();
    }
}

fn time(millis: f64) -> Timestamp {
    Timestamp::from_duration(std::time::Duration::from_secs_f64((millis / 1000.).max(0.)))
}

fn modifiers(bits: u32) -> Modifiers {
    let mut out = Modifiers::empty();
    for (bit, modifier) in
        [Modifiers::SHIFT, Modifiers::CONTROL, Modifiers::ALT, Modifiers::META].iter().enumerate()
    {
        out.set(*modifier, bits & (1 << bit) != 0);
    }
    out
}

fn coords(x: f32, y: f32) -> PointerCoords {
    PointerCoords { page_x: x, page_y: y, screen_x: x, screen_y: y, client_x: x, client_y: y }
}

fn pointer(x: f32, y: f32, button: u32, buttons: u32, mods: u32) -> BlitzPointerEvent {
    BlitzPointerEvent {
        id: BlitzPointerId::MOUSE,
        is_primary: true,
        coords: coords(x, y),
        button: match button {
            1 => MouseEventButton::Auxiliary,
            2 => MouseEventButton::Secondary,
            3 => MouseEventButton::Fourth,
            4 => MouseEventButton::Fifth,
            _ => MouseEventButton::Main,
        },
        buttons: MouseEventButtons::from_bits_truncate(buttons as u8),
        mods: modifiers(mods),
        details: Default::default(),
        element: Default::default(),
        active_pointers: Default::default(),
    }
}

/// How macOS and iOS edit text with keys that Blitz leaves to the system.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn mac_command(key: &str, mods: Modifiers) -> Option<String> {
    let (alt, meta) = (mods.contains(Modifiers::ALT), mods.contains(Modifiers::META));
    let command = match (key, alt, meta) {
        ("Backspace", _, true) => return Some("deleteToBeginningOfLine:".into()),
        ("Backspace", true, _) => return Some("deleteWordBackward:".into()),
        ("Backspace", ..) => return Some("deleteBackward:".into()),
        ("Delete", true, _) => return Some("deleteWordForward:".into()),
        ("ArrowLeft", _, true) => "moveToLeftEndOfLine",
        ("ArrowRight", _, true) => "moveToRightEndOfLine",
        ("ArrowLeft", true, _) => "moveWordLeft",
        ("ArrowRight", true, _) => "moveWordRight",
        ("ArrowUp", _, true) => "moveToBeginningOfDocument",
        ("ArrowDown", _, true) => "moveToEndOfDocument",
        _ => return None,
    };
    let select = if mods.contains(Modifiers::SHIFT) { "AndModifySelection:" } else { ":" };
    Some(format!("{command}{select}"))
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
fn mac_command(_: &str, _: Modifiers) -> Option<String> {
    None
}

/// Set the function that receives DOM events.
///
/// # Safety
/// `dom` must be live, and `listener` callable until the document is freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_listen(dom: *mut Dom, listener: Listener) {
    unsafe { &mut *dom }.listener = Some(listener);
}

/// Move (0), press (1), lift (2) or cancel (3) the pointer.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_pointer(
    dom: *mut Dom,
    kind: u32,
    x: f32,
    y: f32,
    button: u32,
    buttons: u32,
    mods: u32,
    millis: f64,
) {
    let event = pointer(x, y, button, buttons, mods);
    if kind == 1 {
        unsafe { &mut *dom }.keyboard = false;
    }
    let data = match kind {
        0 => UiEventData::PointerMove(event),
        1 => UiEventData::PointerDown(event),
        2 => UiEventData::PointerUp(event),
        _ => UiEventData::PointerCancel(event),
    };
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
    // `:active` changed.
    if kind != 0 {
        unsafe { &mut *dom }.touch();
    }
}

/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_wheel(
    dom: *mut Dom,
    x: f32,
    y: f32,
    delta_x: f64,
    delta_y: f64,
    mods: u32,
    millis: f64,
) {
    let data = UiEventData::Wheel(BlitzWheelEvent {
        // Blitz counts how far the content moves, as winit does.
        delta: BlitzWheelDelta::Pixels(-delta_x, -delta_y),
        phase: Default::default(),
        source: Default::default(),
        coords: coords(x, y),
        buttons: Default::default(),
        mods: modifiers(mods),
        element: Point::default(),
    });
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
}

/// Press or lift a key. `text` is what it typed, or empty when that is not known.
///
/// # Safety
/// `dom` must be live and the strings readable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_key(
    dom: *mut Dom,
    key: *const u8,
    key_len: usize,
    code: *const u8,
    code_len: usize,
    text: *const u8,
    text_len: usize,
    mods: u32,
    down: bool,
    repeat: bool,
    millis: f64,
) {
    let name = unsafe { str_arg(key, key_len) };
    let text = SmolStr::from(unsafe { str_arg(text, text_len) });
    let text = (!text.is_empty()).then_some(text);
    let mods = modifiers(mods);
    let event = BlitzKeyEvent {
        key: name.parse().unwrap_or(Key::Named(keyboard_types::NamedKey::Unidentified)),
        code: unsafe { str_arg(code, code_len) }.parse().unwrap_or(Code::Unidentified),
        modifiers: mods,
        location: Location::Standard,
        is_auto_repeating: repeat,
        is_composing: false,
        state: if down { KeyState::Pressed } else { KeyState::Released },
        text: text.clone(),
    };
    let time = time(millis);
    unsafe { &mut *dom }.keyboard = true;
    let command = if down { mac_command(name, mods) } else { None };
    let field = {
        let dom = unsafe { &*dom };
        dom.focused().filter(|&node| dom.is_text_field(node))
    };
    let (Some(command), Some(field)) = (command, field) else {
        let data = if down { UiEventData::KeyDown(event) } else { UiEventData::KeyUp(event) };
        return unsafe { drive(dom, text, |driver| driver.handle_ui_event(UiEvent::new(data, time))) };
    };
    // Tell the page about the key, but let the system's command replace its action.
    unsafe {
        drive(dom, text, |driver| {
            let mut state = EventState::default();
            let mut key =
                DomEvent::new(field, DomEventData::KeyDown(event), EventDispatchSource::Input, time);
            let mut page = Page(dom);
            Handler { dom, hovered: None, text: None }
                .handle_event(&[], &mut key, &mut page, &mut state);
            if !state.is_cancelled() {
                let data = UiEventData::AppleStandardKeybinding(command.into());
                driver.handle_ui_event(UiEvent::new(data, time));
            }
        });
    }
}

/// Insert text that no single key typed: from an input method (false) or the
/// clipboard (true).
///
/// # Safety
/// `dom` must be live and `text` readable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_text(
    dom: *mut Dom,
    text: *const u8,
    len: usize,
    paste: bool,
    millis: f64,
) {
    let text = unsafe { str_arg(text, len) };
    let data = if paste {
        UiEventData::Paste(text.to_owned())
    } else {
        UiEventData::Ime(BlitzImeEvent::Commit(text.into()))
    };
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
}

/// Show the text that an input method composes, with the caret or selection in it. The
/// offsets count bytes, and -1 hides the caret.
///
/// # Safety
/// `dom` must be live and `text` readable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_compose(
    dom: *mut Dom,
    text: *const u8,
    len: usize,
    start: i32,
    end: i32,
    millis: f64,
) {
    let text = unsafe { str_arg(text, len) }.to_owned();
    if !text.is_empty() {
        // SAFETY: the caller passes a live document, and this borrow ends here.
        let dom = unsafe { &mut *dom };
        if let Some(node) = dom.focused()
            && let Some(field) = field_of(&dom.doc, node)
        {
            dom.history.compose(node, field);
        }
    }
    let caret = (start >= 0).then_some((start as usize, end.max(start) as usize));
    let data = UiEventData::Ime(match start {
        -2 => BlitzImeEvent::Disabled,
        _ => BlitzImeEvent::Preedit(text, caret),
    });
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
}

/// Tell the page that its window got or lost the keyboard.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_window_focus(dom: *mut Dom, on: bool, millis: f64) {
    let data = if on { UiEventData::WindowFocus } else { UiEventData::WindowBlur };
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
}

const DROP_EFFECTS: [BlitzDragOperation; 4] = [
    BlitzDragOperation::None,
    BlitzDragOperation::Copy,
    BlitzDragOperation::Move,
    BlitzDragOperation::Link,
];

/// Something is dragged over the page (0), away from it (1) or dropped (2). A zero byte ends
/// each path of the files. Returns what a drop would do: a place in `DROP_EFFECTS`.
///
/// # Safety
/// `dom` must be live and `paths` readable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_drag(
    dom: *mut Dom,
    kind: u32,
    x: f32,
    y: f32,
    mods: u32,
    paths: *const u8,
    len: usize,
    millis: f64,
) -> u32 {
    let paths = file_paths(unsafe { str_arg(paths, len) });
    let before = unsafe { &mut *dom }.drag.take();
    let mut data = BlitzDataTransfer::new();
    data.set_mode(BlitzDragDataStoreMode::Protected);
    if let Some(before) = &before {
        // The last `dragover` said whether a drop is welcome.
        data.set_drop_effect(before.borrow().drop_effect());
    }
    paths.into_iter().for_each(|path| data.add_file(path));
    let mut event = BlitzDragEvent::new(coords(x, y), data);
    event.mods = modifiers(mods);
    unsafe { &mut *dom }.drag = Some(event.data_transfer.clone());
    let store = event.data_transfer.clone();
    let data = match kind {
        0 => UiEventData::DragOver(event),
        1 => UiEventData::DragLeave(event),
        _ => UiEventData::Drop(event),
    };
    unsafe { drive(dom, None, |driver| driver.handle_ui_event(UiEvent::new(data, time(millis)))) }
    if kind != 0 {
        unsafe { &mut *dom }.drag = None;
    }
    let effect = store.borrow().drop_effect();
    DROP_EFFECTS.iter().position(|one| *one == effect).unwrap_or(0) as u32
}

/// `dropEffect` while the page handles an event of `dom_drag`. A place in `DROP_EFFECTS`
/// changes it.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_drop_effect(dom: *mut Dom, effect: u32) -> u32 {
    let Some(drag) = &unsafe { &*dom }.drag else { return 0 };
    if let Some(effect) = DROP_EFFECTS.get(effect as usize) {
        drag.borrow_mut().set_drop_effect(*effect);
    }
    let effect = drag.borrow().drop_effect();
    DROP_EFFECTS.iter().position(|one| *one == effect).unwrap_or(0) as u32
}

/// Click an element from the page's code.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_click(dom: *mut Dom, handle: u32, millis: f64) {
    let Some(node) = unsafe { &*dom }.node(handle) else { return };
    let data = DomEventData::Click(pointer(0., 0., 0, 0, 0));
    let event = DomEvent::new(node, data, EventDispatchSource::Script, time(millis));
    unsafe { drive(dom, None, |driver| driver.handle_dom_event(event)) }
}

/// Focus an element, or nothing for 0, and tell the page.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_focus(dom: *mut Dom, handle: u32) {
    unsafe {
        drive(dom, None, |driver| {
            {
                let dom = &mut *dom;
                match dom.node(handle) {
                    Some(node) => {
                        dom.doc.set_focus_to(node);
                    }
                    None => dom.doc.clear_focus(),
                }
            }
            driver.flush_pending_events();
        });
    }
}

/// Send the events that layout and animation queued.
///
/// # Safety
/// `dom` must be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_flush(dom: *mut Dom) {
    if unsafe { &*dom }.doc.has_pending_events() {
        unsafe { drive(dom, None, |driver| driver.flush_pending_events()) }
    }
}
