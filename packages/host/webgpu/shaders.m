// Precompiled Metal shaders for the native window host.
//
// wgpu-native 29 has no pipeline cache on Metal and its C API has no shader
// passthrough. It does create every Metal library and pipeline state through
// three public MTLDevice methods, so this file replaces those methods:
//
//   newLibraryWithSource:options:error:
//   newRenderPipelineStateWithDescriptor:error:
//   newComputePipelineStateWithDescriptor:options:reflection:error:
//
// While recording, it keeps each MSL source and adds each pipeline to an
// MTLBinaryArchive. Otherwise it prepares the libraries of the manifest when
// the app starts: from a .metallib, or else by compiling the recorded source
// on Metal's own threads. It gives wgpu a prepared library when wgpu asks for
// the same source with the same options, and asks Metal to take pipelines from
// the archive. A miss of any kind calls the original method with the original
// arguments, so the result is the one that wgpu would have got without this file.
//
// Compiled without ARC: the replaced methods return owned objects.
#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <objc/runtime.h>
#include <mach/mach_time.h>
#include <stdatomic.h>
#include <os/lock.h>
#include <sys/sysctl.h>

#define MAX_CLASSES 8
#define MANIFEST_VERSION 1

typedef id (*LibraryFn)(id, SEL, NSString *, MTLCompileOptions *, NSError **);
typedef id (*RenderFn)(id, SEL, MTLRenderPipelineDescriptor *, NSError **);
typedef id (*ComputeFn)(id, SEL, MTLComputePipelineDescriptor *, MTLPipelineOption,
                        MTLAutoreleasedComputePipelineReflection *, NSError **);

typedef struct {
    Class class;
    LibraryFn library;
    RenderFn render;
    ComputeFn compute;
} Hooked;

enum {
    LIBRARIES_COMPILED,
    LIBRARIES_LOADED,
    PIPELINES_FROM_ARCHIVE,
    PIPELINES_COMPILED,
    ARTIFACTS_REJECTED,
    LIBRARY_MICROSECONDS,
    PIPELINE_MICROSECONDS,
    LIBRARIES_HYLO,
    COUNTS
};

static Hooked hooked[MAX_CLASSES];
static int hooked_count;
static os_unfair_lock lock = OS_UNFAIR_LOCK_INIT;
static uint64_t counts[COUNTS];
static bool recording;
static NSString *directory;
// A library that is prepared before wgpu asks for it.
@interface HyloLibrary : NSObject {
  @public
    id<MTLLibrary> library;
    id<MTLDevice> device;
    // Guarded by `prepared`.
    enum { QUEUED, COMPILING, DONE } state;
}
@end
@implementation HyloLibrary
@end

// Use: library key -> HyloLibrary, not changed after open. Record: key -> description.
static NSMutableDictionary<NSString *, id> *libraries;
static NSMutableArray<NSString *> *recorded_keys;
// Key of a library naga wrote -> [source, entry point] from the Hylo shader
// compiler, which was checked to draw the same pixels. Not changed after open.
static NSMutableDictionary<NSString *, NSArray<NSString *> *> *replacements;
static NSCondition *prepared;
static NSMutableArray *jobs;
// Use: verified archive files.
static NSMutableArray<NSURL *> *archive_files;
// One entry for each device that has created a pipeline.
static NSMutableArray<id<MTLDevice>> *devices;
static NSMutableArray<id> *device_archives;
static NSMutableArray<NSNumber *> *recorded_pipelines;
// While recording: each pipeline with the keys of the libraries compiled for it.
static NSMutableArray<NSDictionary *> *recorded_stages;
static char note[1024];
static _Thread_local bool inside;

static void reject(NSString *reason) {
    os_unfair_lock_lock(&lock);
    counts[ARTIFACTS_REJECTED]++;
    size_t used = strlen(note);
    snprintf(note + used, sizeof(note) - used, "%s%s", used ? "; " : "", reason.UTF8String);
    os_unfair_lock_unlock(&lock);
}

static uint64_t microseconds(uint64_t start) {
    static mach_timebase_info_data_t base;
    if (!base.denom) mach_timebase_info(&base);
    return (mach_absolute_time() - start) * base.numer / base.denom / 1000;
}

