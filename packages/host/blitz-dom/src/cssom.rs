//! `element.style`, `getComputedStyle` and the rules of style sheets, for the page's scripts.
//!
//! A rule has a path: its place in the sheet, then its place in that rule, and so on.

use blitz_dom::{LocalName, NodeId, css_property_is_supported, resolved_style_property_names};
use style::properties::{Importance, PropertyId};

use crate::{Dom, str_arg};

/// # Safety
/// `path` must point to `len` readable words, or `len` must be 0.
unsafe fn path_arg(path: *const u32, len: usize) -> Vec<usize> {
    if len == 0 {
        return Vec::new();
    }
    // SAFETY: The caller promises it.
    unsafe { std::slice::from_raw_parts(path, len) }.iter().map(|at| *at as usize).collect()
}

impl Dom {
    fn own_style(&mut self, node: NodeId, action: u32, name: &str, value: &str) -> Option<String> {
        if action > 3 {
            let doc = &self.doc;
            if action < 6 {
                let block = doc.inline_style_with_property(node, name, value, action == 5)?;
                self.doc.mutate().set_inline_style(node, block);
                self.touch();
                return Some(String::new());
            }
            let style = LocalName::from("style");
            let old = doc.get_node(node)?.element_data()?.attr(style.clone());
            let css = old.unwrap_or("");
            let new = match action {
                6 => doc.style_attr_remove_property(css, name)?.0,
                _ => doc.style_attr_serialize(value),
            };
            if old != Some(new.as_str()) {
                self.doc.mutate().set_attribute(node, crate::attr_name("style"), &new);
                self.touch();
            }
            return Some(String::new());
        }
        let doc = &self.doc;
        let element = doc.get_node(node)?.element_data()?;
        let Some(block) = &element.style_attribute else { return Some(String::new()) };
        let guard = doc.guard().read();
        let block = block.read_with(&guard);
        let mut css = String::new();
        match action {
            0 => block.to_css(&mut css).ok()?,
            1 | 2 => {
                let property = PropertyId::parse_enabled_for_all_content(name).ok()?;
                if action == 1 {
                    block.property_value_to_css(&property, &mut css).ok()?;
                } else if block.property_priority(&property) == Importance::Important {
                    css.push_str("important");
                }
            }
            _ => {
                let names = block.declarations().iter().map(|one| one.id().name().into_owned());
                css = names.collect::<Vec<_>>().join("\n");
            }
        }
        Some(css)
    }

    fn rule_style(
        &mut self, node: NodeId, path: &[usize], action: u32, name: &str, value: &str,
    ) -> Option<String> {
        let doc = &mut self.doc;
        let done = Some(String::new());
        match action {
            0 => doc.stylesheet_rule_style_css_text(node, path),
            1 => doc.stylesheet_rule_style_get_property(node, path, name).map(|(value, _)| value),
            2 => doc
                .stylesheet_rule_style_get_property(node, path, name)
                .map(|(_, important)| if important { "important" } else { "" }.to_owned()),
            3 => doc.stylesheet_rule_style_property_names(node, path).map(|names| names.join("\n")),
            4 | 5 => {
                let important = action == 5;
                doc.stylesheet_rule_style_set_property(node, path, name, value, important).ok()?;
                done
            }
            6 => doc.stylesheet_rule_style_remove_property(node, path, name).ok(),
            _ => {
                doc.stylesheet_rule_style_set_css_text(node, path, value).ok()?;
                done
            }
        }
    }

    fn sheet(&mut self, node: NodeId, path: &[usize], action: u32, css: &str, index: usize) -> Option<String> {
        let doc = &mut self.doc;
        let failed = |error: blitz_dom::CssomError| error.dom_exception_name().to_owned();
        match action {
            0 => doc.stylesheet_rule_count(node, path).map(|count| count.to_string()),
            1 => doc.stylesheet_rule_info(node, path).map(|info| {
                let flags = [info.has_child_rules, info.has_style].map(|on| u8::from(on).to_string());
                let mut parts = vec![info.interface.to_owned(), info.rule_type.to_string()];
                parts.extend(flags);
                parts.push(info.css_text);
                for (name, value) in info.attributes {
                    parts.extend([name.to_owned(), value]);
                }
                parts.join("\u{1f}")
            }),
            2 => Some(doc.stylesheet_insert_rule(node, path, css, index).map_or_else(failed, |_| String::new())),
            3 => Some(doc.stylesheet_delete_rule(node, path, index).map_or_else(failed, |()| String::new())),
            4 => Some(doc.stylesheet_rule_set_selector_text(node, path, css).map_or_else(failed, |()| String::new())),
            5 => doc.node_has_stylesheet(node).then(|| u8::from(doc.stylesheet_disabled(node)).to_string()),
            _ => doc.set_stylesheet_disabled(node, index != 0).then(String::new),
        }
    }

    fn return_option(&mut self, text: Option<String>, len: *mut usize) -> *const u8 {
        text.map_or(std::ptr::null(), |text| self.return_text(text, len))
    }
}

api! {
    /// A style's declarations. `depth` 0 means the element's own style, and otherwise `path`
    /// is a rule of the element's sheet. Actions: 0 text, 1 value, 2 priority, 3 names,
    /// 4 set, 5 set as important, 6 remove, 7 set the text. Returns null if it cannot.
    fn dom_style(
        dom, handle: u32, path: *const u32, depth: usize, action: u32,
        name: *const u8, name_len: usize, value: *const u8, value_len: usize, len: *mut usize
    ) -> *const u8 {
        let Some(node) = dom.node(handle) else { return std::ptr::null() };
        let (name, value) = unsafe { (str_arg(name, name_len), str_arg(value, value_len)) };
        let result = if depth == 0 {
            dom.own_style(node, action, name, value)
        } else {
            let result = dom.rule_style(node, &unsafe { path_arg(path, depth) }, action, name, value);
            if action > 3 {
                dom.touch();
            }
            result
        };
        dom.return_option(result, len)
    }

    /// The sheet of a style or link element. Actions: 0 number of rules at `path`, 1 what the
    /// rule there is, 2 insert, 3 delete, 4 set the selector, 5 whether the sheet is off,
    /// 6 turn it off or on. Returns null without a sheet. Actions 2 to 4 return an error's name.
    fn dom_sheet(
        dom, handle: u32, path: *const u32, depth: usize, action: u32,
        css: *const u8, css_len: usize, index: usize, len: *mut usize
    ) -> *const u8 {
        let Some(node) = dom.node(handle) else { return std::ptr::null() };
        let path = unsafe { path_arg(path, depth) };
        let result = dom.sheet(node, &path, action, unsafe { str_arg(css, css_len) }, index);
        if matches!(action, 2 | 3 | 4 | 6) {
            dom.touch();
        }
        dom.return_option(result, len)
    }

    fn dom_css_known(_dom, name: *const u8, len: usize) -> bool {
        css_property_is_supported(unsafe { str_arg(name, len) })
    }

    /// The names that a computed style lists.
    fn dom_css_names(dom, len: *mut usize) -> *const u8 {
        dom.return_text(resolved_style_property_names().join("\n"), len)
    }
}
