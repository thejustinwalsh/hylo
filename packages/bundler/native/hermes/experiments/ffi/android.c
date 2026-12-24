// What a runtime that keeps pointers in JavaScript numbers meets on Android,
// and whether an executable, which is how Bun ships, can load as a library.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
int main(int argc, char **argv) {
  uintptr_t small = (uintptr_t)malloc(64), large = (uintptr_t)malloc(4 << 20);
  uintptr_t mapped = (uintptr_t)mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  uintptr_t values[] = {small, large, mapped, (uintptr_t)&mapped, (uintptr_t)main};
  const char *names[] = {"malloc 64 B", "malloc 4 MB", "mmap", "stack", "code"};
  for (int i = 0; i < 5; ++i)
    printf("%-12s top byte %02x, exact as a number: %s\n", names[i], (unsigned)(values[i] >> 56),
           (uintptr_t)(double)values[i] == values[i] && values[i] < (1ull << 53) ? "yes" : "NO");
  if (argc > 1) {
    void *library = dlopen(argv[1], RTLD_NOW);
    printf("dlopen of an executable: %s\n", library ? "loaded" : dlerror());
  }
  return 0;
}
