// The connection of a WebSocket: bytes both ways, on the system's own TLS and its threads.
// stream-apple.mm and stream-android.cpp make it, and stream-js.h speaks the protocol over it.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

// Of each system. None of them waits for the network. Only hyloStreamOpen may call the functions
// below by itself, when it fails at once.
/** The system checks the certificate and its host name. A release refuses one that is not encrypted. */
void hyloStreamOpen(uint32_t id, std::string host, int port, bool encrypted);
/** Writes are done in their order. False when there is no memory for it: then the caller stops. */
bool hyloStreamWrite(uint32_t id, std::vector<uint8_t> bytes);
/** Go on after `hyloStreamData` returned false. */
void hyloStreamMore(uint32_t id);
/** Ends the connection after what was written. */
void hyloStreamClose(uint32_t id);
void hyloStreamStop(uint32_t id);

// For the system, on any thread.
void hyloStreamOpened(uint32_t id);
/** Returns false when the page has enough to read. */
bool hyloStreamData(uint32_t id, const void *data, size_t size);
/** One write is done. */
void hyloStreamWritten(uint32_t id);
/** The end, with the reason of a failure, or "" when the server ended it. */
void hyloStreamEnded(uint32_t id, std::string error);
