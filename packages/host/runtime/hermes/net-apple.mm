// net.h with NSURLSession. The system checks certificates, and App Transport Security refuses
// what is not encrypted.
//
// A download that the page reads slowly must stop. A suspended task does not: over TLS the
// system often goes on and keeps all of it in memory. It does stop while a callback runs, and
// all callbacks of a session wait for each other. So each request has a session for itself while it
// runs, and the session keeps its connection for the next request to that server.
#include "net.h"
#import <Foundation/Foundation.h>
#include <deque>
#include <map>
#include <mutex>

@interface HyloLane : NSObject <NSURLSessionDataDelegate>
@end

namespace {
struct Waiting {
  uint32_t id;
  NSURLRequest *request;
};
struct Server {
  std::deque<HyloLane *> idle;
  std::deque<Waiting> waiting;
  int lanes = 0;
};
constexpr int mostLanes = 6;
/** Sessions without work, of all servers. More than these end. */
constexpr int mostIdle = 12;

std::mutex lock;
std::map<std::string, Server> servers;
std::map<uint32_t, NSURLSessionTask *> tasks;
int idle = 0;

std::string plain(NSString *text) { return text.UTF8String ?: ""; }
std::string serverOf(NSURL *url) { return plain(url.host) + ":" + plain(url.port.stringValue); }
}  // namespace

@implementation HyloLane {
  NSURLSession *session;
  std::string server;
  uint32_t current;
}
- (instancetype)initFor:(const std::string &)name {
  if (!(self = [super init])) return nil;
  server = name;
  auto *options = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  options.HTTPCookieStorage = nil;
  options.HTTPShouldSetCookies = NO;
  options.URLCache = nil;
  options.URLCredentialStorage = nil;
  options.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
  options.HTTPMaximumConnectionsPerHost = 1;
  // Without any data for so long, as in Chrome.
  options.timeoutIntervalForRequest = 300;
  // It holds this object until it ends.
  session = [NSURLSession sessionWithConfiguration:options delegate:self delegateQueue:nil];
  return self;
}
- (void)close {
  [session finishTasksAndInvalidate];
}
/** Under the lock. */
- (void)begin:(uint32_t)id with:(NSURLRequest *)request {
  current = id;
  NSURLSessionTask *task = [session dataTaskWithRequest:request];
  tasks[id] = task;
  [task resume];
}

- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))handler {
  handler(nil);
}
- (void)URLSession:(NSURLSession *)session
              dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response
     completionHandler:(void (^)(NSURLSessionResponseDisposition))handler {
  auto *http = static_cast<NSHTTPURLResponse *>(response);
  // Any text at all is an answer of HTTP/0.9 for the system, with a Date and a Max-Age of its own.
  if (http.allHeaderFields.count <= 2 && [http valueForHTTPHeaderField:@"Max-Age"]) {
    hyloNetEnd(current, "the answer is not HTTP");
    return handler(NSURLSessionResponseCancel);
  }
  std::vector<std::string> headers;
  for (NSString *name in http.allHeaderFields) {
    headers.push_back(plain(name));
    headers.push_back(plain([http.allHeaderFields[name] description]));
  }
  // It has no status text, like HTTP/2.
  hyloNetHead(current, static_cast<int>(http.statusCode), "", std::move(headers));
  handler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  [data enumerateByteRangesUsingBlock:^(const void *bytes, NSRange range, BOOL *stop) {
    if (!hyloNetBody(current, bytes, range.length)) *stop = YES;
  }];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  hyloNetEnd(current, error ? plain(error.localizedDescription) + " (" + std::to_string(error.code) + ")" : "");
  std::lock_guard guard(lock);
  tasks.erase(current);
  auto &own = servers[server];
  if (!own.waiting.empty()) {
    auto next = own.waiting.front();
    own.waiting.pop_front();
    return [self begin:next.id with:next.request];
  }
  if (idle < mostIdle) {
    own.idle.push_back(self);
    ++idle;
    return;
  }
  [self close];
  if (!--own.lanes) servers.erase(server);
}
@end

std::string hyloNetRefusal() {
  @autoreleasepool {
    NSNumber *network = [NSBundle.mainBundle objectForInfoDictionaryKey:@"HyloNetwork"];
    return network && !network.boolValue ? "the app was built without the network" : "";
  }
}
void hyloNetStart(uint32_t id, HyloRequest wanted) {
  @autoreleasepool {
    NSURL *url = [NSURL URLWithString:@(wanted.url.c_str())];
    if (!url) return hyloNetEnd(id, "the system does not take this address");
    auto *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = @(wanted.method.c_str());
    for (size_t index = 0; index + 1 < wanted.headers.size(); index += 2)
      [request addValue:@(wanted.headers[index + 1].c_str()) forHTTPHeaderField:@(wanted.headers[index].c_str())];
    if (wanted.body) request.HTTPBody = [NSData dataWithBytes:wanted.body->data() length:wanted.body->size()];
    auto name = serverOf(url);
    std::lock_guard guard(lock);
    auto &server = servers[name];
    if (!server.idle.empty()) {
      // The one that worked last has the freshest connection.
      HyloLane *lane = server.idle.back();
      server.idle.pop_back();
      --idle;
      [lane begin:id with:request];
    } else if (server.lanes < mostLanes) {
      ++server.lanes;
      [[[HyloLane alloc] initFor:name] begin:id with:request];
    } else server.waiting.push_back({id, request});
  }
}
void hyloNetAbort(uint32_t id) {
  @autoreleasepool {
    NSURLSessionTask *task;
    {
      std::lock_guard guard(lock);
      if (auto found = tasks.find(id); found != tasks.end()) task = found->second;
      for (auto &[name, server] : servers)
        std::erase_if(server.waiting, [id](auto &each) { return each.id == id; });
    }
    [task cancel];
  }
}
