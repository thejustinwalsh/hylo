//! Splits a painted document where an element filters what is behind it.
//!
//! The game's frame is behind the document, and only the host has it. So the
//! host draws the layers in order, and filters its own picture between them.

use crate::cover::{Area, Cover, areas};
use anyrender::{
    Filter, Scene,
    filters::FilterEffect,
    recording::RenderCommand::{self, PopLayer, PushClipLayer, PushLayer, PushMaskLayer},
};
use peniko::kurbo::{Affine, BezPath, PathEl, Rect, Shape};

/// The widest blur of a browser, in device pixels.
const WIDEST: f32 = 532.;

/// What the host does to its picture before it draws a layer. The C ABI copies
/// this as 40 floats.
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
    /// The element's border box in its own coordinates, and the radius of each
    /// corner from the top left clockwise.
    pub shape: [f32; 4],
    pub radii: [f32; 4],
    /// From device pixels to those coordinates.
    pub inverse: [f32; 6],
}

/// The corner radii of a border box path. An elliptical corner gives its smaller radius.
fn corner_radii(path: &BezPath) -> [f32; 4] {
    let bounds = path.bounding_box();
    let mut near = [(f64::MAX, f64::MAX); 4];
    for element in path.elements() {
        let point = match *element {
            PathEl::MoveTo(p) | PathEl::LineTo(p) | PathEl::QuadTo(_, p) => p,
            PathEl::CurveTo(_, _, p) => p,
            PathEl::ClosePath => continue,
        };
        let sides = [
            (bounds.x0, bounds.y0),
            (bounds.x1, bounds.y0),
            (bounds.x1, bounds.y1),
            (bounds.x0, bounds.y1),
        ];
        for ((x, y), near) in sides.into_iter().zip(&mut near) {
            if (point.y - y).abs() < 0.01 {
                near.0 = near.0.min((point.x - x).abs());
            }
            if (point.x - x).abs() < 0.01 {
                near.1 = near.1.min((point.y - y).abs());
            }
        }
    }
    near.map(|(x, y)| x.min(y) as f32)
}

pub const IDENTITY: [f32; 20] = [
    1., 0., 0., 0., 0., //
    0., 1., 0., 0., 0., //
    0., 0., 1., 0., 0., //
    0., 0., 0., 1., 0.,
];

/// `next` after `first`.
pub fn multiply(next: &[f32; 20], first: &[f32; 20]) -> [f32; 20] {
    std::array::from_fn(|i| {
        let (row, column) = (i / 5 * 5, i % 5);
        let sum: f32 = (0..4).map(|k| next[row + k] * first[k * 5 + column]).sum();
        if column == 4 { sum + next[row + 4] } else { sum }
    })
}

impl Backdrop {
    /// What the host gets for a layer without a backdrop.
    pub const NONE: Self = Self {
        area: [0.; 4],
        blur: -1.,
        opacity: 0.,
        color: [0.; 20],
        shape: [0.; 4],
        radii: [0.; 4],
        inverse: [0.; 6],
    };

    fn new(filter: &Filter, area: Rect, opacity: f32, scale: f32, path: &BezPath, at: Affine) -> Self {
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
        let edges = |rect: Rect| [rect.x0, rect.y0, rect.x1, rect.y1].map(|edge| edge as f32);
        Self {
            area: edges(area),
            blur: (variance.sqrt() * scale).min(WIDEST),
            opacity,
            color,
            shape: edges(path.bounding_box()),
            radii: corner_radii(path),
            inverse: at.inverse().as_coeffs().map(|value| value as f32),
        }
    }
}

#[derive(PartialEq)]
pub struct Layer {
    pub scene: Scene,
    pub backdrop: Option<Backdrop>,
    /// Where the scene can draw. Without any, the layer is only its backdrop.
    pub areas: Vec<Area>,
}

