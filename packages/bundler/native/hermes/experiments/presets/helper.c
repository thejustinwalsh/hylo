// Two calls that need callbacks and structs by value. wgpu-bun has a shim for them.
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <webgpu.h>
#include <wgpu.h>

static void ready(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message,
                  void *result, void *done) {
  if (status != WGPURequestDeviceStatus_Success)
    printf("device: %.*s\n", (int)message.length, message.data);
  *(WGPUDevice *)result = device;
  *(bool *)done = true;
}
static void failed(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message,
                   void *unused, void *also) {
  (void)device, (void)unused, (void)also;
  printf("FAILED WebGPU error %d: %.*s\n", type, (int)message.length, message.data);
}
WGPUDevice hylo_request_device(WGPUInstance instance, WGPUAdapter adapter) {
  WGPUDevice device = NULL;
  bool done = false;
  WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
  descriptor.uncapturedErrorCallbackInfo.callback = failed;
  WGPURequestDeviceCallbackInfo callback = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
  callback.mode = WGPUCallbackMode_AllowProcessEvents;
  callback.callback = ready;
  callback.userdata1 = &device;
  callback.userdata2 = &done;
  wgpuAdapterRequestDevice(adapter, &descriptor, callback);
  while (!done) wgpuInstanceProcessEvents(instance);
  return device;
}

// macOS gives no frames to a hidden window, so an off-screen run draws to this.
WGPUTexture hylo_offscreen_texture(WGPUDevice device, uint32_t width, uint32_t height, uint32_t format) {
  WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
  descriptor.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
  descriptor.size = (WGPUExtent3D){width, height, 1};
  descriptor.format = format == 1 ? WGPUTextureFormat_BGRA8Unorm : WGPUTextureFormat_RGBA8Unorm;
  return wgpuDeviceCreateTexture(device, &descriptor);
}

static void mapped(WGPUMapAsyncStatus status, WGPUStringView message, void *result, void *unused) {
  (void)message, (void)unused;
  *(bool *)result = status == WGPUMapAsyncStatus_Success;
}
// The first pixel of a surface texture, as red, green, blue and alpha.
int32_t hylo_read_pixel(WGPUDevice device, WGPUTexture texture, uint8_t *rgba) {
  WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;
  descriptor.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
  descriptor.size = 256;
  WGPUBuffer buffer = wgpuDeviceCreateBuffer(device, &descriptor);
  WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device, NULL);
  WGPUTexelCopyTextureInfo from = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
  from.texture = texture;
  WGPUTexelCopyBufferInfo to = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
  to.buffer = buffer;
  to.layout.bytesPerRow = 256;
  to.layout.rowsPerImage = 1;
  WGPUExtent3D size = {1, 1, 1};
  wgpuCommandEncoderCopyTextureToBuffer(encoder, &from, &to, &size);
  WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  WGPUQueue queue = wgpuDeviceGetQueue(device);
  wgpuQueueSubmit(queue, 1, &commands);
  bool ok = false;
  WGPUBufferMapCallbackInfo callback = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
  callback.mode = WGPUCallbackMode_AllowProcessEvents;
  callback.callback = mapped;
  callback.userdata1 = &ok;
  wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, 256, callback);
  wgpuDevicePoll(device, true, NULL);
  if (ok) {
    memcpy(rgba, wgpuBufferGetConstMappedRange(buffer, 0, 4), 4);
    if (wgpuTextureGetFormat(texture) == WGPUTextureFormat_BGRA8Unorm) {
      uint8_t blue = rgba[0];
      rgba[0] = rgba[2];
      rgba[2] = blue;
    }
  }
  wgpuBufferRelease(buffer);
  wgpuCommandBufferRelease(commands);
  wgpuCommandEncoderRelease(encoder);
  wgpuQueueRelease(queue);
  return ok;
}
