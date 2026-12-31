//! The outline pass consumes the positions and outlines of the Blitz scene.
//! Keep the same page, clipping, stacking order, and damage tracking. Only
//! independent foreground ink can move into the final instanced draw.
mod gpu;
mod path;
mod text;

use anyrender::{
    Scene,
    recording::RenderCommand::{self, *},
};
use anyrender_vello_gpu::wgpu;
use peniko::kurbo::{Affine, BezPath, Rect};
use std::sync::Arc;

struct Item {
    curves: Arc<[[f32; 6]]>,
    transform: Affine,
    color: [f32; 4],
    even_odd: bool,
}

impl Item {
    fn ink(&self) -> Option<Rect> {
        // A zero extent has no band width in the shader, even if the
        // transform would turn the degenerate path into a diagonal.
        let [x, y, ..] = *self.curves.first()?;
        let mut varies = [false; 2];
        for pair in self.curves.as_flattened().chunks_exact(2) {
            varies[0] |= pair[0] != x;
            varies[1] |= pair[1] != y;
            if varies == [true, true] {
                break;
            }
        }
        if varies != [true, true] {
            return None;
        }
        let mut points = self.curves.iter().flatten().copied();
        let mut point = || {
            let p = self.transform
                * peniko::kurbo::Point::new(points.next()? as f64, points.next()? as f64);
            (p.x.abs() < 1e6 && p.y.abs() < 1e6).then_some(p)
        };
        let first = point()?;
        let mut bounds = Rect::from_points(first, first);
        for _ in 1..self.curves.len() * 3 {
            bounds = bounds.union_pt(point()?);
        }
        (self.transform.determinant().abs() > 1e-10 && self.color.iter().all(|v| v.is_finite()))
            .then_some(bounds.inflate(1., 1.))
    }
}

#[derive(Default)]
struct Plan {
    text: text::Text,
    items: Vec<Item>,
    labels: usize,
    transformed: usize,
    paths: usize,
}

pub(crate) struct Outline {
    plan: Plan,
    gpu: gpu::Batch,
}

// A rectangle may be in either winding order. Curved or
// self-intersecting clips stay in the original compositor.
fn rectangle(path: &BezPath, transform: Affine) -> Option<Rect> {
    use peniko::kurbo::PathEl::*;
    let [MoveTo(a), LineTo(b), LineTo(c), LineTo(d), rest @ ..] = path.elements() else {
        return None;
    };
    if !matches!(rest, [] | [ClosePath])
        && !matches!(rest,[LineTo(p)] | [LineTo(p),ClosePath] if p==a)
    {
        return None;
    }
    let [a, b, c, d] = [a, b, c, d].map(|p| transform * *p);
    ((a.x == b.x && b.y == c.y && c.x == d.x && d.y == a.y)
        || (a.y == b.y && b.x == c.x && c.y == d.y && d.x == a.x))
        .then(|| Rect::from_points(a, c))
}

// Blitz uses a nearly opaque isolated group around an SVG, even when
// every primitive simply paints over the preceding ones. In an 8-bit
// layer its opacity rounds to 1. Never lift ink out of a blending group.
const ISOLATED: f32 = 1. - f32::EPSILON;
fn simple_group(scene: &Scene, start: usize) -> bool {
    let mut depth = 0;
    for cmd in &scene.commands[start + 1..] {
        match cmd {
            PushLayer(layer)
                if layer.blend == Default::default()
                    && layer.filter.is_none()
                    && layer.backdrop_filter.is_none()
                    && (layer.alpha == 1. || layer.alpha == ISOLATED) =>
            {
                depth += 1
            }
            PushLayer(_) | PushMaskLayer(_) => return false,
            PushClipLayer(_) => depth += 1,
            PopLayer if depth == 0 => return true,
            PopLayer => depth -= 1,
            _ => {}
        }
    }
    false
}

#[derive(Clone, Copy)]
struct Clip {
    screen: Rect,
    local: Option<(Affine, Rect)>,
}

impl Clip {
    fn inside(mut self, path: &BezPath, transform: Affine) -> Option<Self> {
        if let Some(rect) = rectangle(path, transform) {
            self.screen = self.screen.intersect(rect);
        } else {
            // For a rotated SVG viewport, check the actual outline in
            // viewport coordinates. Its screen-aligned box is too large.
            if transform.determinant().abs() < 1e-8 {
                return None;
            }
            let inverse = transform.inverse();
            let rect = rectangle(path, Affine::IDENTITY)?;
            self.local = Some(match self.local {
                None => (inverse, rect),
                Some((prior, r)) if prior == inverse => (inverse, r.intersect(rect)),
                _ => return None,
            });
        }
        Some(self)
    }

