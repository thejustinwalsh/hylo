// PNG, JPEG, GIF (its first frame) and BMP to RGBA8, with stb_image.
#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_STDIO
#define STBI_NO_HDR
#define STBI_NO_LINEAR
#define STBI_NO_PIC
#define STBI_NO_PNM
#define STBI_NO_PSD
#define STBI_NO_TGA
#define STBI_MAX_DIMENSIONS 16384
#include "stb_image.h"

uint8_t *hylo_image_decode(const uint8_t *bytes, int length, int *width, int *height) {
  int channels;
  return stbi_load_from_memory(bytes, length, width, height, &channels, 4);
}
void hylo_image_free(uint8_t *pixels) { stbi_image_free(pixels); }
const char *hylo_image_error(void) { return stbi_failure_reason(); }
