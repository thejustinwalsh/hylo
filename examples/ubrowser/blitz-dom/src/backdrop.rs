//! Splits a painted document where an element filters what is behind it.
//!
//! The game's frame is behind the document, and only the host has it. So the
//! host draws the layers in order, and filters its own picture between them.

use anyrender::{
    Filter, Scene,
    filters::FilterEffect,
    recording::RenderCommand::{self, PopLayer, PushClipLayer, PushLayer, PushMaskLayer},
};
use peniko::kurbo::{Rect, Shape};

/// What the host does to its picture before it draws a layer. The C ABI copies
/// this as 26 floats.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Backdrop {
    /// Left, top, right and bottom in device pixels.
    pub area: [f32; 4],
    /// The standard deviation of the blur in device pixels.
    pub blur: f32,
    pub opacity: f32,
    /// Four rows of five, for straight-alpha RGBA and a constant.
    pub color: [f32; 20],
}

const IDENTITY: [f32; 20] = [
    1., 0., 0., 0., 0., //
    0., 1., 0., 0., 0., //
    0., 0., 1., 0., 0., //
    0., 0., 0., 1., 0.,
];

/// `next` after `first`.
fn multiply(next: &[f32; 20], first: &[f32; 20]) -> [f32; 20] {
    std::array::from_fn(|i| {
        let (row, column) = (i / 5 * 5, i % 5);
        let sum: f32 = (0..4).map(|k| next[row + k] * first[k * 5 + column]).sum();
        if column == 4 { sum + next[row + 4] } else { sum }
    })
}

impl Backdrop {
    fn new(filter: &Filter, area: Rect, opacity: f32, scale: f32) -> Self {
        let (mut variance, mut color) = (0., IDENTITY);
        for node in filter.nodes() {
            match &node.effect {
                FilterEffect::GaussianBlur(blur) => variance += blur.std_deviation_x.powi(2),
                FilterEffect::ColorMatrix(matrix) => color = multiply(&matrix.0, &color),
                // CSS has no other filter function that reads the backdrop's
                // colors, except drop-shadow, which an opaque backdrop hides.
                _ => {}
            }
        }
        let area = [area.x0, area.y0, area.x1, area.y1].map(|edge| edge as f32);
        Self { area, blur: variance.sqrt() * scale, opacity, color }
    }
}

#[derive(PartialEq)]
pub struct Layer {
    pub scene: Scene,
    pub backdrop: Option<Backdrop>,
}

