//! Rewrites the filters that the renderer cannot draw.
//!
//! The renderer draws the first effect of a filter, and no color matrix. A color
//! matrix changes each color on its own, so the colors of everything in the
//! group can change instead, also those that a font has for emoji. Every other
//! effect gets a group of its own.

use crate::backdrop::{IDENTITY, multiply};
use anyrender::{
    Filter, Paint, Scene,
    filters::FilterEffect,
    recording::{
        LayerCommand,
        RenderCommand::{self, *},
    },
};
use peniko::{
    BlendMode, Blob, Color, FontData, ImageAlphaType, ImageData, ImageFormat, color::DynamicColor,
    color::Srgb, kurbo::{Affine, Vec2},
};
use skrifa::{FontRef, raw::TableProvider};
use std::{collections::HashMap, sync::Arc};

type Matrix = [f32; 20];

fn change(matrix: &Matrix, [r, g, b, a]: [f32; 4]) -> [f32; 4] {
    let row = |i: usize| {
        let m = &matrix[i * 5..i * 5 + 5];
        (m[0] * r + m[1] * g + m[2] * b + m[4]).clamp(0., 1.)
    };
    [row(0), row(1), row(2), a]
}

fn change_color(matrix: &Matrix, color: Color) -> Color {
    Color::new(change(matrix, color.components))
}

fn change_image(matrix: &Matrix, image: &ImageData) -> ImageData {
    let mut pixels = image.data.data().to_vec();
    let blue_first = image.format == ImageFormat::Bgra8;
    let premultiplied = image.alpha_type == ImageAlphaType::AlphaPremultiplied;
    for pixel in pixels.chunks_exact_mut(4) {
        if pixel[3] == 0 {
            continue;
        }
        if blue_first {
            pixel.swap(0, 2);
        }
        let alpha = f32::from(pixel[3]) / 255.;
        let scale = if premultiplied { alpha } else { 1. } * 255.;
        let color = [0, 1, 2].map(|i| f32::from(pixel[i]) / scale);
        let changed = change(matrix, [color[0], color[1], color[2], alpha]);
        for i in 0..3 {
            pixel[i] = (changed[i] * scale).round() as u8;
        }
        if blue_first {
            pixel.swap(0, 2);
        }
    }
    ImageData { data: Blob::from(pixels), ..image.clone() }
}

/// The font with other colors in its palettes, if it has glyphs of layers of
/// color, such as the emoji of Android.
fn change_font(matrix: &Matrix, font: &FontData) -> Option<FontData> {
    let data = font.data.data();
    let face = FontRef::from_index(data, font.index).ok()?;
    face.colr().ok()?;
    let palettes = face.cpal().ok()?;
    let colors = palettes.color_records_array()?.ok()?;
    let start = colors.as_ptr() as usize - data.as_ptr() as usize;
    let mut changed = data.to_vec();
    for color in changed[start..][..size_of_val(colors)].chunks_exact_mut(4) {
        let [b, g, r, a] = [0, 1, 2, 3].map(|i| f32::from(color[i]) / 255.);
        let [r, g, b, _] = change(matrix, [r, g, b, a]).map(|part| (part * 255.).round() as u8);
        color[..3].copy_from_slice(&[b, g, r]);
    }
    Some(FontData::new(Blob::from(changed), font.index))
}

/// The changed images and fonts, by their data and the matrix. The same image
/// must stay the same, or the document would count as changed in every frame.
#[derive(Default)]
pub struct Filters {
    images: HashMap<(u64, [u32; 20]), (ImageData, bool)>,
    /// `None` is a font without colors.
    fonts: HashMap<(u64, u32, [u32; 20]), (Option<FontData>, bool)>,
}

impl Filters {
    fn paint(&mut self, matrix: &Matrix, paint: &mut Paint) {
        match paint {
            Paint::Solid(color) => *color = change_color(matrix, *color),
            Paint::Gradient(gradient) => {
                for stop in gradient.stops.iter_mut() {
                    let color = stop.color.to_alpha_color::<Srgb>();
                    stop.color = DynamicColor::from_alpha_color(change_color(matrix, color));
                }
            }
            Paint::Image(brush) => {
                let key = (brush.image.data.id(), matrix.map(f32::to_bits));
                let (image, used) = self
                    .images
                    .entry(key)
                    .or_insert_with(|| (change_image(matrix, &brush.image), true));
                *used = true;
                brush.image = image.clone();
            }
            // The page's canvas and patterns keep their colors.
            Paint::Resource(_) | Paint::Custom(_) | Paint::Pattern(_) => {}
        }
    }

