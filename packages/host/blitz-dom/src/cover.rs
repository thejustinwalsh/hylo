//! Finds the parts of the page that a layer can draw to, so that the host blends
//! only those over the game. They can be too large, but never too small.

use crate::filters::margins;
use anyrender::{
    BoxShadowKind, Paint,
    filters::FilterEffect,
    recording::{
        GlyphRunCommand,
        RenderCommand::{self, *},
    },
};
use peniko::{
    Style,
    kurbo::{Affine, Rect, Shape, Stroke as Pen},
};
use skrifa::{FontRef, raw::TableProvider};
#[cfg(any(feature = "shared-gpu", test))]
use skrifa::{
    GlyphId, MetadataProvider, Tag,
    instance::{LocationRef, Size},
    outline::{
        DrawSettings, Engine, HintingInstance, HintingOptions, OutlineGlyphCollection, OutlinePen,
        SmoothMode, Target,
    },
};

#[cfg(any(feature = "shared-gpu", test))]
use peniko::kurbo::Size as Extent;
#[cfg(any(feature = "shared-gpu", test))]
use std::collections::HashMap;

/// For anti-aliased edges, and for a shape without a width.
const EDGE: f64 = 1.;

/// What an open group does to the area of its content.
enum Group {
    Clip(Rect),
    /// Its filter draws this far around the content.
    Grow(f64, f64),
    /// Its filter can draw anywhere.
    Anywhere,
}

/// Follows the open groups of a scene.
pub struct Cover {
    page: Rect,
    open: Vec<Group>,
}

fn is_clear(paint: &Paint) -> bool {
    matches!(paint, Paint::Solid(color) if color.components[3] == 0.)
}

fn outline(shape: Rect, stroke: &Pen) -> Rect {
    // The corner of a miter join, or of a square cap.
    let reach = stroke.width.abs() * 0.5 * stroke.miter_limit.abs().max(2.);
    shape.inflate(reach, reach)
}

fn glyphs(run: &GlyphRunCommand) -> Option<Rect> {
    let font = FontRef::from_index(run.font_data.data.as_ref(), run.font_data.index).ok()?;
    let head = font.head().ok()?;
    let em = f64::from(run.font_size);
    let unit = em / f64::from(head.units_per_em()).max(1.);
    let [left, bottom, right, top] =
        [head.x_min(), head.y_min(), head.x_max(), head.y_max()].map(|it| f64::from(it) * unit);
    // Half an em more, as a variable font can draw out of the box of its default.
    let mut one = Rect::new(left, -top, right, -bottom).abs().inflate(em * 0.5, em * 0.5);
    one = one.inflate(run.embolden.x.abs() * em.max(1.), run.embolden.y.abs() * em.max(1.));
    if let Style::Stroke(stroke) = &run.style {
        one = outline(one, stroke);
    }
    if let Some(transform) = run.glyph_transform {
        one = transform.transform_rect_bbox(one);
    }
    let mut places = run.glyphs.iter().map(|it| (f64::from(it.x), f64::from(it.y)));
    let (x, y) = places.next()?;
    let first = Rect::new(x, y, x, y);
    let all = places.fold(first, |all, place| all.union_pt(place));
    Some(Rect::new(all.x0 + one.x0, all.y0 + one.y0, all.x1 + one.x1, all.y1 + one.y1))
}

/// Device-space outline bounds for the static monochrome glyphs in a document.
#[cfg(any(feature = "shared-gpu", test))]
#[derive(Default)]
pub(crate) struct GlyphCache {
    ink: HashMap<GlyphKey, Option<Extent>>,
}

#[cfg(any(feature = "shared-gpu", test))]
#[derive(Clone, Copy, Hash, PartialEq, Eq)]
struct GlyphKey {
    font: u64,
    face: u32,
    size: u32,
    hinted: bool,
    glyph: u32,
}

