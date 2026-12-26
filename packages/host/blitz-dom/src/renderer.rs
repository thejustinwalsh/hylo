//! Renders a scene with Vello GPU. Unlike the compute backend it applies
//! filter layers, which blurs and soft text shadows need.
//!
//! A `Painter` draws to a texture on any device. A `Renderer` has a device of
//! its own and copies the picture to the caller's memory.

use anyrender_vello_gpu::{
    ExternalTextures, ImageCache, ImageManager, VelloGpuScenePainter,
    wgpu::{CommandEncoderDescriptor, TextureFormat, TextureUsages, TextureView},
};
use peniko::kurbo::Affine;
use vello_gpu::{
    LayersConfig, MemorySettings, RenderError, RenderOptions, RenderSettings, RenderSize,
    RenderTarget, RenderTargetConfig, Resources, Scene, SizeU16,
};
use std::time::{Duration, Instant};
use wgpu_context::{BufferRenderer, BufferRendererConfig, DeviceHandle, WGPUContext};

/// Vello keeps the textures of its largest group. After this time without a large blur they go,
/// so that a menu which opens and closes does not make them anew each time.
const KEEP_TEXTURES: Duration = Duration::from_secs(5);

pub struct Painter {
    gpu: DeviceHandle,
    /// The largest width and height of a texture.
    limit: u16,
    size: (u32, u32),
    depth: TextureView,
    vello: vello_gpu::Renderer,
    resources: Resources,
    scene: Scene,
    images: ImageCache,
    textures: ExternalTextures,
    /// When the last picture with a large blur was painted, if its textures are still there.
    large_blur: Option<Instant>,
}

fn render_size(width: u32, height: u32) -> RenderSize {
    RenderSize { width: width as u16, height: height as u16 }
}

impl Painter {
    pub fn new(gpu: DeviceHandle, width: u32, height: u32) -> Self {
        let limit = gpu.device.limits().max_texture_dimension_2d.min(u16::MAX.into()) as u16;
        Self::with_limit(gpu, width, height, limit)
    }

    fn with_limit(gpu: DeviceHandle, width: u32, height: u32, limit: u16) -> Self {
        // A group has a texture, which is as large as the largest group needs. Vello's own limit
        // is 4096, and many screens are wider.
        let layers_config =
            LayersConfig { max_texture_size: SizeU16::new(limit), ..Default::default() };
        let settings = RenderSettings::default()
            .with_memory_settings(MemorySettings { layers_config, ..Default::default() });
        let scene = Scene::new_with(width as u16, height as u16, settings.level());
        let (vello, resources) = vello_gpu::Renderer::new_with(
            &gpu.device,
            &gpu.queue,
            &RenderTargetConfig {
                format: TextureFormat::Rgba8Unorm,
                width: width as u16,
                height: height as u16,
            },
            settings,
        );
        let depth = vello.create_depth_texture_view(&render_size(width, height));
        let mut images = ImageCache::default();
        images.set_max_image_size((limit, limit));
        let size = (width, height);
        Self {
            gpu,
            limit,
            size,
            depth,
            vello,
            resources,
            scene,
            images,
            textures: Default::default(),
            large_blur: None,
        }
    }

    /// Give back the textures of a large blur that is gone.
    fn free_textures(&mut self, scene: &anyrender::Scene) {
        if crate::filters::has_large_blur(scene) {
            self.large_blur = Some(Instant::now());
        } else if self.large_blur.is_some_and(|at| at.elapsed() >= KEEP_TEXTURES) {
            self.large_blur = None;
            // This forgets the images and glyphs too. The next picture uploads those that it has.
            self.vello.reset_and_shrink(&mut self.resources);
            self.images = ImageCache::default();
            self.images.set_max_image_size((self.limit, self.limit));
        }
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        if self.size == (width, height) {
            return;
        }
        self.size = (width, height);
        self.scene =
            Scene::new_with(width as u16, height as u16, RenderSettings::default().level());
        self.depth = self.vello.create_depth_texture_view(&render_size(width, height));
    }

    /// Replace the premultiplied RGBA of `view`, which has the painter's size, with the scene.
    pub fn paint(
        &mut self,
        view: &TextureView,
        scene: &anyrender::Scene,
    ) -> Result<(), RenderError> {
        #[cfg(test)]
        assert!(!crate::net::tests::FAULT.get());
        self.free_textures(scene);
        let result = self.try_paint(view, scene);
        if !matches!(result, Err(RenderError::IntermediateTexture(_))) {
            return result;
        }
        // Nothing is left to see of such a blur, so it need not take the most memory that the GPU
        // allows, which can be a gigabyte.
        let side = self.size.0.max(self.size.1);
        let limit = f64::from(self.limit).min(f64::from(side * 2).max(4096.));
        let mut smaller = scene.clone();
        crate::filters::fit(&mut smaller, self.size, limit);
        self.try_paint(view, &smaller)
    }

