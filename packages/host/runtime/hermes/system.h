// What each system does in its own way: system-apple.cpp and system-android.cpp.
#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

/** The user's language, such as "en-US". */
std::string hyloLocale();
/** A number in the user's format, with halves away from zero as in JavaScript. */
std::string hyloFormatNumber(double value, int leastDigits, int mostDigits, bool grouping);
/** The app's own folder that it can write to, or "" where HOME names it. */
std::string hyloDataFolder();
/** A file inside the app's package, where that is not a folder of the disk. */
std::optional<std::vector<uint8_t>> hyloPackedFile(const std::string &path);