#[cfg(any(feature = "shared-gpu", test))]
impl GlyphCache {
    /// The right and lower ink edges of a static monochrome run drawn by the Vello/GliFo outline path.
    pub(crate) fn extent(&mut self, run: &GlyphRunCommand) -> Option<Extent> {
        let [scale, yx, xy, scale_y, tx, ty] = run.transform.as_coeffs();
        if !(0.125..=8.).contains(&scale)
            || scale != scale_y
            || xy != 0.
            || yx != 0.
            || tx.abs() > 32768.
            || ty.abs() > 32768.
            || !tx.is_finite()
            || !ty.is_finite()
            || run.glyph_transform.is_some()
            || run.embolden != peniko::kurbo::Vec2::ZERO
            || !run.normalized_coords.is_empty()
            || !matches!(run.style, Style::Fill(_))
            || !matches!(run.brush, Paint::Solid(_))
            || !(0.25..=256.).contains(&run.font_size)
        {
            return None;
        }

        let size = run.font_size * scale as f32;
        let key = GlyphKey {
            font: run.font_data.data.id(),
            face: run.font_data.index,
            size: size.to_bits(),
            hinted: run.pixel_snap.hints(),
            glyph: 0,
        };
        if run.glyphs.is_empty() {
            GlyphOutlines::new(run, size, key.hinted)?;
            return Some(Extent::ZERO);
        }
        let mut outlines = None;
        let mut edge = Extent::ZERO;
        for glyph in &run.glyphs {
            if !(glyph.x.abs() <= 32768. && glyph.y.abs() <= 32768.) {
                return None;
            }
            let key = GlyphKey { glyph: glyph.id, ..key };
            let extent = match self.ink.get(&key) {
                Some(extent) => *extent,
                None => {
                    if outlines.is_none() {
                        outlines = Some(GlyphOutlines::new(run, size, key.hinted)?);
                    }
                    let extent = outlines.as_ref()?.extent(glyph.id)?;
                    if self.ink.len() >= 2048 {
                        self.ink.clear();
                    }
                    self.ink.insert(key, extent);
                    extent
                }
            };
            if let Some(extent) = extent {
                let origin = Extent::new(
                    f64::from(glyph.x) * scale + tx,
                    f64::from(glyph.y) * scale + ty,
                );
                // Allow for a snapped origin, antialiasing and subpixel conversion.
                edge = edge.max(origin + extent + Extent::new(4., 4.));
            }
        }
        Some(edge)
    }
}

#[cfg(any(feature = "shared-gpu", test))]
struct GlyphOutlines<'a> {
    outlines: OutlineGlyphCollection<'a>,
    hint: Option<HintingInstance>,
    draw_scale: f64,
    draw_size: Size,
}

#[cfg(any(feature = "shared-gpu", test))]
impl<'a> GlyphOutlines<'a> {
    fn new(run: &'a GlyphRunCommand, size: f32, hinted: bool) -> Option<Self> {
        let font = FontRef::from_index(run.font_data.data.as_ref(), run.font_data.index).ok()?;
        if [b"fvar", b"COLR", b"CBDT", b"EBDT", b"sbix", b"SVG "]
            .iter()
            .any(|tag| font.data_for_tag(Tag::new(tag)).is_some())
        {
            return None;
        }
        let outlines = font.outline_glyphs();
        let (hint, draw_scale, draw_size) = if hinted {
            // Match GliFo's configured outline hinter at the absorbed device scale.
            let settings = HintingOptions {
                engine: Engine::AutoFallback,
                target: Target::Smooth {
                    mode: SmoothMode::Lcd,
                    symmetric_rendering: false,
                    preserve_linear_metrics: true,
                },
            };
            let size = Size::new(size);
            let hint = HintingInstance::new(&outlines, size, LocationRef::default(), settings).ok()?;
            (Some(hint), 1., size)
        } else {
            let units = f32::from(font.head().ok()?.units_per_em());
            if units <= 0. {
                return None;
            }
            (None, f64::from(size / units), Size::new(units))
        };
        Some(Self { outlines, hint, draw_scale, draw_size })
    }

    fn extent(&self, glyph: u32) -> Option<Option<Extent>> {
        let mut hull = OutlineHull::default();
        let settings = match &self.hint {
            Some(hinter) => DrawSettings::hinted(hinter, false),
            None => DrawSettings::unhinted(self.draw_size, LocationRef::default()),
        };
        self.outlines.get(GlyphId::new(glyph))?.draw(settings, &mut hull).ok()?;
        // GliFo flips the font Y axis.
        (!hull.invalid).then(|| hull.edge.map(|edge| edge * self.draw_scale))
    }
}

/// The curve stays inside the hull of its control points.
#[cfg(any(feature = "shared-gpu", test))]
#[derive(Default)]
struct OutlineHull {
    edge: Option<Extent>,
    invalid: bool,
}

#[cfg(any(feature = "shared-gpu", test))]
impl OutlineHull {
    fn point(&mut self, x: f32, y: f32) {
        if !(x.abs() <= 32768. && y.abs() <= 32768.) {
            self.invalid = true;
        } else {
            let point = Extent::new(f64::from(x), -f64::from(y));
            self.edge = Some(self.edge.map_or(point, |old| old.max(point)));
        }
    }
}

#[cfg(any(feature = "shared-gpu", test))]
impl OutlinePen for OutlineHull {
    fn move_to(&mut self, x: f32, y: f32) {
        self.point(x, y);
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.point(x, y);
    }

    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        self.point(cx, cy);
        self.point(x, y);
    }

    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        self.point(cx0, cy0);
        self.point(cx1, cy1);
        self.point(x, y);
    }

    fn close(&mut self) {}
}