    fn try_paint(
        &mut self,
        view: &TextureView,
        scene: &anyrender::Scene,
    ) -> Result<(), RenderError> {
        let (device, queue) = (&self.gpu.device, &self.gpu.queue);
        let images = ImageManager::new(
            &mut self.resources,
            device,
            queue,
            &mut self.images,
            &mut self.textures,
        );
        scene.replay(
            &mut VelloGpuScenePainter::new(&mut self.scene, images, &self.gpu),
            Affine::IDENTITY,
        );
        let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor::default());
        let result = self.vello.render(
            &self.scene,
            &mut self.resources,
            &mut encoder,
            RenderTarget { view, depth_view: Some(&self.depth) },
            self.textures.bindings(),
            RenderOptions::default(),
        );
        ImageManager::new(&mut self.resources, device, queue, &mut self.images, &mut self.textures)
            .finish_frame();
        if result.is_ok() {
            queue.submit([encoder.finish()]);
        }
        self.scene.reset();
        result
    }
}

pub struct Renderer {
    target: BufferRenderer,
    painter: Painter,
}

impl Renderer {
    pub fn new(width: u32, height: u32) -> Self {
        let config =
            BufferRendererConfig { width, height, usage: TextureUsages::RENDER_ATTACHMENT };
        let target = pollster::block_on(WGPUContext::new().create_buffer_renderer(config))
            .expect("no compatible GPU device");
        let painter = Painter::new(target.device_handle.clone(), width, height);
        Self { target, painter }
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.target.resize(width, height);
        self.painter.resize(width, height);
    }