/// `scale` is device pixels per CSS pixel. `page` is the size of the document.
pub fn split(scene: Scene, page: Rect, scale: f32) -> Vec<Layer> {
    let mut layers = Vec::new();
    let mut current = Layer { scene: Scene::with_tolerance(scene.tolerance), backdrop: None };
    let mut open: Vec<RenderCommand> = Vec::new();
    for mut command in scene.commands {
        match &mut command {
            PushLayer(layer) => {
                let filter = layer.backdrop_filter.take();
                // Inside a group, an element filters only what the group has painted.
                // The renderer does not do that, and leaves the group as it is.
                if let Some(filter) = filter
                    && open.iter().all(|layer| matches!(layer, PushClipLayer(_)))
                {
                    let mut area = page.intersect(
                        layer.transform.transform_rect_bbox(layer.clip.bounding_box()),
                    );
                    for clip in &open {
                        if let PushClipLayer(clip) = clip {
                            let clip = clip.transform.transform_rect_bbox(clip.clip.bounding_box());
                            area = area.intersect(clip);
                        }
                    }
                    if area.width() >= 1. && area.height() >= 1. && layer.alpha > 0. {
                        let backdrop = Backdrop::new(&filter, area, layer.alpha, scale);
                        current.scene.commands.extend(open.iter().map(|_| PopLayer));
                        let mut next = Scene::with_tolerance(current.scene.tolerance);
                        next.commands.extend(open.iter().cloned());
                        layers.push(std::mem::replace(
                            &mut current,
                            Layer { scene: next, backdrop: Some(backdrop) },
                        ));
                    }
                }
                open.push(command.clone());
            }
            PushClipLayer(_) | PushMaskLayer(_) => open.push(command.clone()),
            PopLayer => drop(open.pop()),
            _ => {}
        }
        current.scene.commands.push(command);
    }
    layers.push(current);
    layers
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, PaintScene};
    use peniko::{BlendMode, Fill, color::palette::css::BLACK, kurbo::Affine};
    use std::sync::Arc;

    const PAGE: Rect = Rect::new(0., 0., 100., 100.);

    fn dot(scene: &mut Scene) {
        let area = Rect::new(0., 0., 1., 1.);
        scene.fill(Fill::NonZero, Affine::IDENTITY, BLACK, None, &area, AntiAliasing::Enabled);
    }

    fn group(scene: &mut Scene, area: Rect, alpha: f32, blur: Option<f32>) {
        let filter = blur.map(|blur| {
            Arc::new(Filter::linear_list(
                [FilterEffect::blur(blur), FilterEffect::saturate(0.)].into_iter(),
                area,
            ))
        });
        let blend = BlendMode::default();
        scene.push_layer(Fill::NonZero, blend, alpha, Affine::IDENTITY, &area, None, filter);
    }

    fn balanced(scene: &Scene) -> bool {
        let mut depth = 0;
        for command in &scene.commands {
            match command {
                PushLayer(_) | PushClipLayer(_) | PushMaskLayer(_) => depth += 1,
                PopLayer => depth -= 1,
                _ => {}
            }
            if depth < 0 {
                return false;
            }
        }
        depth == 0
    }

    #[test]
    fn a_page_without_a_backdrop_filter_is_one_layer() {
        let mut scene = Scene::new();
        group(&mut scene, PAGE, 0.5, None);
        dot(&mut scene);
        scene.pop_layer();
        let layers = split(scene.clone(), PAGE, 1.);
        assert_eq!(layers.len(), 1);
        assert!(layers[0].scene == scene && layers[0].backdrop.is_none());
    }

    #[test]
    fn a_backdrop_filter_starts_a_layer_inside_the_same_clips() {
        let mut scene = Scene::new();
        dot(&mut scene);
        scene.push_clip_layer(Fill::NonZero, Affine::IDENTITY, &Rect::new(0., 0., 60., 200.));
        dot(&mut scene);
        group(&mut scene, Rect::new(10., 20., 200., 200.), 0.5, Some(3.));
        dot(&mut scene);
        scene.pop_layer();
        dot(&mut scene);
        scene.pop_layer();
        let layers = split(scene, PAGE, 2.);
        assert_eq!(layers.len(), 2);
        assert!(layers.iter().all(|layer| balanced(&layer.scene)));
        assert!(matches!(layers[1].scene.commands[0], PushClipLayer(_)));
        let backdrop = layers[1].backdrop.unwrap();
        assert_eq!(backdrop.area, [10., 20., 60., 100.]);
        assert_eq!((backdrop.blur, backdrop.opacity), (6., 0.5));
        // Without saturation each channel gets the same weights.
        assert_eq!(backdrop.color[0..3], backdrop.color[5..8]);
    }

    #[test]
    fn a_filter_inside_a_group_does_not_see_the_game() {
        let mut scene = Scene::new();
        group(&mut scene, PAGE, 0.5, None);
        group(&mut scene, PAGE, 1., Some(3.));
        scene.pop_layer();
        scene.pop_layer();
        assert_eq!(split(scene, PAGE, 1.).len(), 1);
    }

    #[test]
    fn color_filters_apply_in_order() {
        let half = [0.5, 0., 0., 0., 0.25, 0., 1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0.];
        let swap = [0., 1., 0., 0., 0., 1., 0., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0.];
        // Red becomes green after the scale and offset.
        let both = multiply(&swap, &half);
        assert_eq!((both[5], both[9]), (0.5, 0.25));
    }
}
