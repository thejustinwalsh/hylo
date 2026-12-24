// The part of the window that differs between systems: which native handle
// SDL gives, and which wgpu backend draws to it.
#include <SDL3/SDL.h>
#include <webgpu.h>
#include "surface.h"

#if defined(SDL_PLATFORM_APPLE)
#include <SDL3/SDL_metal.h>

SDL_WindowFlags hylo_surface_window_flags(void) {
    return SDL_WINDOW_METAL;
}

WGPUBackendType hylo_surface_backend(void) {
    return WGPUBackendType_Metal;
}

bool hylo_surface_prepare(void) {
    return SDL_SetHint(SDL_HINT_VIDEO_METAL_AUTO_RESIZE_DRAWABLE, "0");
}

WGPUSurface hylo_surface_create(WGPUInstance instance, SDL_Window *window, void **view) {
    *view = SDL_Metal_CreateView(window);
    if (!*view) return NULL;
    WGPUSurfaceSourceMetalLayer layer = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
    layer.layer = SDL_Metal_GetLayer(*view);
    if (!layer.layer) return NULL;
    WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
    descriptor.nextInChain = &layer.chain;
    return wgpuInstanceCreateSurface(instance, &descriptor);
}

void hylo_surface_destroy_view(void *view) {
    if (view) SDL_Metal_DestroyView(view);
}

#elif defined(SDL_PLATFORM_WIN32)

SDL_WindowFlags hylo_surface_window_flags(void) {
    return 0;
}

WGPUBackendType hylo_surface_backend(void) {
    return WGPUBackendType_D3D12;
}

bool hylo_surface_prepare(void) {
    return true;
}

WGPUSurface hylo_surface_create(WGPUInstance instance, SDL_Window *window, void **view) {
    *view = NULL;
    SDL_PropertiesID properties = SDL_GetWindowProperties(window);
    WGPUSurfaceSourceWindowsHWND source = WGPU_SURFACE_SOURCE_WINDOWS_HWND_INIT;
    source.hwnd = SDL_GetPointerProperty(properties, SDL_PROP_WINDOW_WIN32_HWND_POINTER, NULL);
    source.hinstance = SDL_GetPointerProperty(properties, SDL_PROP_WINDOW_WIN32_INSTANCE_POINTER, NULL);
    if (!source.hwnd) {
        SDL_SetError("the window has no HWND");
        return NULL;
    }
    WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
    descriptor.nextInChain = &source.chain;
    return wgpuInstanceCreateSurface(instance, &descriptor);
}

void hylo_surface_destroy_view(void *view) {
    (void)view;
}

#elif defined(SDL_PLATFORM_ANDROID)

SDL_WindowFlags hylo_surface_window_flags(void) {
    return 0;
}

WGPUBackendType hylo_surface_backend(void) {
    return WGPUBackendType_Vulkan;
}

bool hylo_surface_prepare(void) {
    return true;
}

// Android destroys this window when the app leaves the screen, and SDL then has
// another one. The caller must make a new surface after that.
WGPUSurface hylo_surface_create(WGPUInstance instance, SDL_Window *window, void **view) {
    *view = NULL;
    WGPUSurfaceSourceAndroidNativeWindow source = WGPU_SURFACE_SOURCE_ANDROID_NATIVE_WINDOW_INIT;
    source.window = SDL_GetPointerProperty(SDL_GetWindowProperties(window),
                                           SDL_PROP_WINDOW_ANDROID_WINDOW_POINTER, NULL);
    if (!source.window) {
        SDL_SetError("the app is not on the screen, so it has no window");
        return NULL;
    }
    WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
    descriptor.nextInChain = &source.chain;
    return wgpuInstanceCreateSurface(instance, &descriptor);
}

void hylo_surface_destroy_view(void *view) {
    (void)view;
}

#else // Linux and other systems with X11 or Wayland

SDL_WindowFlags hylo_surface_window_flags(void) {
    return 0;
}

WGPUBackendType hylo_surface_backend(void) {
    return WGPUBackendType_Vulkan;
}

bool hylo_surface_prepare(void) {
    // X11 is the path that the tests run, and XWayland covers Wayland sessions.
    // SDL_VIDEODRIVER overrides this, for example SDL_VIDEODRIVER=wayland.
    return SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "x11,wayland", SDL_HINT_DEFAULT);
}

WGPUSurface hylo_surface_create(WGPUInstance instance, SDL_Window *window, void **view) {
    *view = NULL;
    SDL_PropertiesID properties = SDL_GetWindowProperties(window);
    WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
    WGPUSurfaceSourceWaylandSurface wayland = WGPU_SURFACE_SOURCE_WAYLAND_SURFACE_INIT;
    WGPUSurfaceSourceXlibWindow x11 = WGPU_SURFACE_SOURCE_XLIB_WINDOW_INIT;
    wayland.display = SDL_GetPointerProperty(properties, SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER, NULL);
    wayland.surface = SDL_GetPointerProperty(properties, SDL_PROP_WINDOW_WAYLAND_SURFACE_POINTER, NULL);
    x11.display = SDL_GetPointerProperty(properties, SDL_PROP_WINDOW_X11_DISPLAY_POINTER, NULL);
    x11.window = (uint64_t)SDL_GetNumberProperty(properties, SDL_PROP_WINDOW_X11_WINDOW_NUMBER, 0);
    if (wayland.display && wayland.surface) {
        descriptor.nextInChain = &wayland.chain;
    } else if (x11.display && x11.window) {
        descriptor.nextInChain = &x11.chain;
    } else {
        SDL_SetError("the %s video driver gives no X11 or Wayland window", SDL_GetCurrentVideoDriver());
        return NULL;
    }
    return wgpuInstanceCreateSurface(instance, &descriptor);
}

void hylo_surface_destroy_view(void *view) {
    (void)view;
}

#endif
