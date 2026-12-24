// SDL's main starts UIKit and then calls this one.
#include <SDL3/SDL_main.h>
#include <stdio.h>
#include <webgpu.h>

int hylo_run(const char *file);
int main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return hylo_run(NULL);
}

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
  printf("WebGPU error %d: %.*s\n", type, (int)message.length, message.data);
}
// The callback and its text come as C structs by value, which extern_c cannot take.
void *probe_request_device(WGPUInstance instance, WGPUAdapter adapter) {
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