    /// The groups for one group with a filter, from the outside in, and the matrix
    /// for the colors inside.
    fn groups(mut layer: LayerCommand, outer: &Matrix) -> (Vec<LayerCommand>, Matrix) {
        let mut matrix = *outer;
        let Some(filter) = layer.filter.take() else { return (vec![layer], matrix) };
        let mut inside = LayerCommand { blend: BlendMode::default(), alpha: 1., ..layer.clone() };
        inside.backdrop_filter = None;
        let mut groups = vec![layer];
        for node in filter.nodes().iter().rev() {
            if let FilterEffect::ColorMatrix(color) = &node.effect {
                let color = &color.0;
                // Only `opacity()` changes alpha.
                if color[18] != 1. {
                    if groups.last().unwrap().filter.is_some() {
                        groups.push(inside.clone());
                    }
                    groups.last_mut().unwrap().alpha *= color[18];
                }
                matrix = multiply(&matrix, color);
                continue;
            }
            let mut effect = node.effect.clone();
            if let FilterEffect::DropShadow(shadow) = &mut effect {
                shadow.color = change_color(&matrix, shadow.color);
            }
            if groups.last().unwrap().filter.is_some() {
                groups.push(inside.clone());
            }
            let filter = Filter::linear_list([effect], node.subregion);
            groups.last_mut().unwrap().filter = Some(Arc::new(filter));
        }
        (groups, matrix)
    }

    pub fn lower(&mut self, scene: Scene) -> Scene {
        let mut result = Scene::with_tolerance(scene.tolerance);
        // For each open layer, the groups that it became and the matrix outside of it.
        let mut open: Vec<(usize, Matrix)> = Vec::new();
        let mut matrix = IDENTITY;
        for mut command in scene.commands {
            match &mut command {
                PushLayer(layer) => {
                    let (groups, inner) = Self::groups(layer.clone(), &matrix);
                    open.push((groups.len(), matrix));
                    matrix = inner;
                    result.commands.extend(groups.into_iter().map(PushLayer));
                    continue;
                }
                PushClipLayer(_) => open.push((1, matrix)),
                PushMaskLayer(_) => {
                    open.push((1, matrix));
                    matrix = IDENTITY;
                }
                PopLayer => {
                    let (groups, outer) = open.pop().unwrap_or((1, IDENTITY));
                    matrix = outer;
                    result.commands.extend(std::iter::repeat_n::<RenderCommand>(PopLayer, groups));
                    continue;
                }
                _ if matrix == IDENTITY => {}
                Stroke(stroke) => self.paint(&matrix, &mut stroke.brush),
                Fill(fill) => self.paint(&matrix, &mut fill.brush),
                GlyphRun(run) => {
                    self.paint(&matrix, &mut run.brush);
                    let font = &run.font_data;
                    let key = (font.data.id(), font.index, matrix.map(f32::to_bits));
                    let (changed, used) = self
                        .fonts
                        .entry(key)
                        .or_insert_with(|| (change_font(&matrix, font), true));
                    *used = true;
                    if let Some(changed) = changed {
                        run.font_data = changed.clone();
                    }
                }
                BoxShadow(shadow) => shadow.color = change_color(&matrix, shadow.color),
            }
            result.commands.push(command);
        }
        self.images.retain(|_, (_, used)| std::mem::take(used));
        self.fonts.retain(|_, (_, used)| std::mem::take(used));
        result
    }
}

/// Vello counts pixels in 16 bits. No group may be larger, whatever the GPU can do.
pub const LARGEST: f64 = 65_000.;
/// More than the renderer rounds up, and leaves free around a filter's pixels.
const SLACK: f64 = 32.;

/// Chrome blurs by no more pixels of the screen than this, and more would take much memory.
const LARGEST_BLUR: f64 = 532.;

/// The filter with a blur that is not larger than `LARGEST_BLUR`, if it has a larger one.
fn as_chrome(filter: &Filter, transform: Affine) -> Option<Filter> {
    let node = filter.nodes().first()?;
    let mut effect = node.effect.clone();
    let (x, y) = match &mut effect {
        FilterEffect::GaussianBlur(it) => (&mut it.std_deviation_x, &mut it.std_deviation_y),
        FilterEffect::DropShadow(it) => (&mut it.std_deviation_x, &mut it.std_deviation_y),
        _ => return None,
    };
    let [a, b, c, d, ..] = transform.as_coeffs();
    let largest = [a.hypot(b), c.hypot(d)].map(|scale| (LARGEST_BLUR / scale) as f32);
    if *x <= largest[0] && *y <= largest[1] {
        return None;
    }
    (*x, *y) = (x.min(largest[0]), y.min(largest[1]));
    Some(Filter::linear_list([effect], node.subregion))
}

