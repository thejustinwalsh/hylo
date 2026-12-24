#pragma once
#include <hermes/VM/static_h.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
double probe_add(double a, double b);
double probe_sum(const float *values, uint32_t count);
uint32_t probe_length(const char *text);
char *probe_system(void);
/* Adds the global function ptr(typedArray). */
void probe_install(void *vmRuntime);
/* A native callback, kept in a queue that JavaScript reads. */
void probe_start(uint32_t id);
int32_t probe_next(uint32_t *id_and_status);
#ifdef __cplusplus
}
#endif
