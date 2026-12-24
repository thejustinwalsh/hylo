//! Renders a scene with Vello GPU. Unlike the compute backend it applies
//! filter layers, which blurs and soft text shadows need.
//!
//! A `Painter` draws to a texture on any device. A `Renderer` has a device of
//! its own and copies the picture to the caller's memory.

use anyrender_vello_gpu::{
    ExternalTextures, ImageCache, ImageManager, VelloGpuScenePainter,
    wgpu::{CommandEncoderDescriptor, TextureFormat, TextureUsages, TextureView},
};
use vello_gpu::{
    RenderOptions, RenderSettings, RenderSize, RenderTarget, RenderTargetConfig, Resources, Scene,
};
use wgpu_context::{BufferRenderer, BufferRendererConfig, DeviceHandle, WGPUContext};

pub struct Painter {
    gpu: DeviceHandle,
    size: (u32, u32),
    depth: TextureView,
    vello: vello_gpu::Renderer,
    resources: Resources,
    scene: Scene,
    images: ImageCache,
    textures: ExternalTextures,
}

fn render_size(width: u32, height: u32) -> RenderSize {
    RenderSize { width: width as u16, height: height as u16 }
}

impl Painter {
    pub fn new(gpu: DeviceHandle, width: u32, height: u32) -> Self {
        let settings = RenderSettings::default();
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
        let limit = gpu.device.limits().max_texture_dimension_2d.min(u32::from(u16::MAX));
        images.set_max_image_size((limit as u16, limit as u16));
        let size = (width, height);
        Self { gpu, size, depth, vello, resources, scene, images, textures: Default::default() }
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

    /// Replace the premultiplied RGBA of `view`, which has the painter's size,
    /// with what `draw` paints.
    pub fn paint(&mut self, view: &TextureView, draw: impl FnOnce(&mut VelloGpuScenePainter<'_>)) {
        let (device, queue) = (&self.gpu.device, &self.gpu.queue);
        let images = ImageManager::new(
            &mut self.resources,
            device,
            queue,
            &mut self.images,
            &mut self.textures,
        );
        draw(&mut VelloGpuScenePainter::new(&mut self.scene, images, &self.gpu));
        let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor::default());
        self.vello
            .render(
                &self.scene,
                &mut self.resources,
                &mut encoder,
                RenderTarget { view, depth_view: Some(&self.depth) },
                self.textures.bindings(),
                RenderOptions::default(),
            )
            .expect("failed to render the document");
        ImageManager::new(
            &mut self.resources,
            device,
            queue,
            &mut self.images,
            &mut self.textures,
        )
        .finish_frame();
        queue.submit([encoder.finish()]);
        self.scene.reset();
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

    /// Write premultiplied RGBA for what `draw` paints.
    pub fn render(&mut self, draw: impl FnOnce(&mut VelloGpuScenePainter<'_>), out: &mut [u8]) {
        self.painter.paint(&self.target.target_texture_view(), draw);
        self.target.copy_texture_to_buffer(out);
    }
}
