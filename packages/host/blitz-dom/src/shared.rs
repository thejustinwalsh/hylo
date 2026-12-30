//! Paints a document on the game's own GPU device, into textures that the host
//! made with wgpu-native. The picture never leaves the GPU.
//!
//! Only the crate in ../../one-wgpu has this module. There, wgpu-native and
//! Blitz are in one library with one wgpu-core.

use std::sync::{
    Arc, Mutex, Weak,
    atomic::{AtomicBool, Ordering},
};

use anyrender_vello_gpu::wgpu::{
    Device, Extent3d, Texture, TextureDescriptor, TextureDimension, TextureFormat, TextureUsages,
    TextureViewDescriptor,
};
use wgpu_context::DeviceHandle;
use wgpu_native::{WGPUDeviceImpl, WGPUQuerySetImpl, WGPUTextureImpl};

use crate::{
    Dom,
    backdrop::{Backdrop, Layer},
    damage,
    net::Net,
    renderer::Painter,
    worker::PaintWorker,
};

/// Only a successful draw can be used as the base for a later partial update.
/// A weak reference distinguishes texture replacement even at the same size.
pub(crate) struct Shared {
    gpu: DeviceHandle,
    failed: Arc<AtomicBool>,
    painter: Option<Painter>,
    worker: Option<PaintWorker>,
    revision: u64,
    target: Weak<WGPUTextureImpl>,
    damage: Option<(damage::Damage, anyrender::Scene)>,
    scratch: Option<Texture>,
    glyphs: crate::cover::GlyphCache,
}

impl Shared {
    fn new(gpu: DeviceHandle, failed: Arc<AtomicBool>) -> Self {
        Self {
            gpu,
            failed,
            painter: None,
            worker: None,
            revision: 0,
            target: Weak::new(),
            damage: None,
            scratch: None,
            glyphs: Default::default(),
        }
    }

    pub fn invalidate(&mut self) {
        self.target = Weak::new();
        self.damage = None;
        self.scratch = None;
        self.revision = self.revision.wrapping_add(1);
        self.collect(false);
    }

    /// A canvas may prepare a candidate before the page finishes drawing.
    /// A later mutation records a new revision and abandons the old replay.
    pub fn prepare(
        &mut self,
        old: &[Layer],
        new: &[Layer],
        committed: bool,
        changed: &[bool],
        size: (u32, u32),
        net: &mut Net,
    ) {
        self.revision = self.revision.wrapping_add(1);
        self.collect(false);
        self.damage = None;
        let ([before], [layer]) = (old, new) else {
            self.target = Weak::new();
            self.scratch = None;
            return;
        };
        if !committed || layer.areas.is_empty() || layer.backdrop.is_some() {
            self.target = Weak::new();
            return;
        }
        if changed == [false] {
            return;
        }
        if self.target.strong_count() == 0 || net.rests(0) {
            return;
        }
        if self.painter.as_ref().is_none_or(|p| p.fitted) {
            return;
        }
        self.damage = net
            .catch(|| {
                let region = damage::between(before, layer, size, &mut self.glyphs)
                    .or_else(|| damage::lower(before, layer, size))?;
                Some((region, damage::clipped(&layer.scene, region, &mut self.glyphs)))
            })
            .flatten();
        // For a complete paint, transferring all commands and waiting for
        // replay can cost more than the work it overlaps. Keep it local.
        if let Some((region, scene)) = &self.damage {
            if net
                .catch(|| {
                    if self.worker.is_none() {
                        self.worker = PaintWorker::new().ok();
                    }
                    if let Some(worker) = &mut self.worker {
                        if let Some(painter) = &mut self.painter {
                            painter.resize(region.paint_width, region.paint_height);
                        }
                        worker.try_prepare(self.revision, &mut self.painter, scene);
                    }
                })
                .is_none()
            {
                self.worker = None;
                self.painter = None;
            }
        }
    }

    /// Work and input are from the same frame. Only the page thread submits
    /// commands, including the renderer's internal glyph atlas uploads.
    fn collect(&mut self, accept: bool) -> bool {
        // Abandoned work must never stall layout or replace a newer painter.
        let Some(job) = self.worker.as_mut().and_then(|worker| {
            if accept && self.painter.is_none() { worker.finish() } else { worker.take_ready() }
        }) else {
            return false;
        };
        if !job.prepared || self.painter.is_some() {
            return false;
        }
        let use_job = accept && job.revision == self.revision;
        let mut painter = job.painter;
        if !use_job {
            painter.discard_replay();
        }
        self.painter = Some(painter);
        use_job
    }
}

/// Another reference to an object behind a C handle.
///
/// # Safety
/// `handle` must be a live wgpu-native handle of this library.
unsafe fn retain<T>(handle: *const T) -> Arc<T> {
    // SAFETY: wgpu-native makes each handle with `Arc::into_raw`.
    unsafe {
        Arc::increment_strong_count(handle);
        Arc::from_raw(handle)
    }
}

/// Paint this document on `device` from now on.
///
/// # Safety
/// `dom` must be live, and `device` a live `WGPUDevice` of this library.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_share_device(dom: *mut Dom, device: *const WGPUDeviceImpl) {
    let (dom, owner) = unsafe { (&mut *dom, retain(device)) };
    let (global, adapter, device, queue) = owner.core();
    // SAFETY: the ids stay valid while `owner` lives, and the wrappers hold it.
    let (instance, adapter, device, queue) =
        unsafe { Device::from_core_shared(global, adapter, device, queue, owner) };
    // The game can destroy its device. Report what fails then, and carry on.
    // Such as a window that is wider than the device allows. It fails in every frame.
    let failed = Arc::new(AtomicBool::new(false));
    let signal = failed.clone();
    let last = Mutex::new(String::new());
    device.on_uncaptured_error(Arc::new(move |error| {
        signal.store(true, Ordering::Release);
        let error = error.to_string();
        let mut last = last.lock().unwrap();
        if *last != error {
            eprintln!("The document was not painted: {error}");
            *last = error;
        }
    }));
    let handle = DeviceHandle { instance, adapter, device, queue };
    dom.shared = Some(Shared::new(handle, failed));
    dom.changed.fill(true);
}

