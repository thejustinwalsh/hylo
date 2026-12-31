//! Keep Blitz's shaped glyph IDs, placement and fallback faces. Only the
//! final rasterization of supported outline runs changes.
use super::{Item, path::curves};
use anyrender::{Paint, recording::GlyphRunCommand};
use peniko::{
    Fill, Style,
    kurbo::{Affine, BezPath, Diagonal2, Join, Vec2, expand_path},
};
use skrifa::{
    FontRef, GlyphId, MetadataProvider, Tag,
    instance::{LocationRef, NormalizedCoord, Size},
    outline::{
        DrawSettings, Engine, HintingInstance, HintingOptions, OutlinePen, SmoothMode, Target,
    },
    raw::TableProvider,
};
use std::{collections::HashMap, sync::Arc};

type Outline = Arc<[[f32; 6]]>;

#[derive(Hash, PartialEq, Eq)]
struct Face {
    font: u64,
    index: u32,
    size: u32,
    axes: [i16; 8],
    hinted: bool,
    expansion: [u64; 3],
}

struct Cache {
    hint: Option<HintingInstance>,
    scale: f64,
    glyphs: HashMap<u32, Outline>,
}

#[derive(Default)]
pub(super) struct Text {
    faces: HashMap<Face, Cache>,
    count: usize,
    segments: usize,
}