    fn contains(&self, item: &Item, visible: Rect) -> bool {
        if visible.intersect(self.screen) != visible {
            return false;
        }
        let Some((inv, rect)) = self.local else {
            return true;
        };
        let [a, b, c, d, ..] = inv.as_coeffs();
        let safe = rect.inflate(-a.abs() - c.abs(), -b.abs() - d.abs());
        let to_local = inv * item.transform;
        !safe.is_zero_area()
            && item.curves.as_flattened().chunks_exact(2).all(|p| {
                safe.contains(to_local * peniko::kurbo::Point::new(p[0] as f64, p[1] as f64))
            })
    }
}

fn scopes(scene: &Scene, page: Rect) -> Option<Vec<(Option<Clip>, Option<Rect>)>> {
    let mut stack = Vec::new();
    let mut clip = Some(Clip {
        screen: page,
        local: None,
    });
    let mut cover = crate::cover::Cover::new(page);
    let mut entries = Vec::with_capacity(scene.commands.len());
    for (i, cmd) in scene.commands.iter().enumerate() {
        let area = cover.next(cmd);
        entries.push((clip, area));
        match cmd {
            PushClipLayer(layer) => {
                stack.push(clip);
                clip = clip.and_then(|c| c.inside(&layer.clip, layer.transform));
            }
            PushLayer(layer) => {
                if layer.backdrop_filter.is_some() || layer.blend.is_destructive() {
                    return None;
                }
                stack.push(clip);
                clip = if (layer.alpha == 1. || (layer.alpha == ISOLATED && simple_group(scene, i)))
                    && layer.filter.is_none()
                    && layer.blend == Default::default()
                {
                    clip.and_then(|c| c.inside(&layer.clip, layer.transform))
                } else {
                    None
                };
            }
            PushMaskLayer(_) => return None,
            PopLayer => clip = stack.pop()?,
            _ => {}
        }
    }
    stack.is_empty().then_some(entries)
}

impl Plan {
    fn extract(&mut self, cmd: &RenderCommand) -> Option<()> {
        match cmd {
            GlyphRun(run) => self.text.extract(run, &mut self.items)?,
            Fill(f) => {
                // Rectangular backgrounds already have a cheap dedicated path.
                if rectangle(&f.shape, f.transform).is_some() {
                    return None;
                }
                self.items.push(path::fill(f)?)
            }
            Stroke(s) => self.items.push(path::stroke(s)?),
            _ => return None,
        }
        Some(())
    }

    fn prepare(&mut self, scene: &Scene, size: (u32, u32)) -> Option<Scene> {
        self.items.clear();
        self.labels = 0;
        self.transformed = 0;
        self.paths = 0;
        let page = Rect::new(0., 0., size.0 as f64, size.1 as f64);
        if scene.commands.len() > 4096 {
            return None;
        }
        let entries = scopes(scene, page)?;
        let mut blocked = Vec::<Rect>::new();
        let mut keep = vec![true; scene.commands.len()];
        let mut count = 0;
        for (i, (cmd, (clip, area))) in scene.commands.iter().zip(entries).enumerate().rev() {
            let Some(area) = area else { continue };
            let start = self.items.len();
            let Some(clip) = clip else {
                blocked.push(area);
                continue;
            };
            if blocked.len() > 256 || self.items.len() >= 4096 {
                break;
            }
            if self.extract(cmd).is_some() && self.items.len() > start {
                let items = &mut self.items[start..];
                let n = items.iter().map(|it| it.curves.len()).sum::<usize>();
                if count + n <= gpu::MAX_CURVES
                    && start + items.len() <= 4096
                    && items.iter().all(|item| {
                        item.ink().is_some_and(|r| {
                            let visible = r.intersect(page);
                            !visible.is_zero_area()
                                && clip.contains(item, visible)
                                && !blocked
                                    .iter()
                                    .any(|other| !other.intersect(visible).is_zero_area())
                        })
                    })
                {
                    count += n;
                    if let GlyphRun(run) = cmd {
                        let [a, b, c, d, ..] = run.transform.as_coeffs();
                        if a != d || b != 0. || c != 0. || a <= 0. {
                            self.transformed += items.len();
                        }
                        self.labels += items.len()
                    } else {
                        self.paths += 1
                    }
                    items.reverse();
                    keep[i] = false;
                    continue;
                }
            }
            self.items.truncate(start);
            blocked.push(area);
        }
        if self.items.is_empty() {
            return None;
        }
        self.items.reverse();
        Some(Scene {
            tolerance: scene.tolerance,
            commands: scene
                .commands
                .iter()
                .zip(keep)
                .filter(|(_, keep)| *keep)
                .map(|(cmd, _)| cmd.clone())
                .collect(),
        })
    }
}

impl Outline {
    pub(crate) fn new(device: &wgpu::Device) -> Option<Self> {
        let shader = option_env!("HYLO_OUTLINE_WGSL")?;
        if shader.is_empty() {
            return None;
        }
        Some(Self {
            plan: Plan::default(),
            gpu: gpu::Batch::new(device, shader)?,
        })
    }
    pub(crate) fn prepare(&mut self, scene: &Scene, size: (u32, u32)) -> Option<Scene> {
        self.plan.prepare(scene, size)
    }
    pub(crate) fn render(
        &mut self,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        size: (u32, u32),
    ) {
        self.gpu.draw(&self.plan, queue, encoder, view, size);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, Glyph, GlyphPixelSnap, PaintScene};
    use peniko::{
        Color, Fill, Style,
        kurbo::{Circle, Vec2},
    };

