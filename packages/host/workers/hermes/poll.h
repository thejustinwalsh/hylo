// Lets terminate() stop a loop in a static unit. Machine code from shermes does not
// look at the runtime's timeout, so polls.awk puts HYLO_POLL at the end of each loop
// of a worker's unit. It reads one byte of the thread's own.
#pragma once
#include <hermes/VM/static_h.h>
#ifdef __cplusplus
extern "C" {
#endif
/** Points at a byte that another thread sets when this one must end. */
extern _Thread_local const volatile char *hylo_worker_ended;
/** Throws, and does so again at the next loop if the script catches it. */
void hylo_worker_stop(SHRuntime *shr);
#ifdef __cplusplus
}
#endif
#define HYLO_POLL(shr) \
  do { \
    if (__builtin_expect(*hylo_worker_ended, 0)) hylo_worker_stop(shr); \
  } while (0)