impl Text {
    pub(super) fn extract(&mut self, run: &GlyphRunCommand, out: &mut Vec<Item>) -> Option<()> {
        let Paint::Solid(brush) = run.brush else {
            return None;
        };
        let Style::Fill(fill) = run.style else {
            return None;
        };
        let [sx, b, c, sy, tx, ty] = run.transform.as_coeffs();
        // Hint and snap only an upright grid. For other placements use
        // unhinted curves and carry the full transform through to the GPU.
        let upright = sx == sy && b == 0. && c == 0. && sx > 0.;
        let (min_scale, scale) = if upright {
            (sx, sx)
        } else {
            // Singular values bound magnification even with shear.
            let u = (sx + sy).hypot(b - c);
            let v = (sx - sy).hypot(b + c);
            ((u - v).abs() * 0.5, (u + v) * 0.5)
        };
        // A device scale and its CSS reciprocal are rounded separately.
        // Leave four ULPs below 16 so a rotating label at the boundary
        // does not alternate between renderers as its matrix rounds.
        const MIN_PPEM: f64 = 16. - 32. * f32::EPSILON as f64;
        let ppem = run.font_size * scale as f32;
        let hinted = upright && run.pixel_snap.hints();
        if run.glyphs.len() > 4096usize.saturating_sub(out.len())
            || !run.anti_aliasing.is_enabled()
            || run.brush_alpha != 1.
            || !brush.components.iter().all(|v| (0.0..=1.0).contains(v))
            || !(0.125..=8.).contains(&min_scale)
            || !(0.125..=8.).contains(&scale)
            // Use the shorter transformed axis, in device pixels per em.
            // The all-size build is for measuring this crossover.
            || f64::from(run.font_size) * min_scale < 0.5
            || (option_env!("HYLO_OUTLINE_ALL_SIZES") != Some("1")
                && f64::from(run.font_size) * min_scale < MIN_PPEM)
            || !(0.5..=1024.).contains(&ppem)
            || !(0.0..=2.).contains(&run.embolden.x)
            || !(0.0..=2.).contains(&run.embolden.y)
        {
            return None;
        }
        // A synthetic italic shear operates around each glyph's baseline.
        let local = run.glyph_transform.unwrap_or(Affine::IDENTITY);
        let [a, shear_y, skew, d, e, f] = local.as_coeffs();
        if [a, shear_y, d, e, f] != [1., 0., 1., 0., 0.] || !(-1.0..=1.0).contains(&skew) {
            return None;
        }
        let mut axes = [0; 8];
        axes.get_mut(..run.normalized_coords.len())?
            .copy_from_slice(&run.normalized_coords);
        let key = Face {
            font: run.font_data.data.id(),
            index: run.font_data.index,
            size: ppem.to_bits(),
            axes,
            hinted,
            expansion: if run.embolden == Vec2::ZERO {
                [0; 3]
            } else {
                [
                    run.embolden.x.to_bits(),
                    run.embolden.y.to_bits(),
                    scale.to_bits(),
                ]
            },
        };
        // Never keep a font alive. Reopen its borrowed table views only on
        // cache misses. Existing items retain their own Arc across eviction.
        if self.count >= 2048
            || self.segments >= 65536
            || (self.faces.len() >= 48 && !self.faces.contains_key(&key))
        {
            self.faces.clear();
            self.count = 0;
            self.segments = 0;
        }
        let mut outlines = None;
        let coords = axes.map(NormalizedCoord::from_bits);
        let location = LocationRef::new(&coords[..run.normalized_coords.len()]);
        let font = || FontRef::from_index(run.font_data.data.as_ref(), run.font_data.index).ok();
        let face = match self.faces.entry(key) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let font = font()?;
                // A fallback outline for a color glyph would lose its paint.
                if [b"COLR", b"CBDT", b"EBDT", b"sbix", b"SVG "]
                    .iter()
                    .any(|tag| font.data_for_tag(Tag::new(tag)).is_some())
                {
                    return None;
                }
                let collection = font.outline_glyphs();
                let (hint, scale) = if hinted {
                    // Match GliFo and cover::GlyphOutlines on Android.
                    let options = HintingOptions {
                        engine: Engine::AutoFallback,
                        target: Target::Smooth {
                            mode: SmoothMode::Lcd,
                            symmetric_rendering: false,
                            preserve_linear_metrics: true,
                        },
                    };
                    let hint =
                        HintingInstance::new(&collection, Size::new(ppem), location, options)
                            .ok()?;
                    (Some(hint), 1.)
                } else {
                    let units = font.head().ok()?.units_per_em();
                    if units == 0 {
                        return None;
                    }
                    (None, f64::from(ppem / f32::from(units)))
                };
                outlines = Some(collection);
                entry.insert(Cache {
                    hint,
                    scale,
                    glyphs: HashMap::new(),
                })
            }
        };
        let placement = if upright {
            Affine::IDENTITY
        } else {
            Affine::new([sx / scale, b / scale, c / scale, sy / scale, 0., 0.])
        };
        let glyph_transform =
            placement * local * Affine::scale_non_uniform(face.scale, -face.scale);
        for glyph in &run.glyphs {
            let gx = f64::from(glyph.x);
            let gy = f64::from(glyph.y);
            let x = gx * sx + gy * c + tx;
            let y = gx * b + gy * sy + ty;
            if !(x.abs() <= 32768. && y.abs() <= 32768.) {
                return None;
            }
            let outline = match face.glyphs.entry(glyph.id) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    if self.count >= 2048 || self.segments >= 65536 {
                        return None;
                    }
                    if outlines.is_none() {
                        outlines = Some(font()?.outline_glyphs());
                    }
                    let outline = outlines.as_ref()?.get(GlyphId::new(glyph.id))?;
                    let settings = match &face.hint {
                        Some(hint) => DrawSettings::hinted(hint, false),
                        None => DrawSettings::unhinted(Size::unscaled(), location),
                    };
                    let mut pen = Pen::default();
                    outline.draw(settings, &mut pen).ok()?;
                    let mut path = pen.0;
                    if run.embolden != Vec2::ZERO && !path.is_empty() {
                        let factor = scale / face.scale;
                        let amount = run.embolden * factor;
                        path = expand_path(
                            &path,
                            Diagonal2::new(amount.x, amount.y),
                            Join::Miter,
                            4.,
                            0.1 * factor,
                        );
                    }
                    let data = curves(&path, 0.05 / face.scale)?;
                    self.count += 1;
                    self.segments += data.len();
                    entry.insert(data)
                }
            };
            if outline.is_empty() {
                continue;
            }
            let (x, y) = if upright {
                snap(x, y, ppem, run.pixel_snap.snaps_baseline())
            } else {
                (x, y)
            };
            let lift = if upright && cfg!(any(target_os = "macos", target_os = "ios")) {
                run.embolden.y * sy
            } else {
                0.
            };
            out.push(Item {
                curves: outline.clone(),
                transform: Affine::translate((x, y - lift)) * glyph_transform,
                color: brush.components,
                even_odd: fill == Fill::EvenOdd,
            });
        }
        Some(())
    }
}

