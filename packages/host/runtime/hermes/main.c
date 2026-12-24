// The entry of an app. The build lists its units: -DUNITS="U(externs) U(app)".
#include "native.h"
#include <stdlib.h>
#ifdef HYLO_SDL
// SDL's main starts UIKit or the Android activity, and then calls this one.
#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>
#endif

#define U(name) SHUnit *sh_export_##name(void);
UNITS
#undef U

#ifdef HYLO_INSTALL
void HYLO_INSTALL(void *vmRuntime);
#define INSTALL HYLO_INSTALL
#else
#define INSTALL NULL
#endif

int main(int argc, char **argv) {
#define U(name) sh_export_##name,
  const HyloUnit units[] = {UNITS};
#undef U
  const char *files = getenv("HYLO_FILES");
#ifdef HYLO_SDL
#ifdef SDL_PLATFORM_ANDROID
  if (!files) files = "/android_asset";
#else
  // On Apple's systems this is the folder of the app's resources.
  if (!files) files = SDL_GetBasePath();
#endif
#endif
  return hylo_start(units, sizeof units / sizeof *units, argc > 1 ? argv[1] : NULL, files, INSTALL);
}
