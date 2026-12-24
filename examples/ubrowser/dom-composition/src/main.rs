use std::{fs::File, path::Path};

use anyrender::{
    AntiAliasing, ImageRenderer, PaintRef, PaintScene, RenderContext, ResourceId, Scene,
};
use anyrender_vello::VelloImageRenderer;
use blitz_dom::{DocumentConfig, NodeId, Widget, node::ComputedStyles, qual_name};
use blitz_html::HtmlDocument;
use blitz_paint::paint_scene;
use blitz_traits::shell::{ColorScheme, Viewport};
use peniko::{
    Fill, ImageBrush, ImageSampler,
    kurbo::{Affine, Rect},
};
use wgpu_context::DeviceHandle;

/// Paint a real GPU texture into the canvas's content box using Blitz's widget hook.
/// This test pattern stands in for the game's offscreen render target.
#[derive(Default)]
struct CanvasTexture {
    gpu: Option<DeviceHandle>,
    target: Option<(wgpu::Texture, ResourceId)>,
}

impl Widget for CanvasTexture {
    fn can_create_surfaces(&mut self, render_context: &mut dyn RenderContext) {
        let handle = render_context
            .renderer_specific_context()
            .expect("GPU compositor");
        let gpu = *handle
            .downcast::<DeviceHandle>()
            .expect("wgpu device and queue");
        eprintln!(
            "Composition adapter: {} ({:?})",
            gpu.adapter.get_info().name,
            gpu.adapter.get_info().backend
        );
        self.gpu = Some(gpu);
    }

    fn paint(
        &mut self,
        ctx: &mut dyn RenderContext,
        _: &ComputedStyles,
        width: u32,
        height: u32,
        _: f64,
    ) -> Scene {
        let gpu = self
            .gpu
            .as_ref()
            .expect("canvas attached to GPU compositor");
        if let Some((texture, id)) = &self.target {
            if texture.width() != width || texture.height() != height {
                ctx.unregister_resource(*id);
                self.target = None;
            }
        }
        let (texture, id) = self.target.get_or_insert_with(|| {
            let texture = gpu.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("test game canvas"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let id = ctx
                .try_register_custom_resource(Box::new(texture.clone()))
                .expect("register GPU canvas texture");
            (texture, id)
        });
        let view = texture.create_view(&Default::default());
        let mut encoder = gpu.device.create_command_encoder(&Default::default());
        drop(encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("clear game canvas"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::RED),
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        }));
        gpu.queue.submit([encoder.finish()]);
        let mut scene = Scene::new();
        scene.fill(
            Fill::NonZero,
            Affine::IDENTITY,
            PaintRef::Resource(ImageBrush {
                image: *id,
                sampler: ImageSampler::default(),
            }),
            None,
            &Rect::new(0., 0., f64::from(width), f64::from(height)),
            AntiAliasing::Enabled,
        );
        scene
    }
}

fn rect(doc: &HtmlDocument, id: NodeId) -> [f64; 4] {
    let bounds = doc.get_client_bounding_rect(id).expect("laid out element");
    [bounds.x, bounds.y, bounds.width, bounds.height]
}

fn render(
    doc: &mut HtmlDocument,
    renderer: &mut VelloImageRenderer,
    width: u32,
    height: u32,
) -> Vec<u8> {
    renderer.resize(width, height);
    let mut pixels = Vec::new();
    renderer.render_to_vec(
        |scene| paint_scene(scene, doc, 1.0, width, height, 0, 0),
        &mut pixels,
    );
    pixels
}

fn pixel(pixels: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    pixels[(y * width + x) * 4..][..4].try_into().unwrap()
}

fn save_png(
    path: &Path,
    width: u32,
    height: u32,
    pixels: &[u8],
) -> Result<(), Box<dyn std::error::Error>> {
    let mut encoder = png::Encoder::new(File::create(path)?, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header()?.write_image_data(pixels)?;
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let input = args
        .next()
        .ok_or("usage: hylo-dom-composition-proof index.html [output-dir]")?;
    let output = args.next().map(std::path::PathBuf::from);
    let html = std::fs::read_to_string(input)?;
    let mut doc = HtmlDocument::from_html(
        &html,
        DocumentConfig {
            viewport: Some(Viewport::new(320, 200, 1.0, ColorScheme::Light)),
            ..Default::default()
        },
    );
    let canvas = doc.query_selector("canvas").unwrap().unwrap();
    let container = doc.query_selector("section").unwrap().unwrap();
    let button = doc.query_selector("button").unwrap().unwrap();
    let score = doc.get_element_by_id("score").unwrap();
    let score_text = doc.get_node(score).unwrap().children[0];
    doc.mutate()
        .set_custom_widget(canvas, Box::<CanvasTexture>::default());
    doc.resolve_at_time_origin();
    assert_eq!(rect(&doc, canvas), [16., 16., 196., 128.]);
    assert_eq!(rect(&doc, button), [28., 28., 80., 32.]);
    assert_eq!(doc.element_from_point(20., 20.), Some(canvas));
    assert_eq!(doc.element_from_point(32., 32.), Some(button));
    assert!(doc.set_focus_to(button));
    assert_eq!(doc.get_focussed_node_id(), Some(button));

    let mut renderer = VelloImageRenderer::new(320, 200);
    let initial = render(&mut doc, &mut renderer, 320, 200);
    assert_eq!(pixel(&initial, 320, 20, 20), [255, 0, 0, 255]);
    assert_eq!(pixel(&initial, 320, 32, 32), [0, 255, 0, 255]);
    assert_eq!(pixel(&initial, 320, 214, 20), [0, 0, 255, 255]);
    assert!(
        (34..55).any(|y| (33..103).any(|x| pixel(&initial, 320, x, y)[1] < 150)),
        "button label is painted"
    );
    assert!(
        (17..40).any(|y| (224..300).any(|x| pixel(&initial, 320, x, y)[0] > 150)),
        "score text is painted"
    );
    if let Some(output) = &output {
        std::fs::create_dir_all(output)?;
        save_png(&output.join("initial.png"), 320, 200, &initial)?;
    }

    {
        let mut mutation = doc.mutate();
        mutation.set_node_text(score_text, "Score: 7");
        mutation.set_attribute(container, qual_name!("class"), "playing");
    }
    doc.set_viewport(Viewport::new(832, 400, 2.0, ColorScheme::Light));
    doc.resolve_at_time_origin();
    assert_eq!(doc.get_node(score).unwrap().text_content(), "Score: 7");
    assert_eq!(rect(&doc, canvas), [16., 16., 292., 128.]);
    assert_eq!(doc.element_from_point(32., 32.), Some(canvas));
    let resized = render(&mut doc, &mut renderer, 832, 400);
    assert_eq!(pixel(&resized, 832, 64, 64), [255, 0, 0, 255]);
    assert_eq!(pixel(&resized, 832, 620, 40), [0, 0, 255, 255]);
    if let Some(output) = &output {
        save_png(&output.join("resized.png"), 832, 400, &resized)?;
    }
    println!(
        "Canvas: 196x128 to 292x128 CSS pixels. GPU compositing, button focus, hit testing, text and class mutation, and 2x resize passed."
    );
    Ok(())
}
