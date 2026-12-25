//! Undo and redo in text fields, in the steps that Chrome makes. Blitz has neither.

use blitz_dom::{NodeId, node::TextInputData};
use blitz_traits::events::BlitzInputType;
use keyboard_types::Modifiers;

const APPLE: bool = cfg!(any(target_os = "macos", target_os = "ios"));
/// The steps that a field keeps.
const STEPS: usize = 100;

/// The text of a field, and the two ends of its selection in bytes.
#[derive(Clone, PartialEq)]
struct State {
    text: String,
    anchor: usize,
    focus: usize,
}

impl State {
    fn of(field: &TextInputData) -> Self {
        let editor = &field.editor;
        Self {
            text: editor.raw_text().into(),
            anchor: editor.selection_anchor(),
            focus: editor.selection_focus(),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Typing,
    Deleting,
    Other,
}

impl Kind {
    fn of(input: BlitzInputType) -> Self {
        use BlitzInputType::*;
        match input {
            InsertText | InsertCompositionText | InsertLineBreak | InsertParagraph => Self::Typing,
            DeleteContentBackward | DeleteContentForward => Self::Deleting,
            _ => Self::Other,
        }
    }
}

struct Step {
    kind: Kind,
    before: State,
    after: State,
}

#[derive(Default)]
struct Field {
    undo: Vec<Step>,
    redo: Vec<Step>,
    /// Whether the next edit can be a part of the last step.
    open: bool,
}

/// The steps of all fields.
#[derive(Default)]
pub struct History {
    fields: Vec<(NodeId, Field)>,
    /// The field and its state before the edit that runs now.
    pending: Option<(NodeId, Kind, State)>,
}

impl History {
    fn field(&mut self, node: NodeId) -> Option<&mut Field> {
        self.fields.iter_mut().find(|(id, _)| *id == node).map(|(_, field)| field)
    }

    /// Before an edit.
    pub fn start(&mut self, node: NodeId, field: &TextInputData, input: BlitzInputType) {
        self.pending = Some((node, Kind::of(input), State::of(field)));
    }

    /// After an edit. `lives` tells whether a field is still in the document.
    pub fn finish(&mut self, node: NodeId, now: &TextInputData, lives: impl Fn(NodeId) -> bool) {
        let Some((_, kind, before)) = self.pending.take().filter(|(id, ..)| *id == node) else {
            return;
        };
        let after = State::of(now);
        if after.text == before.text {
            return;
        }
        if self.field(node).is_none() {
            self.fields.retain(|(id, _)| lives(*id));
            self.fields.push((node, Field::default()));
        }
        let Some(field) = self.field(node) else { return };
        field.redo.clear();
        let open = std::mem::replace(&mut field.open, true) && kind != Kind::Other;
        match field.undo.last_mut() {
            // As in Chrome, what is typed after a deletion belongs to it, but not the reverse.
            Some(last)
                if open
                    && last.after == before
                    && (last.kind == kind || last.kind == Kind::Deleting) =>
            {
                if APPLE && kind == Kind::Deleting {
                    last.before.anchor = last.before.anchor.min(after.focus);
                }
                last.after = after;
            }
            _ => {
                let mut before = before;
                if APPLE && kind == Kind::Deleting && before.anchor == before.focus {
                    // Undo selects the text that comes back. On other systems the caret goes back.
                    let back = before.text.len() - after.text.len();
                    before.anchor = after.focus;
                    before.focus = after.focus + back;
                }
                field.undo.push(Step { kind, before, after });
            }
        }
        if field.undo.len() > STEPS {
            field.undo.remove(0);
        }
    }

    /// Whether there is a step to undo or redo.
    pub fn has(&mut self, node: NodeId, redo: bool) -> bool {
        self.field(node).is_some_and(|field| !if redo { &field.redo } else { &field.undo }.is_empty())
    }

    /// Take a step. Returns the text and the ends of the selection that the field gets, or nothing
    /// when a script has changed the text since.
    pub fn take(&mut self, node: NodeId, redo: bool, text: &str) -> Option<(String, usize, usize)> {
        let field = self.field(node)?;
        field.open = false;
        let step = if redo { &mut field.redo } else { &mut field.undo }.pop()?;
        let (from, to) = if redo { (&step.before, &step.after) } else { (&step.after, &step.before) };
        let result = (from.text == text).then(|| (to.text.clone(), to.anchor, to.focus));
        if redo { &mut field.undo } else { &mut field.redo }.push(step);
        result
    }
}

/// Whether a key press is the system's shortcut for undo (false) or redo (true).
pub fn shortcut(key: &str, mods: Modifiers) -> Option<bool> {
    let command = if APPLE { Modifiers::META } else { Modifiers::CONTROL };
    if mods.difference(Modifiers::SHIFT) != command {
        return None;
    }
    match key {
        "z" | "Z" => Some(mods.contains(Modifiers::SHIFT)),
        "y" | "Y" if !APPLE && mods == command => Some(true),
        _ => None,
    }
}
