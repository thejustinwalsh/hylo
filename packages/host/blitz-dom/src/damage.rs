//! Finds a bounded top-left region to repaint when a layer changes.

use crate::{backdrop::Layer, cover::GlyphCache};
use anyrender::{
    Paint,
    filters::{EdgeMode, FilterEffect},
    recording::{LayerCommand, RenderCommand::*},
};
use peniko::{
    BlendMode,
    kurbo::{Affine, Rect, Shape, Size},
};

/// Repaint from the original top-left corner and copy only the damaged rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Damage {
    pub(crate) copy_width: u32,
    pub(crate) copy_height: u32,
    pub(crate) paint_width: u32,
    pub(crate) paint_height: u32,
}

const TILE: u32 = 16;
// Bucket scratch widths more coarsely than the copy. A changing number should
// not resize the painter and allocate new textures for each digit.
const WIDTH_STEP: u32 = 256;
const MAX_COMMANDS: usize = 2048;
const MAX_GLYPHS: usize = 512;
const MAX_DEPTH: usize = 64;
const MAX_BLURS: usize = 64;

#[derive(Clone, Copy)]
struct Blur {
    clip: Rect,
    support: Size,
}

struct Replay {
    clip: Rect,
    padding: Size,
}

#[derive(Clone, Copy, Default)]
struct Scope {
    blur: Option<(Blur, Blur)>,
    root_blur: Option<usize>,
    padding: Size,
    fixed: bool,
}

fn bounded_transform(transform: Affine) -> bool {
    let [x, yx, xy, y, tx, ty] = transform.as_coeffs();
    [x, yx, xy, y].iter().all(|n| n.abs() <= 8.)
        && (x * y - yx * xy).abs() >= 1. / 64.
        && tx.abs() <= 32768.
        && ty.abs() <= 32768.
}

fn bounded_rect(rect: Rect) -> bool {
    [rect.x0, rect.y0, rect.x1, rect.y1].iter().all(|n| n.abs() <= 32768.)
}

/// Vello clips both the input and output of the blur layer to the filter region and clip.
/// Changed filtered ink invalidates the group's output. Unchanged groups may
/// still sample outside that output, so keep a guard for each nested filter.
fn blur(layer: &LayerCommand) -> Option<Blur> {
    if layer.blend != BlendMode::default()
        || !layer.alpha.is_finite()
        || !bounded_transform(layer.transform)
    {
        return None;
    }
    let [node] = layer.filter.as_ref()?.nodes() else {
        return None;
    };
    let (sx, sy, dx, dy, edge_mode) = match &node.effect {
        FilterEffect::GaussianBlur(blur) => {
            (blur.std_deviation_x, blur.std_deviation_y, 0., 0., blur.edge_mode)
        }
        FilterEffect::DropShadow(shadow) if shadow.std_deviation_x == shadow.std_deviation_y => {
            (shadow.std_deviation_x, shadow.std_deviation_y, shadow.dx, shadow.dy, shadow.edge_mode)
        }
        _ => return None,
    };
    let [x, yx, xy, y, _, _] = layer.transform.as_coeffs();
    let [sx, sy, dx, dy] = [sx, sy, dx, dy].map(f64::from);
    let offset = Size::new((x * dx + xy * dy).abs(), (yx * dx + y * dy).abs());
    if edge_mode != EdgeMode::None
        || sx < 0.
        || sy < 0.
        || !((x * sx).hypot(xy * sy) <= 8.
            && (yx * sx).hypot(y * sy) <= 8.
            && offset.width <= 24.
            && offset.height <= 24.)
    {
        return None;
    }
    let clip = layer.transform.transform_rect_bbox(layer.clip.bounding_box());
    let region = layer.transform.transform_rect_bbox(node.region);
    if !bounded_rect(clip) || !bounded_rect(region) {
        return None;
    }
    // Vello's Gaussian has at most two 2x decimation levels at these deviations.
    // Its 13-tap kernel and 4-tap decimation and reconstruction fit inside 48 px.
    // Reserve an extra tile for the atlas and clip bounds to round outward.
    Some(Blur { clip: clip.union(region).inflate(2., 2.), support: Size::new(64., 64.) + offset })
}