static NSString *hex(const unsigned char *digest) {
    NSMutableString *text = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [text appendFormat:@"%02x", digest[i]];
    return text;
}

static NSString *sha256(NSData *data) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    return hex(digest);
}

// Every option that changes the compiled code is part of the key.
static NSString *library_options(MTLCompileOptions *options) {
    bool invariance = false;
    if (@available(macOS 11.0, *)) invariance = options.preserveInvariance;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    bool fast = options.fastMathEnabled;
#pragma clang diagnostic pop
    return [NSString stringWithFormat:@"%lu.%d.%d.%lu", (unsigned long)options.languageVersion,
                                      fast, invariance,
                                      (unsigned long)options.preprocessorMacros.count];
}

static NSString *library_key(NSString *source, MTLCompileOptions *options) {
    NSData *text = [source dataUsingEncoding:NSUTF8StringEncoding];
    NSData *prefix = [[library_options(options) stringByAppendingString:@"\n"]
        dataUsingEncoding:NSUTF8StringEncoding];
    CC_SHA256_CTX context;
    CC_SHA256_Init(&context);
    CC_SHA256_Update(&context, prefix.bytes, (CC_LONG)prefix.length);
    CC_SHA256_Update(&context, text.bytes, (CC_LONG)text.length);
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(digest, &context);
    return hex(digest);
}

static Hooked *originals(id device) {
    for (Class class = object_getClass(device); class; class = class_getSuperclass(class))
        for (int i = 0; i < hooked_count; i++)
            if (hooked[i].class == class) return &hooked[i];
    return NULL;
}

// The archives of a device: the one being recorded, or those of the manifest.
static id archives_for(id<MTLDevice> device);

// One caller at a time, so that a device gets one set of archives.
static id archives_of(id<MTLDevice> device) {
    @synchronized(devices) {
        return archives_for(device);
    }
}

static id archives_for(id<MTLDevice> device) {
    os_unfair_lock_lock(&lock);
    NSUInteger index = [devices indexOfObjectIdenticalTo:device];
    id result = index == NSNotFound ? nil : device_archives[index];
    os_unfair_lock_unlock(&lock);
    if (result) return result == [NSNull null] ? nil : result;

    if (recording) {
        MTLBinaryArchiveDescriptor *descriptor = [[MTLBinaryArchiveDescriptor new] autorelease];
        result = [[device newBinaryArchiveWithDescriptor:descriptor error:NULL] autorelease];
    } else {
        NSMutableArray *loaded = [NSMutableArray array];
        for (NSURL *file in archive_files) {
            MTLBinaryArchiveDescriptor *descriptor = [[MTLBinaryArchiveDescriptor new] autorelease];
            descriptor.url = file;
            NSError *error = nil;
            id<MTLBinaryArchive> archive =
                [[device newBinaryArchiveWithDescriptor:descriptor error:&error] autorelease];
            if (archive) [loaded addObject:archive];
            else
                reject([NSString stringWithFormat:@"%@: %@", file.lastPathComponent,
                                                  error.localizedDescription]);
        }
        result = loaded.count ? loaded : nil;
    }
    os_unfair_lock_lock(&lock);
    [devices addObject:device];
    [device_archives addObject:result ?: [NSNull null]];
    [recorded_pipelines addObject:@0];
    os_unfair_lock_unlock(&lock);
    return result;
}

// wgpu compiles the libraries of a pipeline and then makes its state, all on
// one thread. So the libraries a thread compiled since its last pipeline are
// that pipeline's stages, in the order vertex, fragment.
static NSMutableArray<NSString *> *thread_keys(void) {
    NSMutableDictionary *local = NSThread.currentThread.threadDictionary;
    NSMutableArray *keys = local[@"hylo.shader.keys"];
    if (!keys) local[@"hylo.shader.keys"] = keys = [NSMutableArray array];
    return keys;
}

