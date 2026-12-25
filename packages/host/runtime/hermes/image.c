// The pixels of an image file, as RGBA8. An app decodes with the library of its document,
// so that a worker gives the same pixels as the page. A program without that library has
// stb_image: PNG, JPEG, GIF (its first frame) and BMP.
#include <stddef.h>
#include <stdint.h>
#ifdef HYLO_DOM
uint8_t *image_decode(const uint8_t *bytes, size_t length, uint32_t *size);
void image_free(uint8_t *pixels, size_t length);

uint8_t *hylo_image_decode(const uint8_t *bytes, int length, int *width, int *height) {
  uint32_t size[2] = {0, 0};
  uint8_t *pixels = length ? image_decode(bytes, (size_t)length, size) : NULL;
  *width = (int)size[0];
  *height = (int)size[1];
  return pixels;
}
void hylo_image_free(uint8_t *pixels, size_t length) { image_free(pixels, length); }
const char *hylo_image_error(void) { return "it is not a PNG, JPEG or WebP file"; }
#else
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
void hylo_image_free(uint8_t *pixels, size_t length) { stbi_image_free(pixels); }
const char *hylo_image_error(void) { return stbi_failure_reason(); }
#endif
