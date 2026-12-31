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
    paths: usize,
}

pub(crate) struct Outline {
    plan: Plan,
    gpu: gpu::Batch,
}

// A rectangle may be in either winding order. Curved, rotated or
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

fn scopes(scene: &Scene, page: Rect) -> Option<Vec<(Option<Rect>, Option<Rect>)>> {
    let mut stack = Vec::new();
    let mut clip = Some(Rect::new(-1e7, -1e7, 1e7, 1e7));
    let mut cover = crate::cover::Cover::new(page);
    let mut entries = Vec::with_capacity(scene.commands.len());
    for cmd in &scene.commands {
        let area = cover.next(cmd);
        entries.push((clip, area));
        match cmd {
            PushClipLayer(layer) => {
                stack.push(clip);
                clip = clip
                    .zip(rectangle(&layer.clip, layer.transform))
                    .map(|(a, b)| a.intersect(b));
            }
            PushLayer(layer) => {
                // A mask or backdrop may sample earlier commands anywhere.
                if layer.backdrop_filter.is_some() || layer.blend.is_destructive() {
                    return None;
                }
                stack.push(clip);
                clip = if layer.alpha == 1.
                    && layer.filter.is_none()
                    && layer.blend == Default::default()
                {
                    clip.zip(rectangle(&layer.clip, layer.transform))
                        .map(|(a, b)| a.intersect(b))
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
                                && visible.intersect(clip) == visible
                                && !blocked
                                    .iter()
                                    .any(|other| !other.intersect(visible).is_zero_area())
                        })
                    })
                {
                    count += n;
                    if matches!(cmd, GlyphRun(_)) {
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
