//! Glyphs that are pictures, such as emoji. The renderer cannot draw them: it skips those of
//! iOS (core_text.rs), and a PNG, as in the fonts of macOS and Linux, would end the app. So an
//! image takes the place of each. Glyphs of outlines stay as they are. Those of layers of color,
//! as in the font of Android, get a group for the transparency of the text's color.

use anyrender::{
    AntiAliasing, Paint, Scene,
    recording::{
        FillCommand, GlyphRunCommand, LayerCommand,
        RenderCommand::{self, GlyphRun, PopLayer, PushLayer},
    },
};
use peniko::{
    BlendMode, Blob, Fill, FontData, ImageAlphaType, ImageBrush, ImageData, ImageFormat,
    ImageSampler,
    kurbo::{Affine, Rect, Shape},
};
use skrifa::{
    FontRef, GlyphId, MetadataProvider, Tag,
    bitmap::{BitmapData, BitmapFormat, Origin},
    prelude::{LocationRef, Size},
    string::StringId,
};
use std::collections::HashMap;

#[cfg(target_os = "ios")]
use crate::core_text;

/// The sizes of the pictures in pixels, which are those of Apple's font and about those of Noto.
/// The renderer scales them down, so that an emoji that grows does not need a new picture in
/// each frame.
const SIZES: [f64; 6] = [20., 40., 48., 64., 96., 160.];
/// The bytes of the kept pictures, above which only those of the current frame stay.
const LIMIT: usize = 8 * 1024 * 1024;
/// A glyph's picture for one size.
pub struct Picture {
    pub image: ImageData,
    /// From the image's pixels to a font size of 1, from the glyph's origin and with y down.
    pub place: Affine,
    pub used: bool,
}

#[derive(Clone, Copy)]
enum Kind {
    Outlines,
    Layers,
    Pictures(Font),
}

/// What is known of a font that has pictures.
#[derive(Clone, Copy)]
struct Font {
    #[cfg(target_os = "ios")]
    apples: Option<core_text::Strike>,
    /// Apple's own font. Its pictures are lower than the font says.
    is_apples: bool,
    units: f64,
}

/// The same glyph must keep its image, or the document would count as changed in every frame.
#[derive(Default)]
pub struct Emoji {
    /// By the font's data and index, the glyph and the pixels. `None` is a glyph without a
    /// picture, such as the space.
    pictures: HashMap<((u64, u32), u32, u32), Option<Picture>>,
    fonts: HashMap<(u64, u32), Kind>,
}

impl Kind {
    fn of(font: &FontData) -> Self {
        let data = font.data.data();
        let Ok(face) = FontRef::from_index(data, font.index) else {
            return Self::Outlines;
        };
        let has = |tag: &[u8; 4]| face.table_data(Tag::new(tag)).is_some();
        if !has(b"sbix") && !has(b"CBDT") {
            return if has(b"COLR") {
                Self::Layers
            } else {
                Self::Outlines
            };
        }
        let named = |name: &str| {
            face.localized_strings(StringId::POSTSCRIPT_NAME)
                .any(|it| it.chars().eq(name.chars()))
        };
        Self::Pictures(Font {
            #[cfg(target_os = "ios")]
            apples: core_text::Strike::of(data, font.index),
            is_apples: named("AppleColorEmoji"),
            units: face
                .metrics(Size::unscaled(), LocationRef::default())
                .units_per_em
                .into(),
        })
    }
}

impl Font {
    /// The picture that the font has for a size, if the glyph is one.
    fn picture(&self, font: &FontData, glyph: u32, pixels: f64) -> Option<Picture> {
        let data = font.data.data();
        #[cfg(target_os = "ios")]
        if let Some(strike) = self.apples.filter(|it| it.is_apples(data, glyph)) {
            return core_text::draw(glyph as u16, pixels, strike.glyphs);
        }
        let face = FontRef::from_index(data, font.index).ok()?;
        let strikes = face.bitmap_strikes();
        let found = strikes.glyph_for_size(Size::new(pixels as f32), GlyphId::new(glyph))?;
        let BitmapData::Png(png) = found.data else {
            return None;
        };
        // A damaged one must not reach the renderer either.
        let image = image::load_from_memory_with_format(png, image::ImageFormat::Png).map_or_else(
            |_| image::RgbaImage::new(1, 1),
            image::DynamicImage::into_rgba8,
        );
        let (width, height) = image.dimensions();
        let outer = if self.is_apples && strikes.format() == Some(BitmapFormat::Sbix) {
            (0., 1. / 8.)
        } else {
            (
                f64::from(found.bearing_x) / self.units,
                -f64::from(found.bearing_y) / self.units,
            )
        };
        let up = match found.placement_origin {
            Origin::TopLeft => 0.,
            Origin::BottomLeft => f64::from(height),
        };
        let inner = (
            f64::from(found.inner_bearing_x),
            -f64::from(found.inner_bearing_y) - up,
        );
        let place = Affine::translate(outer)
            * Affine::scale_non_uniform(1. / f64::from(found.ppem_x), 1. / f64::from(found.ppem_y))
            * Affine::translate(inner);
        let image = ImageData {
            data: Blob::from(image.into_raw()),
            format: ImageFormat::Rgba8,
            alpha_type: ImageAlphaType::Alpha,
            width,
            height,
        };
        Some(Picture {
            image,
            place,
            used: true,
        })
    }
}