/// Whether the scene has a blur that needs a texture much larger than what it blurs.
pub fn has_large_blur(scene: &Scene) -> bool {
    scene.commands.iter().any(|command| {
        let PushLayer(LayerCommand { filter: Some(filter), transform, .. }) = command else {
            return false;
        };
        filter.nodes().iter().any(|node| {
            let (blur, _) = margins(&node.effect, *transform);
            blur.x.max(blur.y) > 256.
        })
    })
}

/// The width and height that the renderer adds to a group for its effect: for the blur alone,
/// and for the distance alone.
pub fn margins(effect: &FilterEffect, transform: Affine) -> (Vec2, Vec2) {
    let [a, b, c, d, ..] = transform.as_coeffs().map(f64::abs);
    let margin = |x: f32, y: f32| {
        let (x, y) = (f64::from(x.abs()), f64::from(y.abs()));
        Vec2::new(a * x + c * y, b * x + d * y)
    };
    match effect {
        FilterEffect::GaussianBlur(it) => {
            (margin(it.std_deviation_x * 6., it.std_deviation_y * 6.), Vec2::ZERO)
        }
        FilterEffect::DropShadow(it) => {
            (margin(it.std_deviation_x * 6., it.std_deviation_y * 6.), margin(it.dx, it.dy))
        }
        _ => (Vec2::ZERO, Vec2::ZERO),
    }
}

