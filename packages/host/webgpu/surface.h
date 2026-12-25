// See surface.c.
#ifndef HYLO_SURFACE_H
#define HYLO_SURFACE_H
#include <SDL3/SDL.h>
#include <webgpu.h>
#include <stdbool.h>

// Extra flags for SDL_CreateWindow.
SDL_WindowFlags hylo_surface_window_flags(void);
// Metal, Vulkan or D3D12.
WGPUBackendType hylo_surface_backend(void);
// Set the SDL hints. Call before SDL_Init. On failure, SDL_GetError has the reason.
bool hylo_surface_prepare(void);
// On failure returns NULL. When SDL_GetError is empty, wgpu refused the handle.
// The view, if any, is released with hylo_surface_destroy_view after the surface.
WGPUSurface hylo_surface_create(WGPUInstance instance, SDL_Window *window, void **view);
void hylo_surface_destroy_view(void *view);

#ifdef __APPLE__
// shaders.m: the distance of the system's current wheel event, in pixels. It
// leaves the values as they are when there is no such event.
void hylo_wheel_pixels(float *x, float *y);
#endif

#endif
