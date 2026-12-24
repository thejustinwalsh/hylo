#include "system.h"
#include <CoreFoundation/CoreFoundation.h>
#include <cstring>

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

std::string hyloLocale() {
  CFLocaleRef locale = CFLocaleCopyCurrent();
  CFStringRef name = CFLocaleCreateCanonicalLanguageIdentifierFromString(nullptr, CFLocaleGetIdentifier(locale));
  std::string result = utf8(name);
  if (name) CFRelease(name);
  CFRelease(locale);
  // The identifier can end with the user's settings, as in en-US@calendar=buddhist.
  result = result.substr(0, result.find('@'));
  for (char &letter : result)
    if (letter == '_') letter = '-';
  return result.empty() ? "en-US" : result;
}

std::string hyloFormatNumber(double value, int leastDigits, int mostDigits, bool grouping) {
  CFLocaleRef locale = CFLocaleCopyCurrent();
  CFNumberFormatterRef formatter = CFNumberFormatterCreate(nullptr, locale, kCFNumberFormatterDecimalStyle);
  auto set = [&](CFStringRef key, int number) {
    CFNumberRef boxed = CFNumberCreate(nullptr, kCFNumberIntType, &number);
    CFNumberFormatterSetProperty(formatter, key, boxed);
    CFRelease(boxed);
  };
  set(kCFNumberFormatterMinFractionDigits, leastDigits);
  set(kCFNumberFormatterMaxFractionDigits, mostDigits);
  set(kCFNumberFormatterRoundingMode, kCFNumberFormatterRoundHalfUp);
  CFNumberFormatterSetProperty(formatter, kCFNumberFormatterUseGroupingSeparator, grouping ? kCFBooleanTrue : kCFBooleanFalse);
  CFStringRef text = CFNumberFormatterCreateStringWithValue(nullptr, formatter, kCFNumberDoubleType, &value);
  std::string result = utf8(text);
  if (text) CFRelease(text);
  CFRelease(formatter);
  CFRelease(locale);
  return result;
}

std::string hyloDataFolder() { return ""; }
std::optional<std::vector<uint8_t>> hyloPackedFile(const std::string &) { return std::nullopt; }
