/* window.c and helper.c, for the C that Static Hermes writes. */
#pragma once
#include "../surface/window.h"
#include <webgpu.h>
void *hylo_request_device(void *instance, void *adapter);
int32_t hylo_read_pixel(void *device, void *texture, uint8_t *rgba);
void *hylo_offscreen_texture(void *device, uint32_t width, uint32_t height, uint32_t format);
