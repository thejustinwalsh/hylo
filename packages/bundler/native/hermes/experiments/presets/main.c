// SDL's main starts UIKit and then calls this one.
#include <SDL3/SDL_main.h>
int hylo_run(const char *file);
int main(int argc, char **argv) {
  (void)argc, (void)argv;
  return hylo_run(NULL);
}
