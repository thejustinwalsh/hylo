// Requests on the system's own HTTP client, on its threads. net-apple.mm and net-android.cpp do
// them, and net-js.h hands the results to the thread that asked.
#pragma once
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

struct HyloRequest {
  std::string url, method;
  /** A name, its value, and so on. */
  std::vector<std::string> headers;
  std::optional<std::vector<uint8_t>> body;
};

// Of each system. None of them waits for the network, or calls the functions below by itself.
/** Why the app may not use the network, or "". */
std::string hyloNetRefusal();
/** Does not follow a redirect. */
void hyloNetStart(uint32_t id, HyloRequest request);
/** Ends a request, which may have ended already. */
void hyloNetAbort(uint32_t id);
/** Stops the download for now, or lets it go on. */
void hyloNetHold(uint32_t id, bool hold);

// For the system, on any thread.
void hyloNetHead(uint32_t id, int status, std::string text, std::vector<std::string> headers);
/**
 * A part of the body. False when nobody wants more. When the page reads too slowly this calls
 * hyloNetHold, or, with `waits`, returns only when there is room again.
 */
bool hyloNetBody(uint32_t id, const void *data, size_t size, bool waits);
/** The end, with the reason of a failure or "". */
void hyloNetEnd(uint32_t id, std::string error);