    /// Write premultiplied RGBA for the scene.
    pub fn render(
        &mut self,
        scene: &anyrender::Scene,
        out: &mut [u8],
    ) -> Result<(), RenderError> {
        self.painter.paint(&self.target.target_texture_view(), scene)?;
        self.target.copy_texture_to_buffer(out);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{
        AntiAliasing, Filter, PaintScene,
        filters::{EdgeMode, FilterEffect, blur::GaussianBlurFilter, shadow::DropShadow},
    };
    use peniko::{BlendMode, Color, Fill, Mix, kurbo::Rect};
    use std::sync::Arc;

    const SIDE: u32 = 600;

    /// The pixels of a scene on a page of 600 by 600, when no texture may be larger than `limit`.
    fn pixels(scene: &anyrender::Scene, limit: Option<u16>) -> Vec<u8> {
        let mut renderer = Renderer::new(SIDE, SIDE);
        if let Some(limit) = limit {
            let gpu = renderer.painter.gpu.clone();
            renderer.painter = Painter::with_limit(gpu, SIDE, SIDE, limit);
        }
        // As `dom_paint` does.
        let mut scene = scene.clone();
        crate::filters::fit(&mut scene, (SIDE, SIDE), crate::filters::LARGEST);
        let mut pixels = vec![7; (SIDE * SIDE * 4) as usize];
        renderer.render(&scene, &mut pixels).unwrap();
        pixels
    }
    fn at(pixels: &[u8], x: usize, y: usize) -> [u8; 4] {
        let at = (y * SIDE as usize + x) * 4;
        pixels[at..at + 4].try_into().unwrap()
    }
    /// A red square of 200 pixels in the middle, in one group for each filter.
    fn scene(filters: &[FilterEffect], blend: BlendMode, alpha: f32) -> anyrender::Scene {
        let mut scene = anyrender::Scene::new();
        let page = Rect::new(-1e4, -1e4, 1e4, 1e4);
        let filters: Vec<_> = match filters {
            [] => vec![None],
            some => some.iter().map(|it| Some(it.clone())).collect(),
        };
        for filter in &filters {
            let filter = filter.clone().map(|it| Arc::new(Filter::linear_list([it], page)));
            scene.push_layer(Fill::NonZero, blend, alpha, Affine::IDENTITY, &page, filter, None);
        }
        let square = Rect::new(200., 200., 400., 400.);
        let red = Color::from_rgb8(255, 0, 0);
        scene.fill(Fill::NonZero, Affine::IDENTITY, red, None, &square, AntiAliasing::Enabled);
        for _ in &filters {
            scene.pop_layer();
        }
        scene
    }
    fn blur(deviation: f32) -> FilterEffect {
        FilterEffect::GaussianBlur(GaussianBlurFilter {
            std_deviation_x: deviation,
            std_deviation_y: deviation,
            edge_mode: EdgeMode::None,
        })
    }
    fn shadow(distance: f32, deviation: f32) -> FilterEffect {
        FilterEffect::DropShadow(DropShadow {
            dx: distance,
            dy: 0.,
            std_deviation_x: deviation,
            std_deviation_y: deviation,
            color: Color::from_rgb8(0, 0, 255),
            edge_mode: EdgeMode::None,
        })
    }

    #[test]
    fn what_fits_the_gpu_keeps_its_pixels() {
        let multiply = BlendMode::from(Mix::Multiply);
        for scene in [
            scene(&[], BlendMode::default(), 0.5),
            scene(&[], multiply, 1.),
            scene(&[blur(4.)], BlendMode::default(), 1.),
            scene(&[blur(4.), shadow(20., 3.)], BlendMode::default(), 1.),
        ] {
            assert!(pixels(&scene, Some(700)) == pixels(&scene, None));
        }
    }

    #[test]
    fn a_blur_is_not_larger_than_in_chrome() {
        let largest = pixels(&scene(&[blur(532.)], BlendMode::default(), 1.), None);
        assert_ne!(at(&largest, 300, 300), [255, 0, 0, 255]);
        for deviation in [600., 1e9, f32::INFINITY] {
            let pixels = pixels(&scene(&[blur(deviation)], BlendMode::default(), 1.), None);
            assert!(pixels == largest, "{deviation}");
        }
    }

    #[test]
    fn a_blur_needs_no_texture_for_what_is_outside_of_the_page() {
        // With all of the blur, the group is 200 + 6 * 300 pixels wide.
        for effect in [blur(300.), shadow(30., 300.)] {
            let scene = scene(&[effect], BlendMode::default(), 1.);
            assert!(pixels(&scene, Some(1600)) == pixels(&scene, None));
        }
    }

    #[test]
    fn a_picture_stays_the_same_when_the_textures_of_a_blur_go() {
        let mut plain = scene(&[], BlendMode::default(), 0.5);
        let image = peniko::ImageData {
            data: peniko::Blob::from([0, 200, 0, 255].repeat(64 * 64)),
            format: peniko::ImageFormat::Rgba8,
            alpha_type: peniko::ImageAlphaType::Alpha,
            width: 64,
            height: 64,
        };
        plain.draw_image(peniko::ImageBrush::new(image).as_ref(), Affine::translate((20., 20.)));
        let mut renderer = Renderer::new(SIDE, SIDE);
        let mut paint = |renderer: &mut Renderer, scene: &anyrender::Scene| {
            let mut pixels = vec![7; (SIDE * SIDE * 4) as usize];
            renderer.render(scene, &mut pixels).unwrap();
            pixels
        };
        let first = paint(&mut renderer, &plain);
        assert_eq!(at(&first, 40, 40), [0, 200, 0, 255]);
        paint(&mut renderer, &scene(&[blur(300.)], BlendMode::default(), 1.));
        assert!(paint(&mut renderer, &plain) == first);
        // They stay for a while, in case that the blur comes back.
        let painted = renderer.painter.large_blur.unwrap();
        renderer.painter.large_blur = painted.checked_sub(KEEP_TEXTURES);
        assert!(paint(&mut renderer, &plain) == first);
        assert!(renderer.painter.large_blur.is_none());
    }

    #[test]
    fn a_blur_that_does_not_fit_becomes_smaller() {
        // Room for a margin of 268 pixels.
        let limit = Some(900);
        for effects in [vec![blur(200.)], vec![blur(60.), blur(60.)], vec![shadow(100., 200.)]] {
            let pixels = pixels(&scene(&effects, BlendMode::default(), 1.), limit);
            let middle = at(&pixels, 300, 300);
            assert!(middle[0] > 100 && middle[3] > 100, "{effects:?}: {middle:?}");
            assert_eq!(at(&pixels, 5, 5), [0; 4], "{effects:?}");
        }
        // A shadow that is too far away is left out, and the square stays as it is.
        for effect in [shadow(1e9, 1.), shadow(1e9, 1e30)] {
            let pixels = pixels(&scene(&[effect], BlendMode::default(), 1.), limit);
            assert_eq!(at(&pixels, 300, 300), [255, 0, 0, 255]);
            assert_eq!(at(&pixels, 150, 300), [0; 4]);
        }
    }
}
