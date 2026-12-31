//! Renders a scene with Vello GPU. Unlike the compute backend it applies
//! filter layers, which blurs and soft text shadows need.
//!
//! A `Painter` draws to a texture on any device. A `Renderer` has a device of
//! its own and copies the picture to the caller's memory.

use anyrender_vello_gpu::{
    ExternalTextures, ImageCache, ImageManager, VelloGpuScenePainter,
    wgpu::{CommandEncoder, CommandEncoderDescriptor, TextureFormat, TextureUsages, TextureView},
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
    outline: Option<Box<crate::outline::Outline>>,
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
    /// A full draw may have reduced a filter to fit the device. Its pixels
    /// cannot be patched with an unmodified replay of the original scene.
    pub(crate) fitted: bool,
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
            outline: crate::outline::Outline::new(&gpu.device).map(Box::new),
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
            fitted: false,
        }
    }

    /// Give back the textures of a large blur that is gone.
    pub(crate) fn free_textures(&mut self, scene: &anyrender::Scene) {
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
        self.prepare_replay(scene);
        self.finish_paint(view, scene)
    }

    /// Paint a scratch target at the original filter strength. The caller retries a full paint
    /// if the smaller target cannot hold the effect.
    #[cfg(any(feature = "shared-gpu", test))]
    pub(crate) fn paint_patch(
        &mut self,
        view: &TextureView,
        scene: &anyrender::Scene,
        prepared: bool,
        copy: impl FnOnce(&mut CommandEncoder),
    ) -> Result<(), RenderError> {
        #[cfg(test)]
        assert!(!crate::net::tests::FAULT.get());
        if !prepared {
            self.free_textures(scene);
            self.prepare_replay(scene);
        }
        self.commit_replay(view, copy)
    }

    fn finish_paint(
        &mut self,
        view: &TextureView,
        scene: &anyrender::Scene,
    ) -> Result<(), RenderError> {
        self.fitted = false;
        let result = self.commit_replay(view, |_| {});
        if !matches!(result, Err(RenderError::IntermediateTexture(_))) {
            return result;
        }
        // Nothing is left to see of such a blur, so it need not take the most memory that the GPU
        // allows, which can be a gigabyte.
        let side = self.size.0.max(self.size.1);
        let limit = f64::from(self.limit).min(f64::from(side * 2).max(4096.));
        self.fitted = true;
        let mut smaller = scene.clone();
        crate::filters::fit(&mut smaller, self.size, limit);
        self.prepare_replay(&smaller);
        self.commit_replay(view, |_| {})
    }

    /// Only scenes accepted by the worker can replay here off the host thread.
    /// The ordinary host path also uploads image brushes during replay.
    pub(crate) fn prepare_replay(&mut self, scene: &anyrender::Scene) {
        let (device, queue) = (&self.gpu.device, &self.gpu.queue);
        let images = ImageManager::new(
            &mut self.resources,
            device,
            queue,
            &mut self.images,
            &mut self.textures,
        );
        let base = self.outline.as_mut().and_then(|outline| outline.prepare(scene, self.size));
        base.as_ref().unwrap_or(scene).replay(
            &mut VelloGpuScenePainter::new(&mut self.scene, images, &self.gpu),
            Affine::IDENTITY,
        );
    }

    #[cfg(any(feature = "shared-gpu", test))]
    pub(crate) fn discard_replay(&mut self) {
        self.scene.reset();
    }

    fn commit_replay(
        &mut self,
        view: &TextureView,
        after: impl FnOnce(&mut CommandEncoder),
    ) -> Result<(), RenderError> {
        let (device, queue) = (&self.gpu.device, &self.gpu.queue);
        let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor::default());
        let result = self.vello.render(
            &self.scene,
            &mut self.resources,
            &mut encoder,
            RenderTarget { view, depth_view: Some(&self.depth) },
            self.textures.bindings(),
            RenderOptions::default(),
        );
        ImageManager::new(
            &mut self.resources,
            device,
            queue,
            &mut self.images,
            &mut self.textures,
        )
        .finish_frame();
        if result.is_ok() {
            if let Some(outline) = &mut self.outline {
                outline.render(queue, &mut encoder, view, self.size);
            }
            after(&mut encoder);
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

    #[test]
    fn shared_worker_matches_live_text_and_clipped_vector_icons() {
        use crate::worker::PaintWorker;

        let mut reference = Renderer::new(SIDE, SIDE);
        let gpu = reference.target.device_handle.clone();
        let output = BufferRenderer::new(
            BufferRendererConfig {
                width: SIDE,
                height: SIDE,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_DST,
            },
            gpu.clone(),
            reference.target.dev_id,
        );
        let mut painter = Some(Painter::new(gpu, SIDE, SIDE));
        let mut worker = PaintWorker::new().unwrap();
        let markup = br#"<!doctype html><html><body style="margin:0;font-family:sans-serif;color:white">
            <section style="width:440px;border-radius:22px;overflow:hidden;background:linear-gradient(105deg,rgba(15,15,48,.7),rgba(30,60,80,.85));padding:24px">
                <svg xmlns="http://www.w3.org/2000/svg" width="28" height="24" viewBox="0 0 28 24"><path fill="gold" d="M0 24 L14 0 L28 24 Z"/></svg>
                <span style="font-size:24px">LAP 1 / 3</span>
                <div style="font-size:40px;text-shadow:2px 3px 4px #0059dd" id="live">0</div>
            </section></body></html>"#;
        let dom = unsafe {
            crate::dom_new(markup.as_ptr(), markup.len(), [].as_ptr(), 0, SIDE, SIDE, 1.)
        };
        assert!(!dom.is_null());
        let field = unsafe { crate::dom_by_id(dom, b"live".as_ptr(), 4) };
        let mut expected = vec![0; (SIDE * SIDE * 4) as usize];
        let mut actual = expected.clone();
        let mut previous = actual.clone();
        let mut ready_count = 0;

        for revision in 0..120 {
            let digits = format!(
                "{} km/h    0:{:02}.{:02}",
                (revision * 13) % 230,
                revision / 6,
                revision % 100
            );
            let scene = unsafe {
                crate::dom_set_text(dom, field, digits.as_ptr(), digits.len());
                assert_eq!(crate::dom_paint(dom, 16. * revision as f64), 1);
                &(&(*dom).layers)[0].scene
            };
            assert!(worker.try_prepare(revision, &mut painter, scene));
            assert!(painter.is_none());

            // Rendering the unchanged control on the same device exercises concurrent host use
            // while the worker prepares a distinct painter's scene.
            reference.painter.paint(&reference.target.target_texture_view(), scene).unwrap();
            let result = if let Some(ready) = worker.take_ready() {
                ready_count += 1;
                ready
            } else {
                worker.finish().unwrap()
            };
            assert_eq!(result.revision, revision);
            assert!(result.prepared);
            assert!(worker.finish().is_none());
            let mut prepared = result.painter;
            let view = output.target_texture_view();
            match revision {
                117 | 118 => {
                    // The retained texture receives its patch in the render submission.
                    let scratch = BufferRenderer::new(
                        BufferRendererConfig {
                            width: SIDE,
                            height: SIDE,
                            usage: TextureUsages::RENDER_ATTACHMENT,
                        },
                        output.device_handle.clone(),
                        output.dev_id,
                    );
                    let scratch = scratch.target_texture_view();
                    if revision == 118 {
                        prepared.discard_replay();
                    }
                    prepared
                        .paint_patch(&scratch, scene, revision == 117, |encoder| {
                            encoder.copy_texture_to_texture(
                                scratch.texture().as_image_copy(),
                                view.texture().as_image_copy(),
                                view.texture().size(),
                            );
                        })
                        .unwrap();
                }
                119 => {
                    prepared.discard_replay();
                    prepared.paint(&view, scene).unwrap();
                }
                _ => prepared.finish_paint(&view, scene).unwrap(),
            }
            reference.target.copy_texture_to_buffer(&mut expected);
            output.copy_texture_to_buffer(&mut actual);
            assert!(actual == expected, "different pixels at revision {revision}");
            assert!(actual != previous, "stale pixels at revision {revision}");
            assert!(at(&actual, 55, 48)[3] > 0);
            assert_eq!(at(&actual, 1, 1), [0; 4]);
            previous.copy_from_slice(&actual);
            painter = Some(prepared);
        }
        unsafe { crate::dom_free(dom) };
        eprintln!(
            "120 overlay frames matched, {ready_count} ready after independent host rendering"
        );
    }

    #[test]
    fn partial_repaint_matches_a_full_page_at_high_pixel_density() {
        use crate::{backdrop::Layer, cover::GlyphCache, damage};

        // The right-hand label and bottom button must survive each update.
        // Compare every pixel, including untouched areas and the edges of shadows.
        let markup = br#"<!doctype html><style>
            body { margin:0; font:16px monospace; color:white }
            div { position:absolute; top:8px; text-shadow:0 2px 3px #648,2px 1px 4px #d56 }
            #time { left:12px }
            #other { right:10px }
            button { position:absolute; left:24px; bottom:10px }
            </style><div id="time"></div><div id="other">OK</div><button>Go</button>"#;
        let mut reference = Renderer::new(SIDE, SIDE);
        let mut patch = Renderer::new(SIDE, SIDE);
        let mut expected = vec![0; (SIDE * SIDE * 4) as usize];
        let mut actual = expected.clone();
        let mut glyphs = GlyphCache::default();

        for scale in [1.5, 2.] {
            let dom = unsafe {
                crate::dom_new(markup.as_ptr(), markup.len(), [].as_ptr(), 0, SIDE, SIDE, scale)
            };
            assert!(!dom.is_null());
            let field = unsafe { crate::dom_by_id(dom, b"time".as_ptr(), 4) };
            let mut previous: Option<Layer> = None;
            for (tick, value) in ["12:34", "17:22", "9", "109:59"].iter().enumerate() {
                let current = unsafe {
                    crate::dom_set_text(dom, field, value.as_ptr(), value.len());
                    assert_eq!(crate::dom_paint(dom, tick as f64 * 16.), 1);
                    let layer = &(&(*dom).layers)[0];
                    Layer { scene: layer.scene.clone(), backdrop: None, areas: Vec::new() }
                };
                reference.render(&current.scene, &mut expected).unwrap();
                if let Some(old) = &previous {
                    let d = damage::between(old, &current, (SIDE, SIDE), &mut glyphs).unwrap();
                    eprintln!("Patch at {scale}x, frame {tick}: {d:?}");
                    assert!(d.paint_width < SIDE && d.paint_height < SIDE);
                    assert!(d.copy_width < d.paint_width && d.copy_height < d.paint_height);
                    assert!(actual != expected);
                    let clipped = damage::clipped(&current.scene, d, &mut glyphs);
                    patch.resize(d.paint_width, d.paint_height);
                    let mut pixels = vec![0; (d.paint_width * d.paint_height * 4) as usize];
                    patch.render(&clipped, &mut pixels).unwrap();
                    for row in 0..d.copy_height {
                        let offset = (row * SIDE * 4) as usize;
                        let src = (row * d.paint_width * 4) as usize;
                        let n = (d.copy_width * 4) as usize;
                        actual[offset..offset + n].copy_from_slice(&pixels[src..src + n]);
                    }
                    assert!(
                        actual == expected,
                        "different pixels at {scale}x on frame {tick}: {d:?}"
                    );
                } else {
                    actual.copy_from_slice(&expected);
                }
                previous = Some(current);
            }
            unsafe { crate::dom_free(dom) };
        }
    }

    #[test]
    fn changing_a_lower_control_and_its_shadows_preserves_the_full_page() {
        use crate::{backdrop::Layer, cover::GlyphCache, damage};

        let markup = br#"<!doctype html><style>
            body { margin:0; color:white; font:16px monospace }
            div { position:absolute; width:48px; height:48px; border-radius:50% }
            #other { left:8px; top:8px; background:#357 }
            #under { right:36px; bottom:30px; background:#087; filter:blur(2px) }
            #target { right:6px; bottom:8px; background:linear-gradient(#fc4,#ea2);
                      box-shadow:inset 0 1px 1px white,0 3px 5px #17365480 }
            #target.on { background:white; box-shadow:0 0 12px #ffca2399; opacity:.92 }
            </style><div id="other">Top</div><div id="under"></div><div id="target">A</div>"#;
        let mut reference = Renderer::new(SIDE, SIDE);
        let mut sparse = Renderer::new(SIDE, SIDE);
        let mut expected = vec![0; (SIDE * SIDE * 4) as usize];
        let mut actual = expected.clone();
        let mut pixels = expected.clone();
        for scale in [1.5, 2.] {
            let dom = unsafe {
                crate::dom_new(markup.as_ptr(), markup.len(), [].as_ptr(), 0, SIDE, SIDE, scale)
            };
            assert!(!dom.is_null());
            let field = unsafe { crate::dom_by_id(dom, b"target".as_ptr(), 6) };
            let mut last: Option<Layer> = None;
            for (i, name) in ["", "on", ""].into_iter().enumerate() {
                let current = unsafe {
                    crate::dom_set_attribute(
                        dom,
                        field,
                        b"class".as_ptr(),
                        5,
                        name.as_ptr(),
                        name.len(),
                    );
                    assert_eq!(crate::dom_paint(dom, i as f64 * 16.), 1);
                    let layer = &(&(*dom).layers)[0];
                    Layer { scene: layer.scene.clone(), backdrop: None, areas: Vec::new() }
                };
                reference.render(&current.scene, &mut expected).unwrap();
                if let Some(old) = &last {
                    let d = damage::lower(old, &current, (SIDE, SIDE)).unwrap();
                    assert!(d.x > 0 && d.y > 0);
                    assert!(actual != expected);
                    let clipped = damage::clipped(&current.scene, d, &mut GlyphCache::default());
                    assert!(clipped.commands.len() < current.scene.commands.len());
                    sparse.render(&clipped, &mut pixels).unwrap();
                    for y in d.y..d.y + d.copy_height {
                        let start = ((y * SIDE + d.x) * 4) as usize;
                        let end = start + (d.copy_width * 4) as usize;
                        actual[start..end].copy_from_slice(&pixels[start..end]);
                    }
                    assert!(actual == expected, "mismatch at {scale}x, frame {i}: {d:?}");
                } else {
                    actual.copy_from_slice(&expected);
                }
                last = Some(current);
            }
            unsafe { crate::dom_free(dom) };
        }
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
        let paint = |renderer: &mut Renderer, scene: &anyrender::Scene| {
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