impl Cover {
    pub fn new(page: Rect) -> Self {
        Self { page, open: Vec::new() }
    }

    /// The part of the page that the next command draws to.
    pub fn next(&mut self, command: &RenderCommand) -> Option<Rect> {
        let place = |transform: Affine, rect: Rect| {
            transform.transform_rect_bbox(rect).inflate(EDGE, EDGE)
        };
        let drawn = match command {
            PushLayer(layer) => {
                let effect = layer.filter.as_ref().map(|filter| filter.nodes());
                self.open.push(match effect {
                    None => Group::Clip(place(layer.transform, layer.clip.bounding_box())),
                    Some([]) => Group::Grow(0., 0.),
                    Some([node]) => match &node.effect {
                        effect @ (FilterEffect::GaussianBlur(_) | FilterEffect::DropShadow(_)) => {
                            let (blur, distance) = margins(effect, layer.transform);
                            Group::Grow(blur.x + distance.x + EDGE, blur.y + distance.y + EDGE)
                        }
                        _ => Group::Anywhere,
                    },
                    Some(_) => Group::Anywhere,
                });
                // Such a filter needs no content.
                return matches!(self.open.last(), Some(Group::Anywhere)).then_some(self.page);
            }
            PushClipLayer(clip) => {
                self.open.push(Group::Clip(place(clip.transform, clip.clip.bounding_box())));
                return None;
            }
            PushMaskLayer(_) => {
                self.open.push(Group::Grow(0., 0.));
                return None;
            }
            PopLayer => {
                self.open.pop();
                return None;
            }
            Fill(fill) if is_clear(&fill.brush) => return None,
            Stroke(stroke) if is_clear(&stroke.brush) => return None,
            GlyphRun(run) if is_clear(&run.brush) || run.glyphs.is_empty() => return None,
            BoxShadow(shadow) if shadow.color.components[3] == 0. => return None,
            Fill(fill) => place(fill.transform, fill.shape.bounding_box()),
            Stroke(stroke) => {
                place(stroke.transform, outline(stroke.shape.bounding_box(), &stroke.style))
            }
            // A font that cannot be read gets the whole page.
            GlyphRun(run) => glyphs(run).map_or(self.page, |rect| place(run.transform, rect)),
            BoxShadow(shadow) => {
                let mut rect = shadow.box_shape.rect;
                if shadow.kind != BoxShadowKind::Inset {
                    let reach = shadow.spread.max(0.) + shadow.std_dev.abs() * 6.;
                    rect = rect.union((rect + shadow.offset).inflate(reach, reach));
                }
                place(shadow.transform, rect)
            }
        };
        let shown = self.open.iter().rev().fold(drawn, |rect, group| match group {
            Group::Clip(clip) => rect.intersect(*clip),
            Group::Grow(..) if rect.is_zero_area() => rect,
            Group::Grow(x, y) => rect.inflate(*x, *y),
            Group::Anywhere => self.page,
        });
        let shown = shown.intersect(self.page);
        // Also false for a size that is not a number, which the renderer does not draw.
        (shown.width() > 0. && shown.height() > 0.).then_some(shown)
    }
}

/// Left, top, right and bottom in device pixels.
pub type Area = [u16; 4];
/// More areas than this cost more than they save.
const MOST: usize = 1024;

/// Areas that cover `rects`, and do not overlap each other.
pub fn areas(rects: &[Rect], page: Rect) -> Vec<Area> {
    if rects.is_empty() {
        return Vec::new();
    }
    let size = (page.width().max(page.height()) / 128.).ceil().max(32.);
    let count = |length: f64| (length / size).ceil().max(1.) as usize;
    let (columns, rows) = (count(page.width()), count(page.height()));
    let mut used = vec![false; columns * rows];
    for rect in rects {
        let range = |from: f64, to: f64, most: usize| {
            let last = ((to / size).ceil().max(0.) as usize).min(most);
            ((from / size).floor().max(0.) as usize).min(last)..last
        };
        for row in range(rect.y0, rect.y1, rows) {
            used[row * columns..][range(rect.x0, rect.x1, columns)].fill(true);
        }
    }
    let mut areas = join(&used, columns);
    if areas.len() > MOST {
        // One for each row, from its first to its last.
        for row in used.chunks_mut(columns) {
            let mut places = (0..columns).filter(|&column| row[column]);
            if let Some(first) = places.next() {
                let last = places.next_back().unwrap_or(first);
                row[first..=last].fill(true);
            }
        }
        areas = join(&used, columns);
    }
    let edge = |cell: usize, length: f64| (cell as f64 * size).min(length) as u16;
    areas
        .into_iter()
        .map(|[left, top, right, bottom]| {
            let (width, height) = (page.width(), page.height());
            [edge(left, width), edge(top, height), edge(right, width), edge(bottom, height)]
        })
        .collect()
}

