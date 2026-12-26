//! Emoji on iOS. The system's font keeps their pictures in a format of Apple's own, `emjc`,
//! that the renderer cannot read. Core Text draws them here, and an image takes the place of
//! each such glyph. A font with PNG pictures, as on the Mac, stays as it is.

use anyrender::{
    AntiAliasing, Paint, Scene,
    recording::{
        FillCommand, GlyphRunCommand,
        RenderCommand::{self, GlyphRun},
    },
};
use peniko::{
    Blob, Fill, ImageAlphaType, ImageBrush, ImageData, ImageFormat, ImageSampler, Style,
    kurbo::{Affine, Rect, Shape},
};
use std::collections::HashMap;
use std::ffi::{c_char, c_void};

/// The largest pictures that the font has.
const LARGEST: f64 = 160.;
/// The bytes of the kept pictures, above which only those of the current frame stay.
const LIMIT: usize = 8 * 1024 * 1024;

/// A glyph's picture for one size, and where it is from the glyph's origin, with y down.
struct Picture {
    image: ImageData,
    left: f64,
    top: f64,
    used: bool,
}

/// The same glyph must keep its image, or the document would count as changed in every frame.
#[derive(Default)]
pub struct Emoji {
    /// By glyph and pixels. `None` is a glyph without a picture, such as the space.
    pictures: HashMap<(u16, u32), Option<Picture>>,
    /// Where the glyphs of a font's largest pictures are, by the font's data and index.
    fonts: HashMap<(u64, u32), Option<Strike>>,
}

/// The part of the font's `sbix` table with the largest pictures.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Strike {
    at: usize,
    glyphs: u32,
}

fn number<const N: usize>(data: &[u8], at: usize) -> Option<u32> {
    let bytes = data.get(at..at.checked_add(N)?)?;
    Some(
        bytes
            .iter()
            .fold(0, |all, byte| all << 8 | u32::from(*byte)),
    )
}

impl Strike {
    fn of(data: &[u8], index: u32) -> Option<Self> {
        let face = match data.get(..4)? {
            b"ttcf" => number::<4>(data, 12 + 4 * index as usize)? as usize,
            _ => 0,
        };
        let table = |tag: &[u8]| {
            (0..number::<2>(data, face + 4)? as usize)
                .map(|i| face + 12 + 16 * i)
                .find(|at| data.get(*at..at + 4) == Some(tag))
                .and_then(|at| number::<4>(data, at + 8))
                .map(|at| at as usize)
        };
        let sbix = table(b"sbix")?;
        let glyphs = number::<2>(data, table(b"maxp")? + 4)?;
        (0..number::<4>(data, sbix + 4)?.min(64) as usize)
            .filter_map(|i| Some(sbix + number::<4>(data, sbix + 8 + 4 * i)? as usize))
            .max_by_key(|at| number::<2>(data, *at))
            .map(|at| Self { at, glyphs })
    }
    /// Whether only Apple's code can draw this glyph. `dupe` and `flip` name another glyph.
    fn is_apples(&self, data: &[u8], glyph: u32) -> bool {
        let at = |glyph: u32| number::<4>(data, self.at + 4 + 4 * glyph as usize);
        let tag = || {
            (glyph < self.glyphs).then_some(())?;
            let (from, to) = (at(glyph)? as usize, at(glyph + 1)? as usize);
            (from < to).then_some(())?;
            data.get(self.at + from + 4..self.at + from + 8)
        };
        matches!(tag(), Some(b"emjc" | b"dupe" | b"flip"))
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
        let font = &run.font_data;
        let data = font.data.data();
        let strike = self
            .fonts
            .entry((font.data.id(), font.index))
            .or_insert_with(|| Strike::of(data, font.index));
        let Some(strike) = *strike else {
            return commands.push(GlyphRun(run));
        };
        let (apples, rest) = std::mem::take(&mut run.glyphs)
            .into_iter()
            .partition::<Vec<_>, _>(|glyph| strike.is_apples(data, glyph.id));
        run.glyphs = rest;

        // Emoji have the transparency of the text's color, and no outline.
        let mut sampler = ImageSampler {
            alpha: run.brush_alpha,
            ..Default::default()
        };
        if let Paint::Solid(color) = &run.brush {
            sampler.alpha *= color.components[3];
        }
        let size = f64::from(run.font_size);
        let own = run.glyph_transform.unwrap_or_default();
        let scale = (run.transform * own).determinant().abs().sqrt();
        let pixels = (size * scale).ceil().clamp(1., LARGEST);
        for glyph in apples {
            if !matches!(run.style, Style::Fill(_)) || !pixels.is_finite() {
                break;
            }
            let id = glyph.id as u16;
            let picture = self
                .pictures
                .entry((id, pixels as u32))
                .or_insert_with(|| draw(id, pixels, strike.glyphs));
            let Some(picture) = picture else { continue };
            picture.used = true;
            let image = picture.image.clone();
            let area = Rect::new(0., 0., image.width.into(), image.height.into());
            commands.push(RenderCommand::Fill(FillCommand {
                fill: Fill::NonZero,
                transform: run.transform
                    * Affine::translate((f64::from(glyph.x), f64::from(glyph.y)))
                    * own
                    * Affine::scale(size / pixels)
                    * Affine::translate((picture.left, picture.top)),
                brush: Paint::Image(ImageBrush { image, sampler }),
                brush_transform: None,
                shape: area.to_path(0.1),
                anti_aliasing: AntiAliasing::Enabled,
            }));
        }
        if !run.glyphs.is_empty() {
            commands.push(GlyphRun(run));
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Area {
    origin: Point,
    size: Point,
}
type Ref = *const c_void;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFStringCreateWithCString(allocator: Ref, text: *const c_char, encoding: u32) -> Ref;
    fn CFRelease(object: Ref);
}
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGColorSpaceSRGB: Ref;
    fn CGColorSpaceCreateWithName(name: Ref) -> Ref;
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits: usize,
        stride: usize,
        space: Ref,
        info: u32,
    ) -> Ref;
}
#[link(name = "CoreText", kind = "framework")]
unsafe extern "C" {
    fn CTFontCreateWithName(name: Ref, size: f64, matrix: Ref) -> Ref;
    fn CTFontGetGlyphCount(font: Ref) -> isize;
    fn CTFontGetBoundingRectsForGlyphs(
        font: Ref,
        orientation: u32,
        glyphs: *const u16,
        areas: *mut Area,
        count: isize,
    ) -> Area;
    fn CTFontDrawGlyphs(
        font: Ref,
        glyphs: *const u16,
        at: *const Point,
        count: usize,
        context: Ref,
    );
}