fn edge(rect: Rect) -> Size {
    Size::new(rect.x1, rect.y1)
}

fn independent(paint: &Paint) -> bool {
    // These inputs cannot observe or change with the target size or external textures.
    matches!(paint, Paint::Solid(_) | Paint::Gradient(_) | Paint::Image(_))
}

/// A partial replay is safe only for the retained matching viewport and a committed layer.
/// The caller handles those identities. Group structure and ordinary drawing commands must
/// match apart from positioned static ink, bounded fills and the regions of bounded blurs.
pub(crate) fn between(
    old: &Layer,
    new: &Layer,
    (width, height): (u32, u32),
    glyphs: &mut GlyphCache,
) -> Option<Damage> {
    let (previous, current) = (&old.scene.commands, &new.scene.commands);
    if width == 0
        || height < TILE * 4
        || width > u16::MAX.into()
        || height > u16::MAX.into()
        || old.backdrop.is_some()
        || new.backdrop.is_some()
        || old.scene.tolerance != new.scene.tolerance
        || previous.len() != current.len()
        || current.len() > MAX_COMMANDS
    {
        return None;
    }

    let mut scopes = Vec::new();
    let mut blurs = 0;
    let mut replays: Vec<Replay> = Vec::new();
    let mut extent = Size::ZERO;
    let mut glyph_budget = MAX_GLYPHS;
    for (before, after) in previous.iter().zip(current) {
        let parent: Scope = scopes.last().copied().unwrap_or_default();
        match (before, after) {
            (PushLayer(a), PushLayer(b))
                if a.backdrop_filter.is_none() && b.backdrop_filter.is_none() =>
            {
                if scopes.len() >= MAX_DEPTH {
                    return None;
                }
                if a.filter.is_none() && b.filter.is_none() && a == b {
                    scopes.push(Scope {
                        fixed: parent.fixed || b.blend != BlendMode::default(),
                        ..parent
                    });
                    continue;
                }
                if blurs >= MAX_BLURS {
                    return None;
                }
                let (was, now) = (blur(a)?, blur(b)?);
                let fixed = parent.fixed || parent.blur.is_some();
                if a != b {
                    if fixed {
                        return None;
                    }
                    extent = extent.max(edge(was.clip)).max(edge(now.clip));
                }
                blurs += 1;
                let reach = parent.padding + now.support;
                let root_blur = parent.root_blur.unwrap_or_else(|| {
                    replays.push(Replay { clip: now.clip, padding: Size::ZERO });
                    replays.len() - 1
                });
                replays[root_blur].padding = replays[root_blur].padding.max(reach);
                scopes.push(Scope {
                    blur: Some((was, now)),
                    root_blur: Some(root_blur),
                    padding: reach,
                    fixed,
                });
            }
            (PushClipLayer(a), PushClipLayer(b)) if a == b && scopes.len() < MAX_DEPTH => {
                scopes.push(parent);
            }
            (PushMaskLayer(a), PushMaskLayer(b)) if a == b && scopes.len() < MAX_DEPTH => {
                scopes.push(Scope { fixed: true, ..parent });
            }
            (PopLayer, PopLayer) => {
                scopes.pop()?;
            }
            (GlyphRun(a), GlyphRun(b)) if independent(&b.brush) => {
                if a == b {
                    continue;
                }
                if parent.fixed {
                    return None;
                }
                glyph_budget = glyph_budget.checked_sub(a.glyphs.len() + b.glyphs.len())?;
                let (was, now) = (glyphs.extent(a)?, glyphs.extent(b)?);
                if let Some((was, now)) = parent.blur {
                    extent = extent.max(edge(was.clip)).max(edge(now.clip));
                } else {
                    extent = extent.max(was).max(now);
                }
            }
            (Fill(a), Fill(b)) if independent(&b.brush) => {
                if a == b {
                    continue;
                }
                if parent.fixed {
                    return None;
                }
                // A small fill can animate alongside the text. Force a complete
                // repaint only when it cannot be included safely in this region.
                let fill_edge = |fill: &anyrender::recording::FillCommand| {
                    if !matches!(fill.brush, Paint::Solid(_) | Paint::Gradient(_))
                        || !bounded_transform(fill.transform)
                    {
                        return None;
                    }
                    let bounds = fill.transform.transform_rect_bbox(fill.shape.bounding_box());
                    bounded_rect(bounds).then_some(edge(bounds.inflate(2., 2.)))
                };
                let (was, now) = (fill_edge(a)?, fill_edge(b)?);
                if let Some((was, now)) = parent.blur {
                    extent = extent.max(edge(was.clip)).max(edge(now.clip));
                } else {
                    extent = extent.max(was).max(now);
                }
            }
            (Stroke(a), Stroke(b)) if a == b && independent(&b.brush) => {}
            (BoxShadow(a), BoxShadow(b)) if a == b => {}
            _ => return None,
        }
    }

    if !scopes.is_empty() || extent.min_side() <= 0. || extent.height > f64::from(height / 2) {
        return None;
    }
    let copy_width =
        (extent.width.min(f64::from(width)).ceil() as u32).next_multiple_of(TILE).min(width);
    let copy_height = (extent.height.ceil() as u32).next_multiple_of(TILE);
    let tile = Size::new(f64::from(TILE), f64::from(TILE));
    let guard = Size::new(f64::from(copy_width), f64::from(copy_height)) + tile;
    let mut paint = guard;
    // Preserve sampling inputs on both axes, including nested filter chains.
    // Keeping the origin fixed preserves glyph snapping and the blur sample grid.
    for replay in replays {
        if replay.clip.x0 <= guard.width && replay.clip.y0 <= guard.height {
            let source = guard.min(edge(replay.clip) + tile);
            paint = paint.max(source + replay.padding);
        }
    }
    let paint_width = (paint.width.ceil() as u32).next_multiple_of(WIDTH_STEP).min(width);
    let paint_height = (paint.height.ceil() as u32).next_multiple_of(TILE);
    (paint_height <= height - height / 4).then_some(Damage {
        copy_width,
        copy_height,
        paint_width,
        paint_height,
    })
}

