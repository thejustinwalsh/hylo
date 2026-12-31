#include "system.h"
#include <CommonCrypto/CommonDigest.h>
#include <CoreFoundation/CoreFoundation.h>
#include <cstdlib>
#include <cstring>

extern "C" char *hylo_compact_number(double value, const char *locale, int least, int most, int digits);
extern "C" char *hylo_plural(double value, const char *locale);

namespace {
std::string utf8(CFStringRef text) {
  if (!text) return "";
  CFIndex size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(text), kCFStringEncodingUTF8) + 1;
  std::string result(size, 0);
  if (!CFStringGetCString(text, result.data(), size, kCFStringEncodingUTF8)) return "";
  result.resize(strlen(result.c_str()));
  return result;
}
}  // namespace

bool hyloCanDigest() { return true; }
std::vector<uint8_t> hyloSha256(const uint8_t *data, size_t size) {
  if (size > UINT32_MAX) return {};
  std::vector<uint8_t> result(CC_SHA256_DIGEST_LENGTH);
  if (!CC_SHA256(data, static_cast<CC_LONG>(size), result.data())) return {};
  return result;
}

std::string hyloLocale() {
  // The current locale would only have a language that the app says it is translated to.
  CFArrayRef list = CFLocaleCopyPreferredLanguages();
  std::string result;
  if (CFArrayGetCount(list)) result = utf8(static_cast<CFStringRef>(CFArrayGetValueAtIndex(list, 0)));
  CFRelease(list);
  // The identifier can end with the user's settings, as in en-US@calendar=buddhist.
  result = result.substr(0, result.find('@'));
  for (char &letter : result)
    if (letter == '_') letter = '-';
  return result.empty() ? "en-US" : result;
}

std::string hyloCompactNumber(double value, const std::string &locale, int least, int most, int digits) {
  char *text = hylo_compact_number(value, locale.c_str(), least, most, digits);
  std::string result = text ? text : "";
  free(text);
  return result;
}

std::string hyloPlural(double value, const std::string &locale) {
  char *text = hylo_plural(value, locale.c_str());
  std::string result = text ? text : "";
  free(text);
  return result;
}

std::string hyloDataFolder() { return ""; }
std::string hyloCacheFolder() { return ""; }
std::optional<std::vector<uint8_t>> hyloPackedFile(const std::string &) { return std::nullopt; }