/// An object that this file made, or null.
struct Own(Ref);
impl Drop for Own {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: it came from a function that gives its caller the object.
            unsafe { CFRelease(self.0) };
        }
    }
}

/// The picture of a glyph of the system's emoji font, which must have as many glyphs as the
/// page's: another version of the font would have other numbers for them.
fn draw(glyph: u16, pixels: f64, glyphs: u32) -> Option<Picture> {
    const UTF8: u32 = 0x0800_0100;
    const PREMULTIPLIED_LAST: u32 = 1;
    // SAFETY: each pointer is to a value of this function, each object is checked for null, and
    // the context ends before its pixels.
    unsafe {
        let name = Own(CFStringCreateWithCString(
            std::ptr::null(),
            c"AppleColorEmoji".as_ptr(),
            UTF8,
        ));
        if name.0.is_null() {
            return None;
        }
        let font = Own(CTFontCreateWithName(name.0, pixels, std::ptr::null()));
        if font.0.is_null() || CTFontGetGlyphCount(font.0) != glyphs as isize {
            return None;
        }
        let area = CTFontGetBoundingRectsForGlyphs(font.0, 0, &glyph, std::ptr::null_mut(), 1);
        if !(area.size.x > 0. && area.size.y > 0.) {
            return None;
        }
        // One more pixel around it, for the renderer's smoothing.
        let (left, bottom) = (area.origin.x.floor() - 1., area.origin.y.floor() - 1.);
        let width = (area.origin.x + area.size.x).ceil() + 1. - left;
        let height = (area.origin.y + area.size.y).ceil() + 1. - bottom;
        if width > 1000. || height > 1000. {
            return None;
        }
        let mut data = vec![0u8; width as usize * height as usize * 4];
        let space = Own(CGColorSpaceCreateWithName(kCGColorSpaceSRGB));
        let context = Own(CGBitmapContextCreate(
            data.as_mut_ptr().cast(),
            width as usize,
            height as usize,
            8,
            width as usize * 4,
            space.0,
            PREMULTIPLIED_LAST,
        ));
        if context.0.is_null() {
            return None;
        }
        CTFontDrawGlyphs(
            font.0,
            &glyph,
            &Point {
                x: -left,
                y: -bottom,
            },
            1,
            context.0,
        );
        drop(context);
        let image = ImageData {
            data: Blob::from(data),
            format: ImageFormat::Rgba8,
            alpha_type: ImageAlphaType::AlphaPremultiplied,
            width: width as u32,
            height: height as u32,
        };
        Some(Picture {
            image,
            left,
            top: -(bottom + height),
            used: true,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A font with two sizes of three glyphs: Apple's format, PNG, and nothing.
    fn font() -> Vec<u8> {
        let long = |value: u32| value.to_be_bytes();
        let strike = |size: u16| {
            let mut strike = [size.to_be_bytes(), [0, 72]].concat();
            strike.extend([20, 32, 44, 44].map(long).concat());
            strike.extend(b"\0\0\0\0emjcdata\0\0\0\0png data");
            strike
        };
        let mut font = [&long(0x0001_0000)[..], &[0, 2, 0, 0, 0, 0, 0, 0]].concat();
        for (tag, at, len) in [(b"maxp", 44, 6), (b"sbix", 50, 104)] {
            font.extend([&tag[..], &long(0), &long(at), &long(len)].concat());
        }
        font.extend([0, 1, 0, 0, 0, 3]);
        font.extend([&[0, 1, 0, 1][..], &long(2), &long(16), &long(60)].concat());
        font.extend(strike(40));
        font.extend(strike(160));
        font
    }

    #[test]
    fn finds_the_glyphs_that_only_apple_can_draw() {
        let font = font();
        let strike = Strike::of(&font, 0).unwrap();
        assert_eq!(strike, Strike { at: 110, glyphs: 3 });
        let found = [0, 1, 2, 3, u32::MAX].map(|glyph| strike.is_apples(&font, glyph));
        assert_eq!(found, [true, false, false, false, false]);
        for end in 0..font.len() {
            // A damaged font must not end the app.
            if let Some(strike) = Strike::of(&font[..end], 0) {
                strike.is_apples(&font[..end], 0);
            }
        }
        assert_eq!(Strike::of(b"wOF2", 0), None);
    }
}