/// Replay only commands which could feed the scratch target. Do not cull
/// individual inputs to a filter, a mask or a non-trivial blend. Whole clips
/// and ordinary source-over groups can be skipped when their output is outside
/// the target. The damage check above already validated the layer stack.
pub(crate) fn clipped(scene: &anyrender::Scene, damage: Damage) -> anyrender::Scene {
    let mut result = anyrender::Scene::with_tolerance(scene.tolerance);
    let mut skip = 0usize;
    let mut keep = 0usize;
    let outside = |transform: Affine, rect: Rect| {
        let bounds = transform.transform_rect_bbox(rect);
        bounded_transform(transform)
            && bounded_rect(bounds)
            && (bounds.x0 > f64::from(damage.paint_width) + 8.
                || bounds.y0 > f64::from(damage.paint_height) + 8.)
    };
    for command in &scene.commands {
        let push = matches!(command, PushLayer(_) | PushClipLayer(_) | PushMaskLayer(_));
        if skip > 0 {
            if push {
                skip += 1;
            }
            if matches!(command, PopLayer) {
                skip -= 1;
            }
            continue;
        }
        if keep > 0 {
            if push {
                keep += 1;
            }
            if matches!(command, PopLayer) {
                keep -= 1;
            }
        } else {
            match command {
                PushMaskLayer(_) => keep = 1,
                PushLayer(g) if g.blend != BlendMode::default() => keep = 1,
                PushLayer(g) if outside(g.transform, g.clip.bounding_box()) => skip = 1,
                PushLayer(g) if g.filter.is_some() => keep = 1,
                PushClipLayer(g) if outside(g.transform, g.clip.bounding_box()) => skip = 1,
                Fill(fill) if outside(fill.transform, fill.shape.bounding_box()) => continue,
                BoxShadow(s) => {
                    let geometry = anyrender::BoxShadowGeometry::new(
                        &s.box_shape,
                        s.offset,
                        s.spread,
                        s.std_dev,
                        s.kind,
                    );
                    let bounds = if geometry.std_dev == 0. {
                        geometry.unblurred_path().bounding_box()
                    } else {
                        geometry.area.bounding_box()
                    };
                    if outside(s.transform, bounds) {
                        continue;
                    }
                }
                _ => {}
            }
        }
        if skip == 0 {
            result.commands.push(command.clone());
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, Filter, Glyph, GlyphPixelSnap, MaskMode, PaintScene, Scene};
    use peniko::{Blob, Color, Fill, FontData, Style, kurbo::Vec2};
    use std::sync::Arc;

    fn between(old: &Layer, new: &Layer, size: (u32, u32)) -> Option<Damage> {
        super::between(old, new, size, &mut GlyphCache::default())
    }

    const PAGE: (u32, u32) = (640, 512);

    /// A static TrueType face containing a single rectangular outline that descends below
    /// its baseline. Construct it here to keep the bounds test independent of system fonts.
    fn font() -> FontData {
        let words =
            |values: &[i16]| values.iter().flat_map(|word| word.to_be_bytes()).collect::<Vec<_>>();
        let tables = [
            (
                *b"glyf",
                words(&[
                    1, 0, -512, 512, 512, 3, 0, 0x0101, 0x0101, 0, 512, 0, -512, -512, 0, 1024, 0,
                ]),
            ),
            (
                *b"head",
                words(&[
                    1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 0, 1024, 0, 0, 0, 0, 0, 0, 0, 0, 0, -512,
                    512, 512, 0, 8, 2, 0, 0,
                ]),
            ),
            (*b"hhea", words(&[1, 0, 512, -512, 0, 512, 0, 0, 512, 1, 0, 0, 0, 0, 0, 0, 0, 2])),
            (*b"hmtx", words(&[512, 0, 512, 0])),
            (*b"loca", words(&[0, 0, 17])),
            (*b"maxp", words(&[1, 0, 2, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0])),
        ];
        let mut font = words(&[1, 0, tables.len() as i16, 0, 0, 0]);
        let mut body = Vec::new();
        for (tag, table) in &tables {
            font.extend(tag);
            font.extend(0_u32.to_be_bytes());
            let offset = (12 + 16 * tables.len() + body.len()) as u32;
            font.extend(offset.to_be_bytes());
            font.extend((table.len() as u32).to_be_bytes());
            body.extend(table);
            body.resize(body.len().next_multiple_of(4), 0);
        }
        font.extend(body);
        FontData::new(Blob::from(font), 0)
    }

    fn layer(draw: impl FnOnce(&mut Scene)) -> Layer {
        let mut scene = Scene::new();
        draw(&mut scene);
        Layer { scene, backdrop: None, areas: Vec::new() }
    }

    fn ink(scene: &mut Scene, font: &FontData, baseline: Option<f32>) {
        scene.draw_glyphs(
            font,
            16.,
            GlyphPixelSnap::None,
            &[],
            Vec2::ZERO,
            &Style::Fill(Fill::NonZero),
            Color::WHITE,
            1.,
            Affine::IDENTITY,
            None,
            baseline.into_iter().map(|y| Glyph { id: 1, x: 20., y }),
            AntiAliasing::Enabled,
        );
    }

    #[test]
    fn copies_the_previous_ink_when_it_is_moved_or_removed() {
        let font = font();
        let old = layer(|scene| ink(scene, &font, Some(66.)));
        let higher = layer(|scene| ink(scene, &font, Some(10.)));
        let empty = layer(|scene| ink(scene, &font, None));
        let expected =
            Some(Damage { copy_width: 32, paint_width: 256, copy_height: 80, paint_height: 96 });
        assert_eq!(between(&old, &higher, PAGE), expected);
        assert_eq!(between(&higher, &old, PAGE), expected);
        assert_eq!(between(&old, &empty, PAGE), expected);
        assert_eq!(between(&old, &old, PAGE), None);
        assert_eq!(between(&old, &higher, (640, 128)), None);
    }

    #[test]
    fn repaints_bounded_fills_and_retains_previous_pixels_outside_the_band() {
        let make = |y| {
            layer(|scene| {
                scene.fill(
                    Fill::NonZero,
                    Affine::IDENTITY,
                    Color::WHITE,
                    None,
                    &Rect::new(24., y, 80., y + 12.),
                    AntiAliasing::Enabled,
                );
            })
        };
        let moved =
            Some(Damage { copy_width: 96, paint_width: 256, copy_height: 96, paint_height: 112 });
        assert_eq!(between(&make(72.), &make(24.), PAGE), moved);
        assert_eq!(between(&make(24.), &make(72.), PAGE), moved);
        assert_eq!(between(&make(24.), &make(256.), PAGE), None);
    }

    #[test]
    fn horizontal_motion_keeps_both_ends_and_clamps_to_odd_viewports() {
        let font = font();
        let make = |x| {
            layer(|scene| {
                ink(scene, &font, Some(22.));
                let GlyphRun(run) = &mut scene.commands[0] else { panic!() };
                run.transform = Affine::translate((x, 0.)) * Affine::scale(2.);
            })
        };
        // X=195.5 + 2*(20+8) + 4px safety rounds up to a 256px copy.
        let (left, right) = (make(0.), make(195.5));
        for (before, after) in [(&left, &right), (&right, &left)] {
            let d = between(before, after, PAGE).unwrap();
            assert_eq!((d.copy_width, d.paint_width), (256, 512));
            let d = between(before, after, (249, 512)).unwrap();
            assert_eq!((d.copy_width, d.paint_width), (249, 249));
        }
    }

    #[test]
    fn horizontal_guard_accounts_for_overlapping_filters_only() {
        let make = |x: f64, filter_left| {
            layer(|scene| {
                scene.fill(
                    Fill::NonZero,
                    Affine::IDENTITY,
                    Color::WHITE,
                    None,
                    &Rect::new(x, 5., x + 16., 20.),
                    AntiAliasing::Enabled,
                );
                let area = Rect::new(filter_left, 0., 640., 260.);
                shadow(scene, area, FilterEffect::blur(2.));
                shadow(scene, area, FilterEffect::blur(3.));
                scene.pop_layer();
                scene.pop_layer();
            })
        };
        // 144px of ink plus a tile and two 64px guards needs a wider target.
        let overlapping = between(&make(126., 30.), &make(32., 30.), PAGE).unwrap();
        assert_eq!((overlapping.copy_width, overlapping.paint_width), (144, 512));
        let separate = between(&make(126., 300.), &make(32., 300.), PAGE).unwrap();
        assert_eq!((separate.copy_width, separate.paint_width), (144, 256));
        assert_eq!(separate.paint_height, separate.copy_height + TILE);
    }

    #[test]
    fn a_warm_outline_follows_new_positions_and_sizes() {
        let font = font();
        let mut cache = GlyphCache::default();
        for (baseline, size) in [(32., 16.), (96., 16.), (32., 48.), (32., 16.)] {
            let mut scene = Scene::new();
            ink(&mut scene, &font, Some(baseline));
            let GlyphRun(run) = &mut scene.commands[0] else { panic!() };
            run.font_size = size;
            let expected = GlyphCache::default().extent(run).unwrap();
            assert_eq!(cache.extent(run), Some(expected));
        }
    }

    #[test]
    fn independent_groups_below_or_right_of_the_patch_do_not_replay() {
        let font = font();
        let mut scene = Scene::new();
        ink(&mut scene, &font, Some(28.));
        let first = scene.clone();
        shadow(&mut scene, Rect::new(10., 300., 44., 340.), FilterEffect::blur(2.));
        ink(&mut scene, &font, Some(320.));
        scene.pop_layer();
        shadow(&mut scene, Rect::new(390., 8., 500., 70.), FilterEffect::blur(3.));
        scene.fill(
            Fill::NonZero,
            Affine::IDENTITY,
            Color::WHITE,
            None,
            &Rect::new(410., 12., 470., 50.),
            AntiAliasing::Enabled,
        );
        scene.pop_layer();
        assert_eq!(
            clipped(
                &scene,
                Damage { copy_width: 32, paint_width: 256, copy_height: 64, paint_height: 144 }
            ),
            first
        );
    }

    #[test]
    fn nested_static_filters_need_additive_sampling_padding() {
        let font = font();
        let make = |baseline| {
            layer(|scene| {
                ink(scene, &font, Some(baseline));
                let window = Rect::new(0., 0., 640., 512.);
                shadow(scene, window, FilterEffect::blur(2.));
                shadow(scene, window, FilterEffect::blur(2.));
                ink(scene, &font, Some(200.));
                scene.pop_layer();
                scene.pop_layer();
            })
        };
        let d = between(&make(66.), &make(10.), PAGE).unwrap();
        assert_eq!(
            d,
            Damage { copy_width: 32, paint_width: 256, copy_height: 80, paint_height: 224 }
        );
    }

    #[test]
    fn a_separate_filter_below_the_copy_does_not_pad_the_band() {
        let font = font();
        let make = |baseline| {
            layer(|scene| {
                ink(scene, &font, Some(baseline));
                let window = Rect::new(0., 220., 640., 512.);
                shadow(scene, window, FilterEffect::blur(2.));
                shadow(scene, window, FilterEffect::blur(2.));
                ink(scene, &font, Some(232.));
                scene.pop_layer();
                scene.pop_layer();
            })
        };
        let d = between(&make(66.), &make(10.), PAGE).unwrap();
        assert_eq!(
            d,
            Damage { copy_width: 32, paint_width: 256, copy_height: 80, paint_height: 96 }
        );
    }

    fn shadow(scene: &mut Scene, rect: Rect, effect: FilterEffect) {
        scene.push_layer(
            Fill::NonZero,
            BlendMode::default(),
            1.,
            Affine::IDENTITY,
            &rect.inflate(6., 6.),
            Some(Arc::new(Filter::linear_list([effect], rect))),
            None,
        );
    }

    #[test]
    fn keeps_sampling_padding_around_changed_blurs() {
        let font = font();
        let make = |baseline| {
            layer(|scene| {
                let y = f64::from(baseline);
                shadow(scene, Rect::new(18., y - 14., 48., y + 12.), FilterEffect::blur(2.));
                ink(scene, &font, Some(baseline));
                scene.pop_layer();
                ink(scene, &font, Some(baseline));

                // An independent blur does not add to another group's sampling radius.
                shadow(scene, Rect::new(22., 158., 48., 200.), FilterEffect::blur(2.));
                ink(scene, &font, Some(190.));
                scene.pop_layer();
            })
        };
        let (old, new) = (make(68.), make(48.));
        assert_eq!(
            between(&old, &new, PAGE),
            Some(Damage { copy_width: 64, paint_width: 256, copy_height: 96, paint_height: 160 }),
        );
    }

    #[test]
    fn falls_back_for_masks_and_large_or_unknown_filter_support() {
        let font = font();
        let rect = Rect::new(0., 0., 80., 80.);
        let masked = |baseline| {
            layer(|scene| {
                scene.push_mask_layer(Fill::NonZero, MaskMode::Alpha, Affine::IDENTITY, &rect);
                ink(scene, &font, Some(baseline));
                scene.pop_layer();
            })
        };
        assert_eq!(between(&masked(48.), &masked(50.), PAGE), None);
        let nested = |baseline| {
            layer(|scene| {
                shadow(scene, rect, FilterEffect::blur(2.));
                shadow(scene, rect, FilterEffect::blur(1.));
                ink(scene, &font, Some(baseline));
                scene.pop_layer();
                scene.pop_layer();
            })
        };
        assert_eq!(between(&nested(48.), &nested(50.), PAGE), None);
        for effect in [FilterEffect::blur(9.), FilterEffect::Flood(Color::BLACK)] {
            let filtered = |baseline| {
                layer(|scene| {
                    shadow(scene, rect, effect.clone());
                    ink(scene, &font, Some(baseline));
                    scene.pop_layer();
                })
            };
            assert_eq!(between(&filtered(48.), &filtered(50.), PAGE), None);
        }
    }
}