static void record_stages(NSString *kind, NSString *label) {
    NSMutableArray<NSString *> *keys = thread_keys();
    NSDictionary *stages = @{
        @"kind" : kind,
        @"label" : label ?: @"",
        @"libraries" : [[keys copy] autorelease],
    };
    [keys removeAllObjects];
    os_unfair_lock_lock(&lock);
    [recorded_stages addObject:stages];
    os_unfair_lock_unlock(&lock);
}

static void count_recorded(id<MTLDevice> device) {
    os_unfair_lock_lock(&lock);
    NSUInteger index = [devices indexOfObjectIdenticalTo:device];
    recorded_pipelines[index] = @(recorded_pipelines[index].intValue + 1);
    os_unfair_lock_unlock(&lock);
}

static void finish(HyloLibrary *ready, id<MTLLibrary> library) {
    [prepared lock];
    ready->library = [library retain];
    ready->state = DONE;
    [prepared broadcast];
    [prepared unlock];
}

// Compile the library for a key: the Hylo compiler's source when hylo.json has
// one for it, else the source wgpu gave. A Hylo source that does not compile,
// or lacks the entry point, is rejected and wgpu's source is compiled.
static id<MTLLibrary> compile_library(id<MTLDevice> device, NSString *key, NSString *source,
                                      MTLCompileOptions *options, NSError **error) {
    LibraryFn original = originals(device)->library;
    SEL selector = @selector(newLibraryWithSource:options:error:);
    NSArray<NSString *> *replacement = replacements[key];
    if (replacement) {
        id<MTLLibrary> library = original(device, selector, replacement[0], options, NULL);
        if (library && [library.functionNames containsObject:replacement[1]]) {
            __atomic_add_fetch(&counts[LIBRARIES_HYLO], 1, __ATOMIC_RELAXED);
            return library;
        }
        [library release];
        reject([NSString stringWithFormat:@"hylo/%@.metal: did not compile", key]);
    }
    return original(device, selector, source, options, error);
}

static id library_hook(id<MTLDevice> self, SEL _cmd, NSString *source, MTLCompileOptions *options,
                       NSError **error) {
    LibraryFn original = originals(self)->library;
    if (inside || !source || !options) return original(self, _cmd, source, options, error);
    NSString *key = library_key(source, options);
    uint64_t start = mach_absolute_time();
    HyloLibrary *ready = recording ? nil : libraries[key];
    // A library belongs to the device that made it.
    if (ready && ready->device == self) {
        [prepared lock];
        // Compile it here when no thread has started it, so that asking is never
        // slower than it was. The key says that this source is the recorded one.
        bool mine = ready->state == QUEUED;
        if (mine) ready->state = COMPILING;
        while (!mine && ready->state != DONE) [prepared wait];
        [prepared unlock];
        if (mine) {
            id<MTLLibrary> library = compile_library(self, key, source, options, NULL);
            finish(ready, library);
            [library release];
        }
        __atomic_add_fetch(&counts[LIBRARY_MICROSECONDS], microseconds(start), __ATOMIC_RELAXED);
        if (ready->library) {
            __atomic_add_fetch(&counts[LIBRARIES_LOADED], 1, __ATOMIC_RELAXED);
            return [ready->library retain];
        }
        start = mach_absolute_time();
    }
    id library = compile_library(self, key, source, options, error);
    __atomic_add_fetch(&counts[LIBRARY_MICROSECONDS], microseconds(start), __ATOMIC_RELAXED);
    __atomic_add_fetch(&counts[LIBRARIES_COMPILED], 1, __ATOMIC_RELAXED);
    if (recording && library) {
        [thread_keys() addObject:key];
        os_unfair_lock_lock(&lock);
        if (!libraries[key]) [recorded_keys addObject:key];
        if (!libraries[key])
            libraries[key] = @{
                @"source" : [[source copy] autorelease],
                @"languageVersion" : @(options.languageVersion),
                @"options" : library_options(options),
            };
        os_unfair_lock_unlock(&lock);
    }
    return library;
}

