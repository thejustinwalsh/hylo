// Memory from before and after hylo_start turns Android's heap tags off. The
// functions of tagged.ts, which pointers.ts calls.
#include <cstdlib>
#include <cstring>

namespace {
// Allocated while the library loads, as SDL's and wgpu's globals can be.
char *early = strdup("allocated before hylo_start");
}
extern "C" {
void *hylo_test_early() { return early; }
void *hylo_test_early_slot() {
  static char *slot = early;
  return &slot;
}
void *hylo_test_late() { return strdup("allocated after it"); }
void hylo_test_free(void *memory) { free(memory); }
void hylo_test_free_early() { free(early); }
}