/// Like `dom_layer`, but paint the layer into `texture` if it changed. The
/// texture needs the format rgba8unorm, the size of the document and the usage
/// RENDER_ATTACHMENT. Keep the layer's contents intact between calls. If COPY_DST
/// is set, a changed layer may update only part of the texture. Without a
/// texture, only `backdrop` gets its value.
///
/// # Safety
/// See `dom_share_device`. `backdrop` must have space for one `Backdrop`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_layer_texture(
    dom: *mut Dom,
    index: u32,
    backdrop: *mut Backdrop,
    texture: *const WGPUTextureImpl,
) -> bool {
    let dom = unsafe { &mut *dom };
    let index = index as usize;
    let Some(layer) = dom.layers.get(index) else { return false };
    unsafe { *backdrop = layer.backdrop.unwrap_or(Backdrop::NONE) };
    if texture.is_null() {
        return false;
    }
    let owner = unsafe { retain(texture) };
    let (id, size, format) = owner.core();
    let fits = (size.width, size.height) == dom.size && format == Some(TextureFormat::Rgba8Unorm);
    let Some(shared) = &mut dom.shared else { return false };
    // Submission may have failed validation after the previous call returned.
    if shared.failed.swap(false, Ordering::AcqRel) {
        shared.invalidate();
        dom.changed.fill(true);
    }
    let single = dom.layers.len() == 1;
    let same = single && std::ptr::eq(shared.target.as_ptr(), texture);
    if !fits || dom.net.rests(index) || (!dom.changed[index] && (same || !single)) {
        return false;
    }
    let previous = Arc::downgrade(&owner);
    // SAFETY: this is the live handle we just retained. External callers may
    // supply render-only textures, which still accept a complete paint.
    let can_copy = unsafe { wgpu_native::wgpuTextureGetUsage(texture) }
        & wgpu_native::native::WGPUTextureUsage_CopyDst
        != 0;
    let mut usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING;
    if can_copy {
        usage |= TextureUsages::COPY_DST;
    }
    let description = TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Rgba8Unorm,
        usage,
        view_formats: &[],
    };
    let damage = shared.damage.take();
    let patch = damage.as_ref().filter(|_| same && can_copy && dom.changed[index]);
    let prepared = shared.collect(patch.is_some());
    let Shared { gpu, painter, scratch, .. } = shared;
    // SAFETY: as for the device.
    let target = unsafe { gpu.device.texture_from_core_shared(id, &description, owner) };
    let (width, height) = dom.size;
    let mut painted = false;
    if let Some((damage, scene)) = patch {
        // Render in the original coordinate system, including a guard band.
        // Commit only the damaged region after the whole patch succeeded.
        painted = dom
            .net
            .catch(|| {
                let Some(painter) = painter.as_mut() else { return false };
                let extent =
                    Extent3d { width: damage.paint_width, height: damage.paint_height, ..size };
                if scratch.as_ref().is_none_or(|tex| tex.size() != extent) {
                    *scratch = Some(gpu.device.create_texture(&TextureDescriptor {
                        size: extent,
                        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
                        ..description.clone()
                    }));
                }
                let temp = scratch.as_ref().unwrap();
                let view = temp.create_view(&TextureViewDescriptor::default());
                if !prepared {
                    painter.resize(extent.width, extent.height);
                }
                // Keep the scratch draw and its dependent copy in the same
                // submission. A failed render never encodes or submits the copy.
                painter
                    .paint_patch(&view, scene, prepared, |encoder| {
                        let mut from = temp.as_image_copy();
                        let mut to = target.as_image_copy();
                        from.origin.x = damage.x;
                        from.origin.y = damage.y;
                        to.origin = from.origin;
                        encoder.copy_texture_to_texture(
                            from,
                            to,
                            Extent3d {
                                width: damage.copy_width,
                                height: damage.copy_height,
                                ..extent
                            },
                        );
                    })
                    .is_ok()
            })
            .unwrap_or(false);
        if !painted {
            *painter = None;
            *scratch = None;
        }
    }
    if !painted {
        let view = target.create_view(&TextureViewDescriptor::default());
        let renew = || Painter::new(gpu.clone(), width, height);
        painted = dom.net.paint(index, painter, renew, |painter| {
            painter.resize(width, height);
            painter.paint(&view, &layer.scene)
        });
    }
    dom.changed[index] = !painted;
    if single {
        shared.target = if painted { previous } else { Weak::new() };
    }
    painted
}

/// Have the render passes of the painters write their times to the timestamp
/// queries `first..end` of `set`, two for each pass. Null stops that. Returns the
/// first query that no pass has used since the last call.
///
/// # Safety
/// `set` must be null or a live `WGPUQuerySet` of the painters' device with those
/// queries, and must live until the next call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dom_time_passes(
    set: *const WGPUQuerySetImpl,
    first: u32,
    end: u32,
) -> u32 {
    // SAFETY: the caller keeps the set alive.
    unsafe {
        let set = set.as_ref().map(|set| (set.core(), first..end));
        Device::time_passes(set).unwrap_or(0)
    }
}
