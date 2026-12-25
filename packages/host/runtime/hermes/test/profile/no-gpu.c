// webgpu.h for a program that only measures the processor's work before WebGPU: every call
// returns at once, and nothing is drawn. HYLO_NO_GPU=1 in app.sh links it in place of wgpu-native.
// The Android emulator sends each Vulkan call to the computer, which hides everything else.
#include <stdlib.h>
#include <string.h>
#include <webgpu.h>
#include <wgpu.h>

static int thing;
#define THING ((void *)&thing)
struct WGPUTextureImpl { uint32_t width, height, layers, mips, samples; WGPUTextureFormat format; WGPUTextureDimension dimension; WGPUTextureUsage usage; };
struct WGPUBufferImpl { uint64_t size; WGPUBufferUsage usage; void *memory; int references; };

WGPUTexture wgpuDeviceCreateTexture(WGPUDevice device, const WGPUTextureDescriptor *d) {
  WGPUTexture texture = malloc(sizeof *texture);
  *texture = (struct WGPUTextureImpl){d->size.width, d->size.height, d->size.depthOrArrayLayers, d->mipLevelCount,
                                      d->sampleCount, d->format, d->dimension, d->usage};
  return texture;
}
uint32_t wgpuTextureGetWidth(WGPUTexture t) { return t->width; }
uint32_t wgpuTextureGetHeight(WGPUTexture t) { return t->height; }
uint32_t wgpuTextureGetDepthOrArrayLayers(WGPUTexture t) { return t->layers; }
uint32_t wgpuTextureGetMipLevelCount(WGPUTexture t) { return t->mips; }
uint32_t wgpuTextureGetSampleCount(WGPUTexture t) { return t->samples; }
WGPUTextureFormat wgpuTextureGetFormat(WGPUTexture t) { return t->format; }
WGPUTextureDimension wgpuTextureGetDimension(WGPUTexture t) { return t->dimension; }
WGPUTextureUsage wgpuTextureGetUsage(WGPUTexture t) { return t->usage; }
void wgpuTextureRelease(WGPUTexture t) { free(t); }

WGPUBuffer wgpuDeviceCreateBuffer(WGPUDevice device, const WGPUBufferDescriptor *d) {
  WGPUBuffer buffer = malloc(sizeof *buffer);
  *buffer = (struct WGPUBufferImpl){d->size, d->usage, NULL, 1};
  return buffer;
}
uint64_t wgpuBufferGetSize(WGPUBuffer b) { return b->size; }
WGPUBufferUsage wgpuBufferGetUsage(WGPUBuffer b) { return b->usage; }
void *wgpuBufferGetMappedRange(WGPUBuffer b, size_t offset, size_t size) {
  if (!b->memory) b->memory = calloc(1, b->size + 16);
  return (char *)b->memory + offset;
}
const void *wgpuBufferGetConstMappedRange(WGPUBuffer b, size_t offset, size_t size) {
  return wgpuBufferGetMappedRange(b, offset, size);
}
void wgpuBufferUnmap(WGPUBuffer b) { free(b->memory); b->memory = NULL; }
void wgpuBufferAddRef(WGPUBuffer b) { b->references++; }
void wgpuBufferRelease(WGPUBuffer b) {
  if (--b->references) return;
  free(b->memory);
  free(b);
}
void wgpuQueueWriteBuffer(WGPUQueue q, WGPUBuffer b, uint64_t offset, const void *data, size_t size) {
  // wgpu copies the bytes at once, and that is the caller's cost.
  static char staging[1 << 20];
  memcpy(staging, data, size < sizeof staging ? size : sizeof staging);
  __asm__ volatile("" : : "r"(staging) : "memory");
}

static const WGPUStringView none = {"", 0};
static const WGPUFeatureName features[] = {WGPUFeatureName_Depth32FloatStencil8, WGPUFeatureName_TextureCompressionETC2,
  WGPUFeatureName_TextureCompressionASTC, WGPUFeatureName_IndirectFirstInstance, WGPUFeatureName_ShaderF16,
  WGPUFeatureName_RG11B10UfloatRenderable, WGPUFeatureName_Float32Filterable, WGPUFeatureName_Float32Blendable};