static id render_hook(id<MTLDevice> self, SEL _cmd, MTLRenderPipelineDescriptor *descriptor,
                      NSError **error) {
    RenderFn original = originals(self)->render;
    if (inside || !descriptor) return original(self, _cmd, descriptor, error);
    id archives = archives_of(self);
    uint64_t start = mach_absolute_time();
    id state = nil;
    if (!recording && archives) {
        NSArray *before = [[descriptor.binaryArchives retain] autorelease];
        descriptor.binaryArchives = archives;
        inside = true;
        state = [self newRenderPipelineStateWithDescriptor:descriptor
                                                   options:MTLPipelineOptionFailOnBinaryArchiveMiss
                                                reflection:NULL
                                                     error:NULL];
        inside = false;
        descriptor.binaryArchives = before;
    }
    if (state) __atomic_add_fetch(&counts[PIPELINES_FROM_ARCHIVE], 1, __ATOMIC_RELAXED);
    else {
        state = original(self, _cmd, descriptor, error);
        __atomic_add_fetch(&counts[PIPELINES_COMPILED], 1, __ATOMIC_RELAXED);
    }
    __atomic_add_fetch(&counts[PIPELINE_MICROSECONDS], microseconds(start), __ATOMIC_RELAXED);
    if (recording) record_stages(@"render", descriptor.label);
    if (recording && state && archives &&
        [(id<MTLBinaryArchive>)archives addRenderPipelineFunctionsWithDescriptor:descriptor
                                                                           error:NULL])
        count_recorded(self);
    return state;
}

static id compute_hook(id<MTLDevice> self, SEL _cmd, MTLComputePipelineDescriptor *descriptor,
                       MTLPipelineOption options,
                       MTLAutoreleasedComputePipelineReflection *reflection, NSError **error) {
    ComputeFn original = originals(self)->compute;
    if (inside || !descriptor) return original(self, _cmd, descriptor, options, reflection, error);
    id archives = archives_of(self);
    uint64_t start = mach_absolute_time();
    id state = nil;
    if (!recording && archives) {
        NSArray *before = [[descriptor.binaryArchives retain] autorelease];
        descriptor.binaryArchives = archives;
        inside = true;
        state = original(self, _cmd, descriptor,
                         options | MTLPipelineOptionFailOnBinaryArchiveMiss, reflection, NULL);
        inside = false;
        descriptor.binaryArchives = before;
    }
    if (state) __atomic_add_fetch(&counts[PIPELINES_FROM_ARCHIVE], 1, __ATOMIC_RELAXED);
    else {
        state = original(self, _cmd, descriptor, options, reflection, error);
        __atomic_add_fetch(&counts[PIPELINES_COMPILED], 1, __ATOMIC_RELAXED);
    }
    __atomic_add_fetch(&counts[PIPELINE_MICROSECONDS], microseconds(start), __ATOMIC_RELAXED);
    if (recording) record_stages(@"compute", descriptor.label);
    if (recording && state && archives &&
        [(id<MTLBinaryArchive>)archives addComputePipelineFunctionsWithDescriptor:descriptor
                                                                            error:NULL])
        count_recorded(self);
    return state;
}

static IMP replace(Class class, SEL selector, IMP replacement) {
    Method method = class_getInstanceMethod(class, selector);
    if (!method) return NULL;
    // A method that the class inherits is added, so that other classes keep theirs.
    if (class_addMethod(class, selector, replacement, method_getTypeEncoding(method)))
        return method_getImplementation(method);
    return method_setImplementation(method, replacement);
}

static bool hook(id<MTLDevice> device) {
    Class class = object_getClass(device);
    if (originals(device)) return true;
    if (hooked_count == MAX_CLASSES) return false;
    SEL library = @selector(newLibraryWithSource:options:error:);
    SEL render = @selector(newRenderPipelineStateWithDescriptor:error:);
    SEL compute = @selector(newComputePipelineStateWithDescriptor:options:reflection:error:);
    if (![device respondsToSelector:library] || ![device respondsToSelector:render] ||
        ![device respondsToSelector:compute] ||
        ![device respondsToSelector:@selector(newBinaryArchiveWithDescriptor:error:)])
        return false;
    Hooked *entry = &hooked[hooked_count];
    entry->class = class;
    // Fill the table before a replaced method can run.
    entry->library = (LibraryFn)class_getMethodImplementation(class, library);
    entry->render = (RenderFn)class_getMethodImplementation(class, render);
    entry->compute = (ComputeFn)class_getMethodImplementation(class, compute);
    hooked_count++;
    replace(class, library, (IMP)library_hook);
    replace(class, render, (IMP)render_hook);
    replace(class, compute, (IMP)compute_hook);
    return true;
}

