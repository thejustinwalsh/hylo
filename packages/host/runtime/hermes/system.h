// What each system does in its own way: system-apple.cpp and system-android.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

/** Android programs run outside the app can have no Java VM. */
bool hyloCanDigest();
/** SHA-256 using the system provider, or an empty result on error. */
std::vector<uint8_t> hyloSha256(const uint8_t *data, size_t size);
/** The user's language, such as "en-US". */
std::string hyloLocale();
/** A short form of a number, such as 1.2M, or "" where Hermes' own Intl has it. */
std::string hyloCompactNumber(double value, const std::string &locale, int least, int most, int digits);
/** The plural category of a number, such as "few", or "" where the system has no rules for it. */
std::string hyloPlural(double value, const std::string &locale);
/** The app's own folder that it can write to, or "" where HOME names it. */
std::string hyloDataFolder();
/** The same for files that the system may delete. */
std::string hyloCacheFolder();
/** A file inside the app's package, where that is not a folder of the disk. */
std::optional<std::vector<uint8_t>> hyloPackedFile(const std::string &path);
