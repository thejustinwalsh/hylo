// net.h with NSURLSession. The system checks certificates, and App Transport Security refuses
// what is not encrypted.
#include "net.h"
#import <Foundation/Foundation.h>

namespace {
NSMutableDictionary<NSNumber *, NSURLSessionTask *> *tasks;

NSURLSessionTask *taskOf(uint32_t id, bool forgets = false) {
  @synchronized(tasks) {
    NSURLSessionTask *task = tasks[@(id)];
    if (forgets) [tasks removeObjectForKey:@(id)];
    return task;
  }
}
uint32_t idOf(NSURLSessionTask *task) { return static_cast<uint32_t>(task.taskDescription.longLongValue); }
std::string plain(NSString *text) { return text.UTF8String ?: ""; }
}  // namespace

@interface HyloNet : NSObject <NSURLSessionDataDelegate>
@end
@implementation HyloNet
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
    hyloNetEnd(idOf(task), "the answer is not HTTP");
    return handler(NSURLSessionResponseCancel);
  }
  std::vector<std::string> headers;
  for (NSString *name in http.allHeaderFields) {
    headers.push_back(plain(name));
    headers.push_back(plain([http.allHeaderFields[name] description]));
  }
  // It has no status text, like HTTP/2.
  hyloNetHead(idOf(task), static_cast<int>(http.statusCode), "", std::move(headers));
  handler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  [data enumerateByteRangesUsingBlock:^(const void *bytes, NSRange range, BOOL *stop) {
    if (!hyloNetBody(idOf(task), bytes, range.length, false)) *stop = YES;
  }];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  taskOf(idOf(task), true);
  hyloNetEnd(idOf(task), error ? plain(error.localizedDescription) + " (" + std::to_string(error.code) + ")" : "");
}
@end

namespace {
NSURLSession *session() {
  static NSURLSession *one;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    auto *options = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    options.HTTPCookieStorage = nil;
    options.HTTPShouldSetCookies = NO;
    options.URLCache = nil;
    options.URLCredentialStorage = nil;
    options.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    // Without any data for so long, as in Chrome.
    options.timeoutIntervalForRequest = 300;
    tasks = [NSMutableDictionary new];
    one = [NSURLSession sessionWithConfiguration:options delegate:[HyloNet new] delegateQueue:nil];
  });
  return one;
}
}  // namespace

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
    NSURLSessionTask *task = [session() dataTaskWithRequest:request];
    task.taskDescription = @(id).stringValue;
    @synchronized(tasks) {
      tasks[@(id)] = task;
    }
    [task resume];
  }
}
void hyloNetAbort(uint32_t id) {
  @autoreleasepool {
    [taskOf(id, true) cancel];
  }
}
void hyloNetHold(uint32_t id, bool hold) {
  @autoreleasepool {
    NSURLSessionTask *task = taskOf(id);
    hold ? [task suspend] : [task resume];
  }
}
