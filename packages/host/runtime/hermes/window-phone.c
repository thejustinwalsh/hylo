// What phones need of webgpu/window.c, without a change in it. app.sh compiles
// window.c with these functions in place of wgpu's and SDL's.
#include <SDL3/SDL.h>
#include <webgpu.h>

/** The window of a phone cannot be transparent. The desktop fades its splash with it. */
bool hylo_phone_window_opacity(SDL_Window *window, float opacity) {
  (void)window, (void)opacity;
  return true;
}

#ifdef SDL_PLATFORM_ANDROID
// Vulkan on Android offers one alpha mode, "inherit": the system's window decides,
// and SDL's window is opaque. window.c asks for "opaque" or "premultiplied". On an
// opaque window both are the same picture, so both are offered, and "inherit" is set.

static const WGPUCompositeAlphaMode offered[] = {WGPUCompositeAlphaMode_Opaque,
                                                 WGPUCompositeAlphaMode_Premultiplied};
static const WGPUCompositeAlphaMode *own; // wgpu's list, which wgpu must free

WGPUStatus hylo_android_get_capabilities(WGPUSurface surface, WGPUAdapter adapter,
                                         WGPUSurfaceCapabilities *caps) {
  WGPUStatus status = wgpuSurfaceGetCapabilities(surface, adapter, caps);
  if (status == WGPUStatus_Success && caps->alphaModeCount == 1 &&
      caps->alphaModes[0] == WGPUCompositeAlphaMode_Inherit) {
    own = caps->alphaModes;
    caps->alphaModes = offered;
    caps->alphaModeCount = 2;
  }
  return status;
}
void hylo_android_free_capabilities(WGPUSurfaceCapabilities caps) {
  if (caps.alphaModes == offered) {
    caps.alphaModes = own;
    caps.alphaModeCount = 1;
  }
  wgpuSurfaceCapabilitiesFreeMembers(caps);
}
void hylo_android_configure(WGPUSurface surface, const WGPUSurfaceConfiguration *config) {
  WGPUSurfaceConfiguration copy = *config;
  if (own) copy.alphaMode = WGPUCompositeAlphaMode_Inherit;
  wgpuSurfaceConfigure(surface, &copy);
}

/** On Android SDL's window size is in pixels. A page needs the size in points. */
bool hylo_android_window_size(SDL_Window *window, int *width, int *height) {
  float scale = SDL_GetWindowDisplayScale(window);
  if (!(scale > 0) || !SDL_GetWindowSizeInPixels(window, width, height)) return false;
  *width = (int)SDL_lroundf((float)*width / scale);
  *height = (int)SDL_lroundf((float)*height / scale);
  return true;
}
#endif