static NSString *system_build(void) {
    char build[64] = "";
    size_t size = sizeof(build);
    sysctlbyname("kern.osversion", build, &size, NULL, 0);
    return @(build);
}

static NSData *verified(NSDictionary *entry, NSString *name) {
    NSString *file = entry[@"file"];
    NSString *digest = entry[@"sha256"];
    if (![file isKindOfClass:NSString.class] || ![digest isKindOfClass:NSString.class] ||
        [file containsString:@".."] || [file hasPrefix:@"/"]) {
        reject([name stringByAppendingString:@": bad manifest entry"]);
        return nil;
    }
    NSData *data = [NSData dataWithContentsOfFile:[directory stringByAppendingPathComponent:file]];
    if (!data) reject([file stringByAppendingString:@": missing"]);
    else if (![sha256(data) isEqualToString:digest]) {
        reject([file stringByAppendingString:@": does not match its hash"]);
        data = nil;
    }
    return data;
}

// The options that wgpu-hal 29 sets. Any other recorded options are not prepared.
static MTLCompileOptions *options_from(NSString *text) {
    NSArray<NSString *> *parts = [text isKindOfClass:NSString.class]
                                     ? [text componentsSeparatedByString:@"."]
                                     : @[];
    if (parts.count != 4) return nil;
    MTLCompileOptions *options = [[MTLCompileOptions new] autorelease];
    options.languageVersion = (MTLLanguageVersion)parts[0].integerValue;
    if (@available(macOS 11.0, *)) options.preserveInvariance = parts[2].boolValue;
    return [library_options(options) isEqualToString:text] ? options : nil;
}

// Start making the library of one manifest entry. wgpu waits for it in library_hook.
static void prepare(id<MTLDevice> device, NSString *key, NSDictionary *entry) {
    HyloLibrary *ready = [[HyloLibrary new] autorelease];
    ready->device = [device retain];
    NSDictionary *metallib = entry[@"metallib"];
    NSDictionary *msl = entry[@"msl"];
    if ([metallib isKindOfClass:NSDictionary.class]) {
        NSData *bytes = verified(metallib, key);
        if (bytes) {
            dispatch_data_t data = dispatch_data_create(bytes.bytes, bytes.length, NULL,
                                                        DISPATCH_DATA_DESTRUCTOR_DEFAULT);
            NSError *error = nil;
            id<MTLLibrary> library = [[device newLibraryWithData:data error:&error] autorelease];
            dispatch_release(data);
            if (library) {
                libraries[key] = ready;
                return finish(ready, library);
            }
            reject([NSString stringWithFormat:@"%@: %@", metallib[@"file"],
                                              error.localizedDescription]);
        }
    }
    if (![msl isKindOfClass:NSDictionary.class]) return;
    NSData *bytes = verified(msl, key);
    if (!bytes) return;
    NSString *source = [[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] autorelease];
    MTLCompileOptions *options = options_from(entry[@"options"]);
    // The key covers the source and the options, so a prepared library is the
    // one that the same call would compile.
    if (!source || !options || ![library_key(source, options) isEqualToString:key])
        return reject([msl[@"file"] stringByAppendingString:@": does not match its key"]);
    libraries[key] = ready;
    [jobs addObject:@[ ready, source, options, key ]];
}