impl Emoji {
    pub fn lower(&mut self, scene: Scene) -> Scene {
        let mut result = Scene::with_tolerance(scene.tolerance);
        for command in scene.commands {
            match command {
                GlyphRun(run) => self.replace(run, &mut result.commands),
                other => result.commands.push(other),
            }
        }
        let all = self
            .pictures
            .values()
            .flatten()
            .map(|it| it.image.data.data().len())
            .sum::<usize>();
        if all > LIMIT {
            self.pictures
                .retain(|_, picture| picture.as_ref().is_some_and(|it| it.used));
        }
        for picture in self.pictures.values_mut().flatten() {
            picture.used = false;
        }
        if self.fonts.len() > 100 {
            self.fonts.clear();
        }
        result
    }

    fn replace(&mut self, mut run: GlyphRunCommand, commands: &mut Vec<RenderCommand>) {
        let key = (run.font_data.data.id(), run.font_data.index);
        let font = *self
            .fonts
            .entry(key)
            .or_insert_with(|| Kind::of(&run.font_data));
        let size = f64::from(run.font_size);
        let font = match font {
            Kind::Outlines => return commands.push(GlyphRun(run)),
            Kind::Layers => return fade(run, size, commands),
            Kind::Pictures(font) => font,
        };

        let own = run.glyph_transform.unwrap_or_default();
        let [a, b, c, d, ..] = (run.transform * own).as_coeffs();
        let scale = (a * d - b * c).abs().sqrt();
        // 0.01, as a scale of 3 can come out as a little more.
        let fits = |pixels: &f64| *pixels + 0.01 >= size * scale;
        let pixels = SIZES.into_iter().find(fits).unwrap_or(SIZES[5]);

        // Pictures have the transparency of the text's color.
        let mut sampler = ImageSampler {
            alpha: run.brush_alpha,
            ..Default::default()
        };
        if let Paint::Solid(color) = &run.brush {
            sampler.alpha *= color.components[3];
        }
        let mut rest = Vec::new();
        for glyph in &run.glyphs {
            let picture = self
                .pictures
                .entry((key, glyph.id, pixels as u32))
                .or_insert_with(|| font.picture(&run.font_data, glyph.id, pixels));
            let Some(picture) = picture else {
                rest.push(*glyph);
                continue;
            };
            picture.used = true;
            let image = picture.image.clone();
            let area = Rect::new(0., 0., image.width.into(), image.height.into());
            commands.push(RenderCommand::Fill(FillCommand {
                fill: Fill::NonZero,
                transform: run.transform
                    * Affine::translate((f64::from(glyph.x), f64::from(glyph.y)))
                    * own
                    * Affine::scale(size)
                    * picture.place,
                brush: Paint::Image(ImageBrush { image, sampler }),
                brush_transform: None,
                shape: area.to_path(0.1),
                anti_aliasing: AntiAliasing::Enabled,
            }));
        }
        if !rest.is_empty() {
            run.glyphs = rest;
            commands.push(GlyphRun(run));
        }
    }
}

