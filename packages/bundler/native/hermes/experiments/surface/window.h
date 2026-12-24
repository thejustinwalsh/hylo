/* The functions of packages/host/webgpu/window.c that the experiment calls. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
char *hylo_window_error(void);
void *hylo_window_create(void *instance, const char *title, int32_t width, int32_t height, bool hidden, bool background);
int32_t hylo_window_pump(void *window);
int32_t hylo_window_metrics(void *window, int32_t *out);
void *hylo_window_request_adapter(void *window);
uint32_t hylo_window_preferred_format(void *window);
int32_t hylo_window_configure(void *window, void *device, uint32_t format, uint64_t usage, uint32_t alpha);
uint32_t hylo_window_acquire(void *window, void *texture);
int32_t hylo_window_present(void *window);
void *probe_request_device(void *instance, void *adapter);
