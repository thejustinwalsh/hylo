#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define SUFFIX(name, kind) name##_##kind
#define KERNEL(name, kind) SUFFIX(name, kind)

void KERNEL(mask, MODE)(float *out, const float *input, size_t n,
                        float cutoff, float high, float low) {
  for (size_t i = 0; i < n; ++i)
    out[i] = input[i] > cutoff ? high : low;
}

size_t KERNEL(affine, MODE)(double *out, const double *input,
                            const double *add, size_t n, double scale) {
  enum { TILE = 64 };
  double tile[TILE];
  size_t base = 0;
  for (; base < n;) {
    const size_t remaining = n - base;
    const size_t width = remaining < TILE ? remaining : TILE;
    unsigned has_nan = 0;
    for (size_t j = 0; j < width; ++j) {
      const double value = input[base + j] * scale + add[base + j];
      tile[j] = value;
      has_nan |= (unsigned)isnan(value);
    }
    // Leave a tile with an exceptional lane untouched. JS recomputes that
    // tile and the suffix, including all observable stored NaN bytes.
    if (has_nan)
      return base;
    memcpy(out + base, tile, width * sizeof(double));
    base += width;
  }
  return base;
}