/// The renderer cannot paint a group that is larger than `limit`, with the margin of its blur
/// and of those around it. Make the blurs that need more so small that they fit, and leave out a
/// shadow that is too far away.
pub fn fit(scene: &mut Scene, page: (u32, u32), limit: f64) {
    let mut size = Vec2::new(page.0.into(), page.1.into());
    let mut open = Vec::new();
    for command in &mut scene.commands {
        let layer = match command {
            PushLayer(layer) => layer,
            PushClipLayer(_) | PushMaskLayer(_) => {
                open.push(size);
                continue;
            }
            PopLayer => {
                size = open.pop().unwrap_or(size);
                continue;
            }
            _ => continue,
        };
        open.push(size);
        if let Some(filter) = layer.filter.as_ref().and_then(|it| as_chrome(it, layer.transform)) {
            layer.filter = Some(Arc::new(filter));
        }
        let Some(node) = layer.filter.as_ref().and_then(|filter| filter.nodes().first()) else {
            continue;
        };
        let (blur, distance) = margins(&node.effect, layer.transform);
        let room = Vec2::new(limit - SLACK, limit - SLACK) - size - distance;
        if blur.x <= room.x && blur.y <= room.y {
            size += blur + distance;
            continue;
        }
        let less = (room.x / blur.x).min(room.y / blur.y) as f32;
        let mut effect = node.effect.clone();
        let deviations = match &mut effect {
            FilterEffect::GaussianBlur(it) => [&mut it.std_deviation_x, &mut it.std_deviation_y],
            FilterEffect::DropShadow(it) => [&mut it.std_deviation_x, &mut it.std_deviation_y],
            _ => continue,
        };
        for deviation in deviations {
            *deviation *= less;
        }
        let (blur, _) = margins(&effect, layer.transform);
        // An endless blur has no part that fits.
        let fits = less > 0. && blur.x.is_finite() && blur.y.is_finite();
        layer.filter = fits.then(|| Arc::new(Filter::linear_list([effect], node.subregion)));
        if fits {
            size += blur + distance;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{AntiAliasing, Glyph, GlyphPixelSnap, PaintScene};
    use peniko::{Fill, kurbo::Affine, kurbo::Rect};

    const AREA: Rect = Rect::new(0., 0., 10., 10.);

    fn lowered(effects: Vec<FilterEffect>) -> Vec<RenderCommand> {
        let mut scene = Scene::new();
        let filter = Some(Arc::new(Filter::linear_list(effects, AREA)));
        let red = Color::new([1., 0., 0., 1.]);
        let blend = BlendMode::default();
        scene.push_layer(Fill::NonZero, blend, 0.5, Affine::IDENTITY, &AREA, filter, None);
        scene.fill(Fill::NonZero, Affine::IDENTITY, red, None, &AREA, AntiAliasing::Enabled);
        scene.pop_layer();
        scene.fill(Fill::NonZero, Affine::IDENTITY, red, None, &AREA, AntiAliasing::Enabled);
        Filters::default().lower(scene).commands
    }
    fn solid(command: &RenderCommand) -> [f32; 4] {
        let Fill(fill) = command else { panic!("{command:?}") };
        let Paint::Solid(color) = &fill.brush else { panic!("{fill:?}") };
        color.components
    }

    #[test]
    fn a_color_filter_changes_the_colors_of_its_group_only() {
        let commands = lowered(vec![FilterEffect::brightness(0.5)]);
        assert_eq!(commands.len(), 4);
        assert!(matches!(&commands[0], PushLayer(layer) if layer.filter.is_none() && layer.alpha == 0.5));
        assert_eq!(solid(&commands[1]), [0.5, 0., 0., 1.]);
        assert_eq!(solid(&commands[3]), [1., 0., 0., 1.]);
    }

    #[test]
    fn each_other_effect_gets_a_group() {
        let commands = lowered(vec![
            FilterEffect::invert(1.),
            FilterEffect::blur(2.),
            FilterEffect::opacity(0.5),
            FilterEffect::drop_shadow(0., 3., 0., Color::new([1., 1., 1., 1.])),
            FilterEffect::brightness(0.5),
        ]);
        // Shadow, then opacity with the blur, then the shape.
        let [PushLayer(outer), PushLayer(inner), shape, PopLayer, PopLayer, _] = &commands[..]
        else {
            panic!("{commands:?}")
        };
        assert_eq!((outer.alpha, inner.alpha), (0.5, 0.5));
        let FilterEffect::DropShadow(shadow) = &outer.filter.as_ref().unwrap().nodes()[0].effect
        else {
            panic!()
        };
        assert_eq!(shadow.color.components, [0.5, 0.5, 0.5, 1.]);
        assert_eq!(solid(shape), [0., 0.5, 0.5, 1.]);
    }

    #[test]
    fn an_image_keeps_its_alpha() {
        let image = ImageData {
            data: Blob::from(vec![0, 0, 100, 128, 7, 7, 7, 0]),
            format: ImageFormat::Bgra8,
            alpha_type: ImageAlphaType::AlphaPremultiplied,
            width: 2,
            height: 1,
        };
        let FilterEffect::ColorMatrix(half) = FilterEffect::<anyrender::filters::FilterImage>::brightness(0.5) else {
            panic!()
        };
        assert_eq!(change_image(&half.0, &image).data.data(), [0, 0, 50, 128, 7, 7, 7, 0]);
    }

    /// A font with a palette of one color, and no glyph.
    fn font(color: [u8; 4]) -> FontData {
        let colr = [0; 14];
        let cpal = [&[0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 14, 0, 0][..], &color].concat();
        let mut data = vec![0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0];
        for (tag, at, size) in [(b"COLR", 44, colr.len()), (b"CPAL", 58, cpal.len())] {
            data.extend(tag);
            data.extend([0, at, size as u32].map(u32::to_be_bytes).concat());
        }
        data.extend([&colr[..], &cpal].concat());
        FontData::new(Blob::from(data), 0)
    }

    #[test]
    fn the_colors_of_a_font_change_and_the_font_stays_the_same() {
        let matrix = |effect: FilterEffect| match effect {
            FilterEffect::ColorMatrix(matrix) => matrix.0,
            _ => panic!(),
        };
        let changed = change_font(&matrix(FilterEffect::invert(1.)), &font([0, 55, 255, 128])).unwrap();
        assert_eq!(changed.data.data()[72..], [255, 200, 0, 128]);

        let mut filters = Filters::default();
        let mut scene = Scene::new();
        let filter = Some(Arc::new(Filter::linear_list([FilterEffect::brightness(0.5)], AREA)));
        let blend = BlendMode::default();
        scene.push_layer(Fill::NonZero, blend, 1., Affine::IDENTITY, &AREA, filter, None);
        scene.draw_glyphs(
            &font([0, 0, 200, 255]),
            10.,
            GlyphPixelSnap::None,
            &[],
            Vec2::ZERO,
            Fill::NonZero,
            &Paint::from(Color::BLACK),
            1.,
            Affine::IDENTITY,
            None,
            [Glyph { id: 0, x: 0., y: 0. }].into_iter(),
            AntiAliasing::Enabled,
        );
        scene.pop_layer();
        let mut drawn = || match &filters.lower(scene.clone()).commands[1] {
            GlyphRun(run) => run.font_data.clone(),
            other => panic!("{other:?}"),
        };
        let first = drawn();
        assert_eq!(first.data.data()[72..], [0, 0, 100, 255]);
        assert_eq!(first.data.id(), drawn().data.id());
    }
}