// anyrender snaps in device space. Animated baselines may remain fractional.
fn snap(x: f64, y: f64, ppem: f32, baseline: bool) -> (f64, f64) {
    if cfg!(any(target_os = "macos", target_os = "ios")) {
        let n = (100. / (3. * f64::from(ppem))).ceil().min(5.);
        (
            (x * n).floor() / n,
            if baseline { (y - 1. / 1024.).ceil() } else { y },
        )
    } else {
        (
            (x * 4. + 0.5).floor() / 4.,
            if baseline { (y + 0.5).floor() } else { y },
        )
    }
}

#[derive(Default)]
struct Pen(BezPath);

impl OutlinePen for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to((x, y));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to((x, y));
    }
    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        self.0.quad_to((cx, cy), (x, y));
    }
    fn curve_to(&mut self, cx: f32, cy: f32, dx: f32, dy: f32, x: f32, y: f32) {
        self.0.curve_to((cx, cy), (dx, dy), (x, y));
    }
    fn close(&mut self) {
        self.0.close_path();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, Glyph, GlyphPixelSnap};
    use peniko::{Color, kurbo::Point};

    fn run() -> GlyphRunCommand {
        GlyphRunCommand {
            font_data: crate::damage::tests::font(),
            font_size: 16.,
            pixel_snap: GlyphPixelSnap::None,
            normalized_coords: Vec::new(),
            embolden: Vec2::ZERO,
            style: Style::Fill(Fill::NonZero),
            brush: Paint::Solid(Color::new([0.25, 0.5, 1., 0.25])),
            brush_alpha: 1.,
            transform: Affine::translate((3., 1.)) * Affine::scale(2.),
            glyph_transform: None,
            glyphs: vec![
                Glyph {
                    id: 1,
                    x: 2.,
                    y: 4.125,
                },
                Glyph {
                    id: 1,
                    x: 16.,
                    y: 4.125,
                },
            ],
            anti_aliasing: AntiAliasing::Enabled,
        }
    }

    #[test]
    fn uses_positioned_glyphs_and_preserves_the_fractional_baseline() {
        let mut cache = Text::default();
        let mut out = Vec::new();
        let mut run = run();
        cache.extract(&run, &mut out).unwrap();
        assert_eq!(out.len(), 2);
        assert!(Arc::ptr_eq(&out[0].curves, &out[1].curves));
        assert_eq!(out[0].curves.len(), 4);
        assert_eq!(
            out[0].transform * Point::new(512., 512.),
            Point::new(23., -6.75)
        );
        assert_eq!(out[1].transform * Point::ORIGIN, Point::new(35., 9.25));
        assert_eq!(out[0].color, [0.25, 0.5, 1., 0.25]);
        run.pixel_snap = GlyphPixelSnap::Baseline;
        run.glyphs[0].y = 6.375;
        cache.extract(&run, &mut out).unwrap();
        assert!(Arc::ptr_eq(&out[0].curves, &out[2].curves));
        assert_eq!(out[2].transform * Point::ORIGIN, Point::new(7., 14.));
        run.font_size = 32.;
        cache.extract(&run, &mut out).unwrap();
        assert!(!Arc::ptr_eq(&out[2].curves, &out[4].curves));
        assert_eq!(
            out[4].transform * Point::new(512., 512.),
            Point::new(39., -18.)
        );
    }

    #[test]
    fn keeps_hinted_and_unhinted_outlines_separate() {
        let mut cache = Text::default();
        let mut out = Vec::new();
        let mut run = run();
        cache.extract(&run, &mut out).unwrap();
        run.pixel_snap = GlyphPixelSnap::Hinted;
        cache.extract(&run, &mut out).unwrap();
        assert_eq!(out.len(), 4);
        assert!(!Arc::ptr_eq(&out[0].curves, &out[2].curves));
        assert!(Arc::ptr_eq(&out[2].curves, &out[3].curves));
        assert_eq!(out[2].transform.as_coeffs()[3], -1.);
    }

    #[test]
    fn rotates_and_stretches_both_the_outline_and_its_fractional_origin() {
        let mut cache = Text::default();
        for angle in [0.25, -1.4, 3.0] {
            let mut run = run();
            run.pixel_snap = GlyphPixelSnap::Hinted;
            run.transform = Affine::translate((20.3, 25.6))
                * Affine::rotate(angle)
                * Affine::scale_non_uniform(1.5, 1.25);
            let mut out = Vec::new();
            cache.extract(&run, &mut out).unwrap();
            assert_eq!(out.len(), 2);
            let placed = out[0].transform * Point::new(512., 512.);
            assert!(placed.distance(run.transform * Point::new(10., -3.875)) < 1e-5);
            let second = out[1].transform * Point::ORIGIN;
            assert!(second.distance(run.transform * Point::new(16., 4.125)) < 1e-5);
        }
    }

    #[test]
    fn uses_the_smaller_transformed_axis_for_small_type() {
        let mut cache = Text::default();
        let mut run = run();
        let all = option_env!("HYLO_OUTLINE_ALL_SIZES") == Some("1");
        for (size, scale_x, scale_y, want) in [
            (8., 2., 2., true),
            (15., 1., 1., all),
            (16., 1., 1., true),
            (24., 2., 0.5, all),
            (32., 0.5, 1., true),
        ] {
            run.font_size = size;
            run.transform = Affine::rotate(0.32) * Affine::scale_non_uniform(scale_x, scale_y);
            assert_eq!(cache.extract(&run, &mut Vec::new()).is_some(), want);
        }
    }

    #[test]
    fn reciprocal_device_scale_is_stable_while_rotating_at_the_cutoff() {
        let mut cache = Text::default();
        let mut run = run();
        let dpr = 1604_f32 / 917.;
        for angle in 0..360 {
            let (s, c) = (angle as f32).to_radians().sin_cos();
            let x = f64::from(c / dpr) * f64::from(dpr);
            let y = f64::from(s / dpr) * f64::from(dpr);
            run.transform = Affine::new([x, y, -y, x, 0., 0.]);
            run.font_size = 16.;
            assert!(cache.extract(&run, &mut Vec::new()).is_some());
            run.font_size = 15.999;
            assert_eq!(
                cache.extract(&run, &mut Vec::new()).is_some(),
                option_env!("HYLO_OUTLINE_ALL_SIZES") == Some("1")
            );
        }
    }

    #[test]
    fn falls_back_for_unsupported_or_invalid_runs() {
        let mut cache = Text::default();
        let mut out = Vec::new();
        let mut run = run();
        run.transform = Affine::scale_non_uniform(0.001, 1.);
        assert!(cache.extract(&run, &mut out).is_none());
        run.transform = Affine::IDENTITY;
        run.normalized_coords = vec![0; 9];
        assert!(cache.extract(&run, &mut out).is_none());
        run.normalized_coords.clear();
        run.glyphs[0].id = 90000;
        assert!(cache.extract(&run, &mut out).is_none());
        assert!(out.is_empty());
    }
}
