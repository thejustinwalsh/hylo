// The functions that wgpu-bun 29 has in a Rust library of its own, for a
// wgpu-native that the app links. They take a struct's address where webgpu.h
// takes the struct, and give a callback's message as two arguments. wgpu-bun
// checks the versions and the sizes when it starts.
#include <stdio.h>
#include <string.h>
#include <webgpu.h>
#include "gpu-queue.h"
#include "gpu-packets.h"

void hylo_buffer_map(WGPUBuffer);

enum { SHIM_ABI = 3, WGPU_GENERATION = 29 };

uint32_t wgpu_bun_shim_abi_version(void) { return SHIM_ABI; }
uint32_t wgpu_bun_shim_target_generation(void) { return WGPU_GENERATION; }
uint64_t wgpu_bun_shim_sizeof(uint32_t type) {
  switch (type) {
    case 0: return sizeof(WGPUStringView);
    case 1: return sizeof(WGPURequestAdapterCallbackInfo);
    case 2: return sizeof(WGPUAdapterInfo);
    case 3: return sizeof(WGPUSupportedFeatures);
    case 4: return sizeof(WGPUFuture);
    default: return 0;
  }
}
// The linker opened the library already.
int32_t wgpu_bun_shim_open(const char *path, uint64_t length) {
  (void)path, (void)length;
  return 0;
}
int32_t wgpu_bun_shim_is_open(void) { return 1; }
static char last_error[96];
uint64_t wgpu_bun_shim_last_error(char *out, uint64_t capacity) {
  uint64_t length = strlen(last_error);
  if (length > capacity) length = capacity;
  memcpy(out, last_error, length);
  return length;
}

uint64_t wgpu_bun_shim_instance_request_adapter(WGPUInstance instance,
    const WGPURequestAdapterOptions *options, const WGPURequestAdapterCallbackInfo *info) {
  return wgpuInstanceRequestAdapter(instance, options, *info).id;
}
uint64_t wgpu_bun_shim_adapter_request_device(WGPUAdapter adapter,
    const WGPUDeviceDescriptor *descriptor, const WGPURequestDeviceCallbackInfo *info) {
  return wgpuAdapterRequestDevice(adapter, descriptor, *info).id;
}
uint64_t wgpu_bun_shim_buffer_map_async(WGPUBuffer buffer, uint64_t mode, uint64_t offset,
    uint64_t size, const WGPUBufferMapCallbackInfo *info) {
  hylo_buffer_map(buffer);
  return wgpuBufferMapAsync(buffer, mode, offset, size, *info).id;
}
uint64_t wgpu_bun_shim_device_pop_error_scope(WGPUDevice device,
    const WGPUPopErrorScopeCallbackInfo *info) {
  hylo_queue_flush();
  return wgpuDevicePopErrorScope(device, *info).id;
}
uint64_t wgpu_bun_shim_queue_on_submitted_work_done(WGPUQueue queue,
    const WGPUQueueWorkDoneCallbackInfo *info) {
  hylo_queue_flush();
  return wgpuQueueOnSubmittedWorkDone(queue, *info).id;
}
void wgpu_bun_shim_adapter_info_free_members(const WGPUAdapterInfo *info) {
  wgpuAdapterInfoFreeMembers(*info);
}
void wgpu_bun_shim_supported_features_free_members(const WGPUSupportedFeatures *features) {
  wgpuSupportedFeaturesFreeMembers(*features);
}

// The slots are CALLBACK_SLOTS in wgpu-bun's abiSeam.ts. A JSCallback has a
// message's address and length as two arguments, and then the two userdata.
typedef void (*Handle)(uint32_t, void *, const char *, uint64_t, uint64_t, uint64_t);
typedef void (*Status)(uint32_t, const char *, uint64_t, uint64_t, uint64_t);
typedef void (*Scope)(uint32_t, uint32_t, const char *, uint64_t, uint64_t, uint64_t);
typedef void (*Device)(void *, uint32_t, const char *, uint64_t, uint64_t, uint64_t);
enum { SLOTS = 7 };
static void *callbacks[SLOTS];
#define VIEW message.data, message.length, (uint64_t)(uintptr_t)a, (uint64_t)(uintptr_t)b

static void adapter_ready(WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void *a, void *b) {
  if (callbacks[0]) ((Handle)callbacks[0])(status, adapter, VIEW);
}
static void device_ready(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void *a, void *b) {
  if (callbacks[1]) ((Handle)callbacks[1])(status, device, VIEW);
}
static void buffer_mapped(WGPUMapAsyncStatus status, WGPUStringView message, void *a, void *b) {
  if (callbacks[2]) ((Status)callbacks[2])(status, VIEW);
}
static void scope_popped(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void *a, void *b) {
  if (callbacks[3]) ((Scope)callbacks[3])(status, type, VIEW);
}
static void work_done(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *a, void *b) {
  if (callbacks[4]) ((Status)callbacks[4])(status, VIEW);
}
static void uncaptured(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message, void *a, void *b) {
  if (callbacks[5]) ((Device)callbacks[5])((void *)device, type, VIEW);
}
static void lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message, void *a, void *b) {
  if (callbacks[6]) ((Device)callbacks[6])((void *)device, reason, VIEW);
}

int32_t wgpu_bun_shim_set_callback(uint32_t slot, void *callback) {
  if (slot >= SLOTS) {
    snprintf(last_error, sizeof last_error, "slot %u is not one of the %d callbacks", slot, SLOTS);
    return -1;
  }
  callbacks[slot] = callback;
  return 0;
}
void *wgpu_bun_shim_trampoline(uint32_t slot) {
  void *const table[SLOTS] = {(void *)adapter_ready, (void *)device_ready, (void *)buffer_mapped,
                              (void *)scope_popped, (void *)work_done, (void *)uncaptured, (void *)lost};
  return slot < SLOTS ? table[slot] : NULL;
}
