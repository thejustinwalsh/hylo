// stream.h with Network.framework, whose TLS checks the certificate and its host name.
#include "stream.h"
#import <Foundation/Foundation.h>
#import <Network/Network.h>
#include <map>
#include <mutex>

namespace {
std::mutex lock;
std::map<uint32_t, nw_connection_t> connections;

nw_connection_t connectionAt(uint32_t id) {
  std::lock_guard guard(lock);
  auto found = connections.find(id);
  return found == connections.end() ? nil : found->second;
}
std::string reasonOf(nw_error_t error) {
  if (!error) return "the connection ended";
  NSError *system = CFBridgingRelease(nw_error_copy_cf_error(error));
  return std::string(system.localizedDescription.UTF8String ?: "") + " (" + std::to_string(system.code) + ")";
}
/** Reads until the page has enough. */
void receive(uint32_t id, nw_connection_t connection) {
  nw_connection_receive(connection, 1, 1 << 16, ^(dispatch_data_t content, nw_content_context_t, bool complete, nw_error_t error) {
    bool more = true;
    if (content) {
      const void *bytes;
      size_t size;
      dispatch_data_t whole = dispatch_data_create_map(content, &bytes, &size);
      more = hyloStreamData(id, bytes, size);
      (void)whole; // It holds the bytes.
    }
    if (error || complete) {
      hyloStreamEnded(id, error ? reasonOf(error) : "");
      nw_connection_cancel(connection);
    } else if (more) receive(id, connection);
  });
}
}  // namespace

void hyloStreamOpen(uint32_t id, std::string host, int port, bool encrypted) {
  @autoreleasepool {
#ifndef HYLO_TEST_NET
    encrypted = true;
#endif
    auto secure = ^(nw_protocol_options_t options) {
      sec_protocol_options_t tls = nw_tls_copy_sec_protocol_options(options);
      sec_protocol_options_set_min_tls_protocol_version(tls, tls_protocol_version_TLSv12);
      sec_protocol_options_add_tls_application_protocol(tls, "http/1.1");
    };
    nw_parameters_t parameters = nw_parameters_create_secure_tcp(
        encrypted ? secure : NW_PARAMETERS_DISABLE_PROTOCOL, ^(nw_protocol_options_t tcp) {
          nw_tcp_options_set_no_delay(tcp, true);
          nw_tcp_options_set_enable_keepalive(tcp, true);
          nw_tcp_options_set_connection_timeout(tcp, 60);
        });
    nw_endpoint_t server = nw_endpoint_create_host(host.c_str(), std::to_string(port).c_str());
    nw_connection_t connection = nw_connection_create(server, parameters);
    {
      std::lock_guard guard(lock);
      connections[id] = connection;
    }
    nw_connection_set_queue(connection, dispatch_queue_create("hylo.stream", DISPATCH_QUEUE_SERIAL));
    // The handler keeps the connection until it is canceled, which drops the handler.
    nw_connection_set_state_changed_handler(connection, ^(nw_connection_state_t state, nw_error_t error) {
      if (state == nw_connection_state_ready) {
        hyloStreamOpened(id);
        receive(id, connection);
      } else if (state == nw_connection_state_waiting || state == nw_connection_state_failed) {
        // The system would wait for a better network. A browser gives up.
        hyloStreamEnded(id, reasonOf(error));
        nw_connection_cancel(connection);
      } else if (state == nw_connection_state_cancelled) {
        std::lock_guard guard(lock);
        connections.erase(id);
      }
    });
    nw_connection_start(connection);
  }
}
bool hyloStreamWrite(uint32_t id, std::vector<uint8_t> bytes) {
  @autoreleasepool {
    nw_connection_t connection = connectionAt(id);
    // It has ended, which the page hears.
    if (!connection) return true;
    dispatch_data_t data = dispatch_data_create(bytes.data(), bytes.size(), nil, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
    nw_connection_send(connection, data, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
      // A failure also ends what is being read.
      if (!error) hyloStreamWritten(id);
    });
    return true;
  }
}
void hyloStreamMore(uint32_t id) {
  if (nw_connection_t connection = connectionAt(id)) receive(id, connection);
}
void hyloStreamClose(uint32_t id) {
  nw_connection_t connection = connectionAt(id);
  if (!connection) return;
  // The last message of the stream, which comes after the others.
  nw_connection_send(connection, nil, NW_CONNECTION_FINAL_MESSAGE_CONTEXT, true, ^(nw_error_t) {
    nw_connection_cancel(connection);
  });
}
void hyloStreamStop(uint32_t id) {
  if (nw_connection_t connection = connectionAt(id)) nw_connection_force_cancel(connection);
}