static void all(WGPUSupportedFeatures *out) { out->featureCount = sizeof features / sizeof *features; out->features = features; }
void wgpuAdapterGetFeatures(WGPUAdapter a, WGPUSupportedFeatures *out) { all(out); }
void wgpuDeviceGetFeatures(WGPUDevice d, WGPUSupportedFeatures *out) { all(out); }
static WGPUBool has(WGPUFeatureName name) {
  for (size_t i = 0; i < sizeof features / sizeof *features; i++) if (features[i] == name) return 1;
  return 0;
}
WGPUBool wgpuAdapterHasFeature(WGPUAdapter a, WGPUFeatureName name) { return has(name); }
WGPUBool wgpuDeviceHasFeature(WGPUDevice d, WGPUFeatureName name) { return has(name); }
static WGPUStatus limits(WGPULimits *out) {
  *out = (WGPULimits){out->nextInChain, 16384, 16384, 2048, 2048, 8, 24, 1000, 8, 4, 16, 16, 8, 4, 12, 65536, 134217728,
                      256, 256, 8, 1073741824, 16, 2048, 16, 8, 32, 32768, 1024, 1024, 1024, 1024, 65535, 0};
  return WGPUStatus_Success;
}
WGPUStatus wgpuAdapterGetLimits(WGPUAdapter a, WGPULimits *out) { return limits(out); }
WGPUStatus wgpuDeviceGetLimits(WGPUDevice d, WGPULimits *out) { return limits(out); }
WGPUStatus wgpuAdapterGetInfo(WGPUAdapter a, WGPUAdapterInfo *out) {
  *out = (WGPUAdapterInfo){out->nextInChain, none, none, {"no GPU", 6}, none, WGPUBackendType_Null, WGPUAdapterType_CPU, 0, 0, 4, 64};
  return WGPUStatus_Success;
}
WGPUStatus wgpuSurfaceGetCapabilities(WGPUSurface s, WGPUAdapter a, WGPUSurfaceCapabilities *out) {
  static const WGPUTextureFormat formats[] = {WGPUTextureFormat_BGRA8Unorm};
  static const WGPUPresentMode modes[] = {WGPUPresentMode_Fifo};
  static const WGPUCompositeAlphaMode alpha[] = {WGPUCompositeAlphaMode_Opaque};
  *out = (WGPUSurfaceCapabilities){out->nextInChain, 31, 1, formats, 1, modes, 1, alpha};
  return WGPUStatus_Success;
}
static struct WGPUTextureImpl screen = {1080, 2400, 1, 1, 1, WGPUTextureFormat_BGRA8Unorm, WGPUTextureDimension_2D, 31};
void wgpuSurfaceConfigure(WGPUSurface s, const WGPUSurfaceConfiguration *c) {
  screen.width = c->width, screen.height = c->height, screen.format = c->format, screen.usage = c->usage;
}
void wgpuSurfaceGetCurrentTexture(WGPUSurface s, WGPUSurfaceTexture *out) {
  WGPUTexture texture = malloc(sizeof *texture);
  *texture = screen;
  out->texture = texture;
  out->status = WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal;
}

WGPUFuture wgpuInstanceRequestAdapter(WGPUInstance i, const WGPURequestAdapterOptions *o, WGPURequestAdapterCallbackInfo c) {
  c.callback(WGPURequestAdapterStatus_Success, THING, none, c.userdata1, c.userdata2);
  return (WGPUFuture){1};
}
WGPUFuture wgpuAdapterRequestDevice(WGPUAdapter a, const WGPUDeviceDescriptor *d, WGPURequestDeviceCallbackInfo c) {
  c.callback(WGPURequestDeviceStatus_Success, THING, none, c.userdata1, c.userdata2);
  return (WGPUFuture){1};
}
WGPUFuture wgpuBufferMapAsync(WGPUBuffer b, WGPUMapMode m, size_t o, size_t s, WGPUBufferMapCallbackInfo c) {
  c.callback(WGPUMapAsyncStatus_Success, none, c.userdata1, c.userdata2);
  return (WGPUFuture){1};
}
WGPUFuture wgpuDevicePopErrorScope(WGPUDevice d, WGPUPopErrorScopeCallbackInfo c) {
  c.callback(WGPUPopErrorScopeStatus_Success, WGPUErrorType_NoError, none, c.userdata1, c.userdata2);
  return (WGPUFuture){1};
}
WGPUFuture wgpuQueueOnSubmittedWorkDone(WGPUQueue q, WGPUQueueWorkDoneCallbackInfo c) {
  c.callback(WGPUQueueWorkDoneStatus_Success, none, c.userdata1, c.userdata2);
  return (WGPUFuture){1};
}