/// Rectangles of the used cells. Rows with the same cells become one.
fn join(used: &[bool], columns: usize) -> Vec<[usize; 4]> {
    let mut done: Vec<[usize; 4]> = Vec::new();
    // Those that reach the row above.
    let mut above: Vec<[usize; 4]> = Vec::new();
    for (row, cells) in used.chunks(columns).enumerate() {
        let mut runs = Vec::new();
        let mut column = 0;
        while column < columns {
            let end = cells[column..].iter().position(|&it| it != cells[column]);
            let end = end.map_or(columns, |length| column + length);
            if cells[column] {
                let known = above.iter().position(|it| it[0] == column && it[2] == end);
                let top = known.map_or(row, |i| above.swap_remove(i)[1]);
                runs.push([column, top, end, row + 1]);
            }
            column = end;
        }
        done.append(&mut above);
        above = runs;
    }
    done.append(&mut above);
    done
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, Filter, PaintScene, Scene};
    use peniko::{BlendMode, Color, Fill};
    use std::sync::Arc;

    const PAGE: Rect = Rect::new(0., 0., 1000., 500.);

    fn covered(draw: impl FnOnce(&mut Scene)) -> Vec<Rect> {
        let mut scene = Scene::new();
        draw(&mut scene);
        let mut cover = Cover::new(PAGE);
        scene.commands.iter().filter_map(|command| cover.next(command)).collect()
    }
    fn fill(scene: &mut Scene, color: Color, area: Rect) {
        scene.fill(Fill::NonZero, Affine::IDENTITY, color, None, &area, AntiAliasing::Enabled);
    }

    #[test]
    fn clips_and_clear_colors_draw_less() {
        let area = Rect::new(100., 100., 300., 200.);
        let rects = covered(|scene| {
            fill(scene, Color::TRANSPARENT, PAGE);
            scene.push_clip_layer(Fill::NonZero, Affine::IDENTITY, &area);
            fill(scene, Color::BLACK, PAGE);
            scene.pop_layer();
            fill(scene, Color::BLACK, Rect::new(2000., 0., 3000., 10.));
        });
        assert_eq!(rects, [area.inflate(EDGE, EDGE)]);
    }

    #[test]
    fn a_blur_draws_around_its_content_but_not_out_of_the_clip_around_it() {
        let blur = Arc::new(Filter::linear_list([FilterEffect::blur(10.)], PAGE));
        let clip = Rect::new(0., 0., 1000., 210.);
        let rects = covered(|scene| {
            let blend = BlendMode::default();
            scene.push_clip_layer(Fill::NonZero, Affine::IDENTITY, &clip);
            scene.push_layer(Fill::NonZero, blend, 1., Affine::IDENTITY, &PAGE, Some(blur), None);
            fill(scene, Color::BLACK, Rect::new(400., 150., 500., 200.));
        });
        let [rect] = rects[..] else { panic!("{rects:?}") };
        assert!(rect.x0 <= 370. && rect.x1 >= 530. && rect.y0 <= 120.);
        assert_eq!(rect.y1, 211.);
    }

    #[test]
    fn areas_cover_all_and_do_not_overlap() {
        let mut seed = 7u32;
        let mut random = |most: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from((seed >> 8) % most)
        };
        for (count, side) in [(0, 9), (1, 900), (12, 300), (60, 90), (4000, 3)] {
            let rects: Vec<Rect> = (0..count)
                .map(|_| {
                    let (x, y) = (random(4900), random(2900));
                    Rect::new(x, y, x + random(side) + 1., y + random(side) + 1.)
                })
                .collect();
            let page = Rect::new(0., 0., 5000., 3000.);
            let areas = areas(&rects, page);
            assert!(areas.len() <= MOST);
            let mut pixels = vec![0u8; 5000 * 3000];
            for [left, top, right, bottom] in areas {
                for row in top..bottom {
                    let row = &mut pixels[usize::from(row) * 5000..];
                    row[left.into()..right.into()].iter_mut().for_each(|it| *it += 1);
                }
            }
            assert!(pixels.iter().all(|&it| it < 2));
            for rect in rects {
                for y in [rect.y0, rect.y1 - 1.] {
                    let row = &pixels[y as usize * 5000..];
                    assert!(row[rect.x0 as usize..rect.x1 as usize].iter().all(|&it| it == 1));
                }
            }
        }
    }
}