// Compile the recorded sources in the order of first use, a few at a time.
// The original method is called, so that these compiles are not seen as wgpu's.
static void start_jobs(void) {
    NSArray *list = [jobs copy];
    __block _Atomic NSUInteger next = 0;
    NSUInteger workers = MIN(list.count, MAX(2, NSProcessInfo.processInfo.activeProcessorCount - 2));
    dispatch_queue_t queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
    for (NSUInteger worker = 0; worker < workers; worker++)
        dispatch_async(queue, ^{
          for (NSUInteger i; (i = next++) < list.count;) {
              @autoreleasepool {
                  HyloLibrary *ready = list[i][0];
                  [prepared lock];
                  bool mine = ready->state == QUEUED;
                  if (mine) ready->state = COMPILING;
                  [prepared unlock];
                  if (!mine) continue;
                  id<MTLLibrary> library =
                      compile_library(ready->device, list[i][3], list[i][1], list[i][2], NULL);
                  finish(ready, library);
                  [library release];
              }
          }
        });
}

static void read_manifest(id<MTLDevice> device) {
    NSData *json =
        [NSData dataWithContentsOfFile:[directory stringByAppendingPathComponent:@"manifest.json"]];
    if (!json) return reject(@"manifest.json: missing");
    NSDictionary *manifest = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
    if (![manifest isKindOfClass:NSDictionary.class] ||
        ![manifest[@"version"] isEqual:@MANIFEST_VERSION])
        return reject(@"manifest.json: not a version 1 manifest");
    NSArray *entries = manifest[@"libraries"];
    for (NSDictionary *entry in [entries isKindOfClass:NSArray.class] ? entries : @[]) {
        NSString *key = [entry isKindOfClass:NSDictionary.class] ? entry[@"key"] : nil;
        if ([key isKindOfClass:NSString.class]) prepare(device, key, entry);
    }
    // Metal compiles an archive for one GPU and one system build. The libraries
    // above work on any Mac, and they are most of the compile time.
    if (![manifest[@"os"] isEqual:system_build()] || ![manifest[@"gpu"] isEqual:device.name])
        return reject([NSString stringWithFormat:@"archive built for %@ on %@, this is %@ on %@",
                                                 manifest[@"gpu"], manifest[@"os"], device.name,
                                                 system_build()]);
    entries = manifest[@"archives"];
    for (NSDictionary *entry in [entries isKindOfClass:NSArray.class] ? entries : @[]) {
        if (![entry isKindOfClass:NSDictionary.class]) continue;
        if (verified(entry, @"archive"))
            [archive_files
                addObject:[NSURL fileURLWithPath:[directory
                                                     stringByAppendingPathComponent:entry[@"file"]]]];
    }
}

