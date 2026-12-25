// app.sh puts this in front of webgpu/window.c for phones. The names below then
// call window-phone.c, so window.c needs no change.
#pragma once
#include <SDL3/SDL.h>
#include <webgpu.h>
#include <stdbool.h>

bool hylo_phone_window_opacity(SDL_Window *window, float opacity);
bool hylo_phone_text_area(SDL_Window *window, const SDL_Rect *area, int cursor);
bool hylo_phone_start_text(SDL_Window *window);
bool hylo_phone_poll_event(SDL_Event *event);
SDL_WindowFlags hylo_phone_window_flags(SDL_Window *window);
bool hylo_phone_window_size(SDL_Window *window, int *width, int *height);
bool hylo_phone_window_pixels(SDL_Window *window, int *width, int *height);
WGPUSurface hylo_phone_surface_create(WGPUInstance instance, SDL_Window *window, void **view);
void hylo_phone_surface_release(WGPUSurface surface);
WGPUStatus hylo_phone_surface_capabilities(WGPUSurface surface, WGPUAdapter adapter,
                                           WGPUSurfaceCapabilities *caps);
void hylo_phone_free_capabilities(WGPUSurfaceCapabilities caps);
void hylo_phone_surface_configure(WGPUSurface surface, const WGPUSurfaceConfiguration *config);
void hylo_phone_surface_unconfigure(WGPUSurface surface);
void hylo_phone_surface_texture(WGPUSurface surface, WGPUSurfaceTexture *texture);
WGPUStatus hylo_phone_surface_present(WGPUSurface surface);
SDL_Window *hylo_phone_window_create(const char *title, int width, int height, SDL_WindowFlags flags);
void hylo_phone_window_destroy(SDL_Window *window);
void hylo_phone_quit_system(SDL_InitFlags flags);
void hylo_phone_destroy_view(void *view);
SDL_Thread *hylo_phone_run_job(SDL_PropertiesID options);
void hylo_phone_detach(SDL_Thread *thread);

#ifdef HYLO_PHONE_NAMES
#define SDL_CreateWindow hylo_phone_window_create
#define SDL_DestroyWindow hylo_phone_window_destroy
#define SDL_QuitSubSystem hylo_phone_quit_system
#define hylo_surface_destroy_view hylo_phone_destroy_view
#define SDL_SetWindowOpacity hylo_phone_window_opacity
#define SDL_SetTextInputArea hylo_phone_text_area
#define SDL_StartTextInput hylo_phone_start_text
#define SDL_PollEvent hylo_phone_poll_event
#define SDL_GetWindowFlags hylo_phone_window_flags
#define SDL_GetWindowSize hylo_phone_window_size
#define SDL_GetWindowSizeInPixels hylo_phone_window_pixels
#undef SDL_CreateThreadWithProperties
#define SDL_CreateThreadWithProperties hylo_phone_run_job
#define SDL_DetachThread hylo_phone_detach
#define hylo_surface_create hylo_phone_surface_create
#define wgpuSurfaceRelease hylo_phone_surface_release
#define wgpuSurfaceGetCapabilities hylo_phone_surface_capabilities
#define wgpuSurfaceCapabilitiesFreeMembers hylo_phone_free_capabilities
#define wgpuSurfaceConfigure hylo_phone_surface_configure
#define wgpuSurfaceUnconfigure hylo_phone_surface_unconfigure
#define wgpuSurfaceGetCurrentTexture hylo_phone_surface_texture
#define wgpuSurfacePresent hylo_phone_surface_present
#endif