    fn mixed() -> Scene {
        let mut scene = Scene::new();
        scene.draw_glyphs(
            &crate::damage::tests::font(),
            36.,
            GlyphPixelSnap::None,
            &[],
            Vec2::ZERO,
            &Style::Fill(Fill::NonZero),
            Color::WHITE,
            1.,
            Affine::IDENTITY,
            None,
            [Glyph {
                id: 1,
                x: 20.,
                y: 60.,
            }]
            .into_iter(),
            AntiAliasing::Enabled,
        );
        for x in [100., 108.] {
            scene.fill(
                Fill::NonZero,
                Affine::IDENTITY,
                Color::new([1., 0., 0., 0.5]),
                None,
                &Circle::new((x, 60.), 15.),
                AntiAliasing::Enabled,
            );
        }
        scene
    }

    #[test]
    fn batches_across_text_and_paths_in_order_and_keeps_later_occluders() {
        let mut plan = Plan::default();
        let mut scene = mixed();
        let base = plan.prepare(&scene, (160, 100)).unwrap();
        assert!(base.commands.is_empty());
        assert_eq!((plan.labels, plan.paths), (1, 2));
        assert!(plan.items[1].ink().unwrap().x0 < plan.items[2].ink().unwrap().x0);
        scene.fill(
            Fill::NonZero,
            Affine::IDENTITY,
            Color::BLACK,
            None,
            &Rect::new(112., 50., 140., 100.),
            AntiAliasing::Enabled,
        );
        assert_eq!(plan.prepare(&scene, (160, 100)).unwrap().commands.len(), 3);
        assert_eq!((plan.labels, plan.paths), (1, 0));
        assert!(plan.prepare(&Scene::new(), (160, 100)).is_none());
        assert!(plan.items.is_empty());
    }

    #[test]
    fn keeps_partial_clips_and_opacity_in_the_base_pass() {
        let mut plan = Plan::default();
        for (alpha, width) in [(0.5, 160.), (1., 90.)] {
            let mut scene = Scene::new();
            scene.push_layer(
                Fill::NonZero,
                peniko::BlendMode::default(),
                alpha,
                Affine::IDENTITY,
                &Rect::new(0., 0., width, 100.),
                None,
                None,
            );
            scene.commands.extend(mixed().commands.into_iter().skip(1));
            scene.pop_layer();
            assert!(plan.prepare(&scene, (160, 100)).is_none());
            assert!(plan.items.is_empty());
        }
    }

    #[test]
    fn lifts_simple_svg_ink_and_keeps_effects_isolated() {
        let mut plan = Plan::default();
        for (alpha, expected) in [(1., 1), (0.7, 0)] {
            let mut scene = Scene::new();
            let viewport = Rect::new(0., 0., 80., 80.);
            let tr = Affine::translate((60., 20.)) * Affine::rotate(0.25);
            scene.push_clip_layer(Fill::NonZero, tr, &viewport);
            scene.push_layer(
                Fill::NonZero,
                peniko::BlendMode::default(),
                ISOLATED,
                Affine::IDENTITY,
                &Rect::new(0., 0., 200., 200.),
                None,
                None,
            );
            scene.fill(
                Fill::NonZero,
                tr,
                Color::WHITE,
                None,
                &Circle::new((20., 20.), 10.),
                AntiAliasing::Enabled,
            );
            scene.push_layer(
                Fill::NonZero,
                peniko::BlendMode::default(),
                alpha,
                tr,
                &viewport,
                None,
                None,
            );
            scene.fill(
                Fill::NonZero,
                tr,
                Color::WHITE,
                None,
                &Circle::new((77., 65.), 9.),
                AntiAliasing::Enabled,
            );
            for _ in 0..3 {
                scene.pop_layer();
            }
            plan.prepare(&scene, (200, 200));
            assert_eq!(plan.paths, expected);
        }
    }

    #[test]
    fn actual_shader_preserves_text_and_translucent_ink() {
        if option_env!("HYLO_OUTLINE_WGSL").is_none_or(str::is_empty) {
            return;
        }
        let mut renderer = crate::renderer::Renderer::new(160, 100);
        let scene = mixed();
        let mut actual = vec![0; 160 * 100 * 4];
        renderer.render(&scene, &mut actual).unwrap();
        let mut expected = actual.clone();
        renderer.render(&scene, &mut expected).unwrap();
        assert!(actual == expected);
        assert!((185..=195).contains(&actual[4 * (160 * 60 + 104) + 3]));
        assert!((35..65).any(|y| (20..60).any(|x| actual[4 * (160 * y + x) + 3] > 200)));
    }
}
