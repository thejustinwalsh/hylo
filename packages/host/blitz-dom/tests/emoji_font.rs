//! Which font an emoji gets, see parley.patch. The fonts are made here, so each system has the
//! same: a `sans-serif` with black emoji as on Linux, two emoji fonts as on Android, and fonts
//! that a page brings.
use parley::fontique::{Blob, Collection, CollectionOptions, FontInfoOverride};
use parley::{FontContext, FontFamily, GenericFamily, LayoutContext, PositionedLayoutItem};
use parley::StyleProperty;
use std::sync::Arc;

/// A font that has an empty glyph for each of the characters.
fn font(characters: &str, color: bool) -> Vec<u8> {
    let mut characters: Vec<u32> = characters.chars().map(u32::from).collect();
    characters.sort();
    let count = characters.len() as u16 + 1;
    let words = |values: &[u16]| values.iter().flat_map(|v| v.to_be_bytes()).collect::<Vec<u8>>();
    let longs = |values: &[u32]| values.iter().flat_map(|v| v.to_be_bytes()).collect::<Vec<u8>>();
    let mut head = longs(&[0x10000, 0x10000, 0, 0x5F0F3CF5]);
    head.extend(words(&[0, 1000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000, 1000, 0, 8, 2, 0, 0]));
    let mut hhea = longs(&[0x10000]);
    hhea.extend(words(&[800, 65336, 0, 1000, 0, 0, 1000, 1, 0, 0, 0, 0, 0, 0, 0, count]));
    let mut cmap = words(&[0, 1, 3, 10, 0, 12, 12, 0]);
    let groups = characters.len() as u32;
    cmap.extend(longs(&[16 + 12 * groups, 0, groups]));
    for (i, character) in characters.iter().enumerate() {
        cmap.extend(longs(&[*character, *character, i as u32 + 1]));
    }
    let mut maxp = longs(&[0x10000]);
    maxp.extend(words(&[count, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]));
    let mut name = words(&[0, 1, 18, 3, 1, 1033, 1, 2, 0]);
    name.extend(words(&[u16::from(b'x')]));
    let metrics: Vec<u8> = (0..count).flat_map(|_| words(&[1000, 0])).collect();
    let mut tables: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"cmap", cmap),
        (b"glyf", vec![0; 4]),
        (b"head", head),
        (b"hhea", hhea),
        (b"hmtx", metrics),
        (b"loca", words(&vec![0; count as usize + 1])),
        (b"maxp", maxp),
        (b"name", name),
    ];
    if color {
        tables.insert(0, (b"COLR", words(&[0, 0, 0, 14, 0, 14, 0])));
    }
    let mut file = longs(&[0x10000]);
    file.extend(words(&[tables.len() as u16, 0, 0, 0]));
    let mut data = Vec::new();
    for (tag, table) in &tables {
        file.extend(*tag);
        let at = 12 + 16 * tables.len() + data.len();
        file.extend(longs(&[0, at as u32, table.len() as u32]));
        data.extend(table);
        data.resize(data.len().next_multiple_of(4), 0);
    }
    file.extend(data);
    file
}

/// The names of the fonts of each run of the text.
fn fonts(family: &str, text: &str) -> Vec<&'static str> {
    let known = [
        ("sans", font("a1©❤😀⚡☎🍎", false)),
        ("emoji", font("1©❤😀⚡☎👩🚀\u{200d}\u{20e3}", true)),
        ("flags", font("🇫🇷", true)),
        ("black", font("😀☎", false)),
        ("bright", font("😀☎", true)),
    ];
    let collection = CollectionOptions { shared: false, system_fonts: false };
    let mut context = FontContext { collection: Collection::new(collection), ..FontContext::new() };
    let mut add = |name: &str, data: &[u8]| {
        let info = FontInfoOverride { family_name: Some(name), ..Default::default() };
        context.collection.register_fonts(Blob::new(Arc::new(data.to_vec())), Some(info))[0].0
    };
    let ids: Vec<_> = known.iter().map(|(name, data)| add(name, data)).collect();
    let collection = &mut context.collection;
    collection.set_generic_families(GenericFamily::SansSerif, [ids[0]].into_iter());
    collection.set_generic_families(GenericFamily::Emoji, [ids[1], ids[2]].into_iter());
    let mut layouts = LayoutContext::<()>::new();
    let mut builder = layouts.ranged_builder(&mut context, text, 1., true);
    builder.push_default(StyleProperty::FontFamily(FontFamily::Source(family.into())));
    let mut layout = builder.build(text);
    layout.break_all_lines(None);
    let mut names = Vec::new();
    for item in layout.lines().flat_map(|line| line.items().collect::<Vec<_>>()) {
        let PositionedLayoutItem::GlyphRun(run) = item else { continue };
        let data = run.run().font().data.as_ref();
        names.push(known.iter().find(|(_, font)| font == data).unwrap().0);
    }
    names
}

#[test]
fn an_emoji_has_the_emoji_font_before_a_generic_one() {
    assert_eq!(fonts("sans-serif", "a😀a"), ["sans", "emoji", "sans"]);
    assert_eq!(fonts("missing, sans-serif", "⚡"), ["emoji"]);
}

#[test]
fn a_sign_that_is_text_keeps_the_font_of_the_text() {
    assert_eq!(fonts("sans-serif", "a©❤1"), ["sans"]);
    assert_eq!(fonts("sans-serif", "⚡\u{fe0e}"), ["sans"]);
    assert_eq!(fonts("sans-serif", "❤\u{fe0f}"), ["emoji"]);
}

#[test]
fn a_sequence_has_one_font() {
    assert_eq!(fonts("sans-serif", "1\u{fe0f}\u{20e3}"), ["emoji"]);
    assert_eq!(fonts("sans-serif", "👩\u{200d}🚀"), ["emoji"]);
}

#[test]
fn a_later_emoji_font_has_what_the_first_lacks() {
    assert_eq!(fonts("sans-serif", "😀🇫🇷"), ["emoji", "flags"]);
    // No emoji font has this one.
    assert_eq!(fonts("sans-serif", "🍎"), ["sans"]);
}

#[test]
fn a_font_that_the_page_names_comes_first() {
    assert_eq!(fonts("black, sans-serif", "😀"), ["black"]);
    assert_eq!(fonts("bright, sans-serif", "😀"), ["bright"]);
    // U+FE0F asks for color, and a font of the page can have it too.
    assert_eq!(fonts("black, sans-serif", "☎\u{fe0f}"), ["emoji"]);
    assert_eq!(fonts("bright, sans-serif", "☎\u{fe0f}"), ["bright"]);
}