// hylo.json lists the libraries that the Hylo shader compiler replaces. It is
// optional, and read when recording too, so that an archive can be recorded
// with the pipelines these libraries make.
static void read_replacements(void) {
    NSData *json =
        [NSData dataWithContentsOfFile:[directory stringByAppendingPathComponent:@"hylo.json"]];
    if (!json) return;
    NSDictionary *listed = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
    if (![listed isKindOfClass:NSDictionary.class] || ![listed[@"version"] isEqual:@1])
        return reject(@"hylo.json: not a version 1 list");
    NSArray *entries = listed[@"libraries"];
    for (NSDictionary *entry in [entries isKindOfClass:NSArray.class] ? entries : @[]) {
        NSString *key = [entry isKindOfClass:NSDictionary.class] ? entry[@"key"] : nil;
        NSString *function = key ? entry[@"entry"] : nil;
        if (![key isKindOfClass:NSString.class] || ![function isKindOfClass:NSString.class]) {
            reject(@"hylo.json: bad entry");
            continue;
        }
        NSData *bytes = verified(entry, key);
        NSString *source =
            bytes ? [[[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding] autorelease]
                  : nil;
        if (source) replacements[key] = @[ source, function ];
    }
}

/// Replace the Metal methods. Reads `directory/manifest.json`, or records into
/// `directory` when `record` is set. Returns 0 when Metal cannot be hooked.
int32_t hylo_shaders_open(const char *path, int32_t record) {
    @autoreleasepool {
        if (directory) return 0;
        NSArray<id<MTLDevice>> *all = [MTLCopyAllDevices() autorelease];
        if (!all.count) return 0;
        directory = [@(path) retain];
        recording = record != 0;
        libraries = [NSMutableDictionary new];
        archive_files = [NSMutableArray new];
        recorded_keys = [NSMutableArray new];
        replacements = [NSMutableDictionary new];
        prepared = [NSCondition new];
        jobs = [NSMutableArray new];
        devices = [NSMutableArray new];
        device_archives = [NSMutableArray new];
        recorded_pipelines = [NSMutableArray new];
        recorded_stages = [NSMutableArray new];
        int32_t installed = 0;
        for (id<MTLDevice> device in all) installed += hook(device);
        if (!installed) return 0;
        read_replacements();
        // wgpu picks the system default device, which is listed first.
        if (!recording) {
            read_manifest([MTLCreateSystemDefaultDevice() autorelease] ?: all[0]);
            start_jobs();
        }
        return 1;
    }
}

/// libraries compiled, libraries loaded, pipelines from the archive, pipelines
/// compiled, artifacts rejected, microseconds in library compiles, microseconds
/// in pipeline creation, libraries compiled from the Hylo shader compiler's source.
void hylo_shaders_counts(uint64_t *out) {
    for (int i = 0; i < COUNTS; i++) out[i] = __atomic_load_n(&counts[i], __ATOMIC_RELAXED);
}

/// Why artifacts were rejected, or an empty string.
const char *hylo_shaders_note(void) {
    return note;
}

/// Write what was recorded: the archives, each MSL source and capture.json.
int32_t hylo_shaders_save(void) {
    @autoreleasepool {
        if (!recording || !directory) return 0;
        NSFileManager *files = NSFileManager.defaultManager;
        NSString *sources = [directory stringByAppendingPathComponent:@"msl"];
        if (![files createDirectoryAtPath:sources
                  withIntermediateDirectories:YES
                                   attributes:nil
                                        error:NULL])
            return 0;
        os_unfair_lock_lock(&lock);
        NSMutableArray *listed = [NSMutableArray array];
        // In the order of first use, which is the order to prepare them in.
        for (NSString *key in recorded_keys) {
            NSDictionary *library = libraries[key];
            NSString *file = [NSString stringWithFormat:@"msl/%@.metal", key];
            [library[@"source"] writeToFile:[directory stringByAppendingPathComponent:file]
                                 atomically:YES
                                   encoding:NSUTF8StringEncoding
                                      error:NULL];
            [listed addObject:@{
                @"key" : key,
                @"msl" : file,
                @"languageVersion" : library[@"languageVersion"],
                @"options" : library[@"options"],
            }];
        }
        NSMutableArray *archives = [NSMutableArray array];
        NSString *gpu = @"";
        for (NSUInteger i = 0; i < devices.count; i++) {
            if (device_archives[i] == [NSNull null] || !recorded_pipelines[i].intValue) continue;
            NSString *file = [NSString stringWithFormat:@"pipelines.%lu.metalarchive", (unsigned long)i];
            NSURL *url = [NSURL fileURLWithPath:[directory stringByAppendingPathComponent:file]];
            if (![(id<MTLBinaryArchive>)device_archives[i] serializeToURL:url error:NULL]) continue;
            gpu = devices[i].name;
            [archives addObject:@{ @"file" : file, @"pipelines" : recorded_pipelines[i] }];
        }
        NSArray *stages = [[recorded_stages copy] autorelease];
        os_unfair_lock_unlock(&lock);
        NSDictionary *capture = @{
            @"os" : system_build(),
            @"gpu" : gpu,
            @"libraries" : listed,
            @"archives" : archives,
            @"pipelines" : stages,
        };
        NSData *json = [NSJSONSerialization dataWithJSONObject:capture
                                                       options:NSJSONWritingPrettyPrinted
                                                         error:NULL];
        return [json writeToFile:[directory stringByAppendingPathComponent:@"capture.json"]
                      atomically:YES];
    }
}

void hylo_wheel_pixels(float *x, float *y) {
    NSEvent *event = NSApp.currentEvent;
    if (event.type != NSEventTypeScrollWheel) return;
    const CGFloat notch = event.hasPreciseScrollingDeltas ? 1 : 40;
    *x = (float)(-event.scrollingDeltaX * notch);
    *y = (float)(event.scrollingDeltaY * notch);
}
