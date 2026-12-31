//! WebGPU quadratic outline buffer contract. One outline table for every face
//! and path, one bake dispatch for new outlines, one draw per changed layer.
use super::Plan;
use anyrender_vello_gpu::wgpu::*;
use std::collections::HashMap;

pub(super) const MAX_CURVES: usize = 32768;
const IDS: usize = 8192;

#[derive(Default)]
struct Atlas {
    ids: HashMap<Vec<u8>, u32>,
    curves: usize,
    bands: usize,
}

pub(super) struct Batch {
    atlas: Atlas,
    bake: ComputePipeline,
    render: RenderPipeline,
    buffers: [Buffer; 5],
    bake_group: BindGroup,
    draw_group: BindGroup,
    paints: usize,
    draws: usize,
    labels: usize,
    transformed: usize,
    paths: usize,
    baked: usize,
}

fn append(bytes: &mut Vec<u8>, data: impl IntoIterator<Item = f32>) {
    for n in data {
        bytes.extend(n.to_ne_bytes());
    }
}

impl Batch {
    pub(super) fn new(device: &Device, wgsl: &'static str) -> Option<Self> {
        let limits = device.limits();
        if limits.max_storage_buffers_per_shader_stage < 4
            || limits.max_storage_buffer_binding_size < (MAX_CURVES * 2 * 16 * 4) as u64
        {
            return None;
        }
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("Outline"),
            source: ShaderSource::Wgsl(wgsl.into()),
        });
        let bake = device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some("Outline bands"),
            layout: None,
            module: &module,
            entry_point: None,
            compilation_options: Default::default(),
            cache: None,
        });
        let render = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("Outline ink"),
            layout: None,
            vertex: VertexState {
                module: &module,
                entry_point: None,
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &module,
                entry_point: None,
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format: TextureFormat::Rgba8Unorm,
                    blend: Some(BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let buffers = [
            MAX_CURVES * 24,
            (MAX_CURVES + IDS) * 16 * 4,
            IDS * 32,
            IDS * 48 + 64,
            IDS * 16,
        ]
        .map(|size| {
            device.create_buffer(&BufferDescriptor {
                label: Some("Outline"),
                size: size as u64,
                usage: BufferUsages::STORAGE | BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        let bind = |layout, slot| {
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("Outline"),
                layout: &layout,
                entries: &[0usize, 1, 2, 3].map(|binding| BindGroupEntry {
                    binding: binding as u32,
                    resource: buffers[if binding == 3 { slot } else { binding }]
                        .as_entire_binding(),
                }),
            })
        };
        let bake_group = bind(bake.get_bind_group_layout(0), 4);
        let draw_group = bind(render.get_bind_group_layout(0), 3);
        Some(Self {
            atlas: Default::default(),
            bake,
            render,
            buffers,
            bake_group,
            draw_group,
            paints: 0,
            draws: 0,
            labels: 0,
            transformed: 0,
            paths: 0,
            baked: 0,
        })
    }

    pub(super) fn draw(
        &mut self,
        plan: &Plan,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        view: &TextureView,
        (w, h): (u32, u32),
    ) {
        self.paints += 1;
        if !plan.items.is_empty() {
            self.encode(plan, queue, encoder, view, w, h);
        }
        if option_env!("HYLO_OUTLINE_STATS").is_some()
            && (self.paints <= 5 || self.paints % 60 == 0)
        {
            log(&format!(
                "paints={} draws={} glyphs={} paths={} baked={} transformed={}",
                self.paints, self.draws, self.labels, self.paths, self.baked, self.transformed
            ));
        }
    }

    fn encode(
        &mut self,
        plan: &Plan,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        view: &TextureView,
        w: u32,
        h: u32,
    ) {
        let atlas = &mut self.atlas;
        let base = atlas.curves;
        let start = atlas.ids.len();
        let mut curves = Vec::new();
        let mut lookup = Vec::new();
        let mut jobs = Vec::new();
        let mut data = Vec::with_capacity(64 + plan.items.len() * 48);
        append(
            &mut data,
            [
                2. / w as f32,
                0.,
                0.,
                0.,
                0.,
                -2. / h as f32,
                0.,
                0.,
                0.,
                0.,
                1.,
                0.,
                -1.,
                1.,
                0.,
                1.,
            ],
        );
        let mut key = Vec::new();
        for it in &plan.items {
            key.clear();
            append(&mut key, it.curves.iter().flatten().copied());
            let id = if let Some(id) = atlas.ids.get(&key) {
                *id
            } else {
                let id = atlas.ids.len() as u32;
                let n = it.curves.len();
                // Count only cache misses. A long paragraph can reference
                // every cached curve many times without needing new space.
                // Nothing is submitted yet. Plan bounds the whole batch to
                // one empty atlas, so at most one restart is possible.
                if atlas.curves + n > MAX_CURVES || atlas.ids.len() == IDS {
                    debug_assert!(start > 0);
                    *atlas = Atlas::default();
                    return self.encode(plan, queue, encoder, view, w, h);
                }
                let mut b = [
                    f32::INFINITY,
                    f32::INFINITY,
                    f32::NEG_INFINITY,
                    f32::NEG_INFINITY,
                ];
                for pair in it.curves.as_flattened().chunks_exact(2) {
                    for j in 0..2 {
                        b[j] = b[j].min(pair[j]);
                        b[j + 2] = b[j + 2].max(pair[j]);
                    }
                }
                let slots = (n + 1) * 16;
                append(&mut lookup, b);
                append(
                    &mut lookup,
                    [
                        atlas.curves as f32,
                        n as f32,
                        atlas.bands as f32,
                        slots as f32,
                    ],
                );
                append(&mut jobs, [id as f32, 0., 0., 0.]);
                curves.extend_from_slice(&key);
                atlas.ids.insert(std::mem::take(&mut key), id);
                atlas.curves += n;
                atlas.bands += slots;
                id
            };
            let [a, b, c, d, x, y] = it.transform.as_coeffs().map(|n| n as f32);
            append(
                &mut data,
                [
                    x,
                    y,
                    id as f32,
                    if it.even_odd { -1. } else { 1. },
                    a,
                    -b,
                    c,
                    -d,
                ],
            );
            append(&mut data, it.color);
        }
        if !jobs.is_empty() {
            queue.write_buffer(&self.buffers[0], (base * 24) as u64, &curves);
            queue.write_buffer(&self.buffers[2], (start * 32) as u64, &lookup);
            queue.write_buffer(&self.buffers[4], 0, &jobs);
            let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor::default());
            pass.set_pipeline(&self.bake);
            pass.set_bind_group(0, &self.bake_group, &[]);
            pass.dispatch_workgroups((jobs.len() / 16) as u32, 1, 1);
            self.baked += jobs.len() / 16;
        }
        queue.write_buffer(&self.buffers[3], 0, &data);
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("Outline ink"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Load,
                    store: StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&self.render);
        pass.set_bind_group(0, &self.draw_group, &[]);
        pass.draw(0..6, 0..plan.items.len() as u32);
        self.draws += 1;
        self.labels += plan.labels;
        self.transformed += plan.transformed;
        self.paths += plan.paths;
    }
}

#[cfg(target_os = "android")]
fn log(line: &str) {
    use std::ffi::{CString, c_char};
    #[link(name = "log")]
    unsafe extern "C" {
        fn __android_log_write(priority: i32, tag: *const c_char, text: *const c_char) -> i32;
    }
    if let Ok(line) = CString::new(line) {
        // SAFETY: the log consumes both NUL-terminated strings synchronously.
        unsafe {
            __android_log_write(4, c"HyloOutline".as_ptr(), line.as_ptr());
        }
    }
}
#[cfg(not(target_os = "android"))]
fn log(line: &str) {
    eprintln!("HyloOutline {line}");
}