/// `scale` is device pixels per CSS pixel. `page` is the size of the document.
///
/// Elements that filter different parts of the page share a layer, if nothing in
/// it is behind them. Each but the last then has a layer without a scene before it.
pub fn split(scene: Scene, page: Rect, scale: f32) -> Vec<Layer> {
    let mut layers = Vec::new();
    let empty = || Scene::with_tolerance(scene.tolerance);
    let mut current = Layer { scene: empty(), backdrop: None, areas: Vec::new() };
    let mut open: Vec<RenderCommand> = Vec::new();
    let mut cover = Cover::new(page);
    // Where the current layer draws, and what its elements filter.
    let mut drawn: Vec<Rect> = Vec::new();
    let mut filtered: Vec<Rect> = Vec::new();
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
                        let backdrop = Backdrop::new(
                            &filter,
                            area,
                            layer.alpha,
                            scale,
                            &layer.clip,
                            layer.transform,
                        );
                        // The host rounds the area.
                        let around = area.inflate(1., 1.);
                        let is_free = |it: &Rect| !it.overlaps(around);
                        if drawn.iter().all(is_free) && filtered.iter().all(is_free) {
                            if let Some(backdrop) = current.backdrop.replace(backdrop) {
                                let areas = Vec::new();
                                layers.push(Layer { scene: empty(), backdrop: Some(backdrop), areas });
                            }
                        } else {
                            current.scene.commands.extend(open.iter().map(|_| PopLayer));
                            current.areas = areas(&drawn, page);
                            drawn.clear();
                            filtered.clear();
                            let mut next = empty();
                            next.commands.extend(open.iter().cloned());
                            layers.push(std::mem::replace(
                                &mut current,
                                Layer { scene: next, backdrop: Some(backdrop), areas: Vec::new() },
                            ));
                        }
                        filtered.push(area);
                    }
                }
                open.push(command.clone());
            }
            PushClipLayer(_) | PushMaskLayer(_) => open.push(command.clone()),
            PopLayer => drop(open.pop()),
            _ => {}
        }
        drawn.extend(cover.next(&command));
        current.scene.commands.push(command);
    }
    current.areas = areas(&drawn, page);
    layers.push(current);
    layers
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, PaintScene};
    use peniko::{BlendMode, Fill, color::palette::css::BLACK, kurbo::RoundedRect};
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
        let behind = Rect::new(30., 30., 40., 40.);
        scene.fill(Fill::NonZero, Affine::IDENTITY, BLACK, None, &behind, AntiAliasing::Enabled);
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
    fn elements_apart_from_each_other_share_a_layer() {
        let mut scene = Scene::new();
        dot(&mut scene);
        for area in [Rect::new(10., 10., 30., 30.), Rect::new(50., 10., 70., 30.)] {
            group(&mut scene, area, 1., Some(3.));
            dot(&mut scene);
            scene.pop_layer();
        }
        let layers = split(scene.clone(), PAGE, 1.);
        assert_eq!(layers.len(), 2);
        assert!(layers[0].scene.commands.is_empty() && layers[0].areas.is_empty());
        assert_eq!(layers.iter().map(|it| it.backdrop.unwrap().area[0]).collect::<Vec<_>>(), [10., 50.]);
        assert_eq!(layers[1].scene.commands.len(), scene.commands.len());
        assert_eq!(layers[1].areas.len(), 1);
        // The third one filters what the second one shows.
        group(&mut scene, Rect::new(60., 10., 90., 30.), 1., Some(3.));
        scene.pop_layer();
        let layers = split(scene, PAGE, 1.);
        assert_eq!(layers.len(), 3);
        assert!(!layers[1].areas.is_empty() && layers[2].areas.is_empty());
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
    fn a_rounded_box_keeps_its_corners() {
        let square = Rect::new(5., 5., 45., 25.);
        assert_eq!(corner_radii(&square.to_path(0.1)), [0.; 4]);
        let rounded = RoundedRect::from_rect(square, (4., 6., 8., 10.));
        let radii = corner_radii(&rounded.to_path(0.1));
        for (radius, expected) in radii.into_iter().zip([4., 6., 8., 10.]) {
            assert!((radius - expected).abs() < 0.01, "{radii:?}");
        }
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
