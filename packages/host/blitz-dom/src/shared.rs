//! Paints a document on the game's own GPU device, into textures that the host
//! made with wgpu-native. The picture never leaves the GPU.
//!
//! Only the crate in ../../one-wgpu has this module. There, wgpu-native and
//! Blitz are in one library with one wgpu-core.

use std::sync::{Arc, Mutex};

use anyrender_vello_gpu::wgpu::{
    Device, TextureDescriptor, TextureDimension, TextureFormat, TextureUsages,
    TextureViewDescriptor,
};
use wgpu_context::DeviceHandle;
use wgpu_native::{WGPUDeviceImpl, WGPUQuerySetImpl, WGPUTextureImpl};

use crate::{Dom, backdrop::Backdrop, renderer::Painter};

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
    let last = Mutex::new(String::new());
    device.on_uncaptured_error(Arc::new(move |error| {
        let error = error.to_string();
        let mut last = last.lock().unwrap();
        if *last != error {
            eprintln!("The document was not painted: {error}");
            *last = error;
        }
    }));
    let handle = DeviceHandle { instance, adapter, device, queue };
    dom.shared = Some((handle, None));
    dom.changed.fill(true);
}

/// Like `dom_layer`, but paint the layer into `texture` if it changed. The
/// texture needs the format rgba8unorm, the size of the document and the usage
/// RENDER_ATTACHMENT. Without a texture, only `backdrop` gets its value.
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
    let Some((gpu, painter)) = &mut dom.shared else { return false };
    if !dom.changed[index] || !fits || dom.net.rests(index) {
        return false;
    }
    dom.changed[index] = false;
    let description = TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Rgba8Unorm,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    };
    // SAFETY: as for the device.
    let target = unsafe { gpu.device.texture_from_core_shared(id, &description, owner) };
    let view = target.create_view(&TextureViewDescriptor::default());
    let (width, height) = dom.size;
    let renew = || Painter::new(gpu.clone(), width, height);
    dom.net.paint(index, painter, renew, |painter| {
        painter.resize(width, height);
        painter.paint(&view, &layer.scene)
    })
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