/// The layers of a glyph cover each other, so only the whole can be see-through.
fn fade(mut run: GlyphRunCommand, size: f64, commands: &mut Vec<RenderCommand>) {
    let mut alpha = std::mem::replace(&mut run.brush_alpha, 1.);
    if let Paint::Solid(color) = &mut run.brush {
        alpha *= std::mem::replace(&mut color.components[3], 1.);
    }
    let points = run
        .glyphs
        .iter()
        .map(|it| Rect::from_center_size((f64::from(it.x), f64::from(it.y)), (0., 0.)));
    let area = points.reduce(|all, point| all.union(point));
    let Some(area) = area.filter(|_| alpha < 1.) else {
        return commands.push(GlyphRun(run));
    };
    commands.push(PushLayer(LayerCommand {
        fill: Fill::NonZero,
        blend: BlendMode::default(),
        alpha,
        transform: run.transform,
        clip: area.inflate(2. * size, 2. * size).to_path(0.1),
        filter: None,
        backdrop_filter: None,
    }));
    commands.extend([GlyphRun(run), PopLayer]);
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{Glyph, GlyphPixelSnap, PaintScene};
    use peniko::Color;

    /// A font whose glyph 1 is a PNG of 40 by 40 pixels: red on the left, blue on the right,
    /// and the upper quarter of the left empty.
    fn font() -> FontData {
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_fn(40, 40, |x, y| match (x < 20, y < 10) {
            (true, true) => image::Rgba([0; 4]),
            (true, false) => image::Rgba([255, 0, 0, 255]),
            (false, _) => image::Rgba([0, 0, 255, 255]),
        })
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
        let png = png.into_inner();
        let long = |value: usize| (value as u32).to_be_bytes();
        // One size of 40 pixels, with nothing for glyph 0.
        let mut sbix = [&[0, 1, 0, 1][..], &long(1), &long(12), &[0, 40, 0, 72]].concat();
        sbix.extend([20, 20, 28 + png.len(), 28 + png.len()].map(long).concat());
        sbix.extend([&[0; 4][..], b"png ", &png].concat());
        font_of(&[(b"sbix", &sbix)])
    }

    /// A font of three glyphs with an em of 1000 units, each as wide as that.
    fn font_of(own: &[(&[u8; 4], &[u8])]) -> FontData {
        let long = |value: usize| (value as u32).to_be_bytes();
        let mut head = [0; 54];
        head[..4].copy_from_slice(&[0, 1, 0, 0]);
        head[12..16].copy_from_slice(&long(0x5F0F_3CF5));
        head[18..20].copy_from_slice(&1000u16.to_be_bytes());
        let mut hhea = [0; 36];
        hhea[..4].copy_from_slice(&[0, 1, 0, 0]);
        hhea[34..].copy_from_slice(&[0, 3]);
        let hmtx = [3, 232, 0, 0].repeat(3);
        let mut maxp = [0; 32];
        maxp[..6].copy_from_slice(&[0, 1, 0, 0, 0, 3]);
        let mut tables: Vec<(&[u8; 4], &[u8])> = vec![
            (b"head", &head),
            (b"hhea", &hhea),
            (b"hmtx", &hmtx),
            (b"maxp", &maxp),
        ];
        tables.extend(own);
        tables.sort();
        let mut font = [&[0, 1, 0, 0, 0, tables.len() as u8][..], &[0; 6]].concat();
        let mut at = font.len() + 16 * tables.len();
        for (tag, table) in &tables {
            font.extend([&tag[..], &long(0), &long(at), &long(table.len())].concat());
            at += table.len();
        }
        font.extend(tables.iter().flat_map(|(_, table)| table.iter().copied()));
        FontData::new(Blob::from(font), 0)
    }

    const SIDE: usize = 400;
    fn picture_of(scene: Scene) -> Vec<u8> {
        let mut pixels = vec![0; SIDE * SIDE * 4];
        let mut renderer = crate::renderer::Renderer::new(SIDE as u32, SIDE as u32);
        renderer.render(&scene, &mut pixels).unwrap();
        pixels
    }
    /// The glyph's picture, with its origin in the middle of the page.
    fn drawn(font: &FontData, glyph: u32, transform: Affine, own: Option<Affine>) -> Scene {
        let mut scene = Scene::new();
        scene.draw_glyphs(
            font,
            40.,
            GlyphPixelSnap::None,
            &[],
            Default::default(),
            Fill::NonZero,
            Color::BLACK,
            1.,
            Affine::translate((200., 200.)) * transform,
            own,
            [Glyph {
                id: glyph,
                x: 0.,
                y: 0.,
            }]
            .into_iter(),
            AntiAliasing::Enabled,
        );
        scene
    }

    #[test]
    fn draws_pictures_in_every_direction_and_size() {
        let font = font();
        let slant = Affine::skew(-0.25, 0.);
        let cases = [
            ("upright", Affine::IDENTITY, None),
            ("turned", Affine::rotate(0.4), None),
            (
                "turned by a right angle",
                Affine::rotate(std::f64::consts::FRAC_PI_2),
                None,
            ),
            ("skewed", slant, None),
            ("slanted by <i>", Affine::IDENTITY, Some(slant)),
            ("mirrored", Affine::scale_non_uniform(-1., 1.), None),
            ("upside down", Affine::scale_non_uniform(1., -1.), None),
            ("large", Affine::scale(4.), None),
            ("wide", Affine::scale_non_uniform(4., 1.), None),
        ];
        for (name, transform, own) in cases {
            let pixels = picture_of(Emoji::default().lower(drawn(&font, 1, transform, own)));
            let whole = Affine::translate((200., 200.)) * transform * own.unwrap_or_default();
            // Points of the glyph, with y down from its origin, and their color.
            let red = [255, 0, 0, 255];
            let blue = [0, 0, 255, 255];
            for (x, y, color) in [
                (10., -10., red),
                (30., -10., blue),
                (30., -35., blue),
                (10., -35., [0; 4]),
                (-5., -10., [0; 4]),
                (10., 5., [0; 4]),
            ] {
                let at = whole * peniko::kurbo::Point::new(x, y);
                let at = (at.y as usize * SIDE + at.x as usize) * 4;
                assert_eq!(pixels[at..at + 4], color, "{name}: {x} {y}");
            }
        }
    }

    #[test]
    fn a_size_of_nothing_or_too_much_does_not_end_the_app() {
        let font = font();
        for scale in [0., 1e-9, 1e6, 1e30, f64::INFINITY, f64::NAN] {
            for turn in [0., 0.4] {
                let transform = Affine::rotate(turn) * Affine::scale(scale);
                picture_of(Emoji::default().lower(drawn(&font, 1, transform, None)));
            }
        }
    }

    #[test]
    fn a_glyph_of_layers_fades_as_a_whole() {
        let font = font_of(&[(b"COLR", &[0; 14]), (b"CPAL", &[0; 12])]);
        let lowered = |alpha: f32| {
            let mut scene = drawn(&font, 1, Affine::IDENTITY, None);
            if let GlyphRun(run) = &mut scene.commands[0] {
                run.brush = Paint::Solid(Color::new([1., 0., 0., alpha]));
            }
            Emoji::default().lower(scene).commands
        };
        assert_eq!(lowered(1.).len(), 1);
        let [PushLayer(group), GlyphRun(run), PopLayer] = &lowered(0.4)[..] else {
            panic!("no group")
        };
        assert_eq!(group.alpha, 0.4);
        assert!(matches!(&run.brush, Paint::Solid(color) if color.components[3] == 1.));
    }

    #[test]
    fn keeps_its_images_and_the_other_glyphs() {
        let font = font();
        let mut emoji = Emoji::default();
        let turned = || drawn(&font, 1, Affine::rotate(0.4), None);
        assert!(emoji.lower(turned()) == emoji.lower(turned()));
        // Glyph 0 has no picture.
        let other = drawn(&font, 0, Affine::IDENTITY, None);
        assert!(emoji.lower(other.clone()) == other);
    }

    /// See glifo.patch.
    #[test]
    fn a_damaged_glyph_is_empty() {
        let numbers = |all: &[i16]| {
            all.iter()
                .flat_map(|it| it.to_be_bytes())
                .collect::<Vec<_>>()
        };
        // One line around a square from 0 to 1000, and then the four points, each after the last.
        let mut square = numbers(&[1, 0, 0, 1000, 1000, 3, 0]);
        square.extend([1; 4]);
        square.extend(numbers(&[0, 1000, 0, -1000, 0, 0, 1000, 0]));
        // The line of this one ends at a point that does not exist.
        let damaged = numbers(&[1, 0, 0, 1000, 1000, 30_000, 0]);
        let ends = [0, 0, damaged.len(), damaged.len() + square.len()];
        let loca = numbers(&ends.map(|at| at as i16 / 2));
        let font = font_of(&[(b"glyf", &[damaged, square].concat()), (b"loca", &loca)]);
        let middle = (180 * SIDE + 220) * 4;
        let color = |glyph| picture_of(drawn(&font, glyph, Affine::IDENTITY, None))[middle + 3];
        assert_eq!([1, 2].map(color), [0, 255]);
    }
}
