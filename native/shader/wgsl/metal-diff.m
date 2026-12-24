// Renders two Metal fragment shaders with the same inputs and compares every
// pixel. One is the library naga made for a WGSL module, the other is the Hylo
// compiler's. Both are compiled from source here, with the recorded options.
//
// Usage: metal-diff <jobs.json>   (written by verify.ts)
// Prints one JSON line for each job.
//
// Each input set fills every buffer of the fragment function with seeded random
// numbers, and gives every texture seeded random texels with mip levels. A
// generated vertex function varies each varying across the target. The colour
// targets are 32-bit float, so no difference is rounded away.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

static uint64_t rng_state;
static uint32_t rng(void) {
    rng_state ^= rng_state << 13;
    rng_state ^= rng_state >> 7;
    rng_state ^= rng_state << 17;
    return (uint32_t)(rng_state >> 16);
}
static float unit(void) { return (float)(rng() & 0xffffff) / (float)0x1000000; }

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static id<MTLLibrary> compile(id<MTLDevice> device, NSString *source, NSString *text,
                              double *milliseconds, NSString **failure) {
    NSArray<NSString *> *parts = [text componentsSeparatedByString:@"."];
    MTLCompileOptions *options = [MTLCompileOptions new];
    if (parts.count == 4) {
        options.languageVersion = (MTLLanguageVersion)parts[0].integerValue;
        options.fastMathEnabled = parts[1].boolValue;
        options.preserveInvariance = parts[2].boolValue;
    }
    NSError *error = nil;
    NSDate *start = [NSDate date];
    id<MTLLibrary> library = [device newLibraryWithSource:source options:options error:&error];
    if (milliseconds) *milliseconds = -start.timeIntervalSinceNow * 1000;
    if (!library && failure) *failure = error.localizedDescription;
    return library;
}
#pragma clang diagnostic pop

typedef struct {
    id<MTLRenderPipelineState> state;
    MTLRenderPipelineReflection *reflection;
} Pipeline;

static Pipeline pipeline(id<MTLDevice> device, id<MTLFunction> vertex, id<MTLFunction> fragment,
                         NSUInteger targets, MTLPixelFormat format, NSString **failure) {
    MTLRenderPipelineDescriptor *descriptor = [MTLRenderPipelineDescriptor new];
    descriptor.vertexFunction = vertex;
    descriptor.fragmentFunction = fragment;
    for (NSUInteger i = 0; i < targets; i++) descriptor.colorAttachments[i].pixelFormat = format;
    descriptor.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
    NSError *error = nil;
    MTLRenderPipelineReflection *reflection = nil;
    Pipeline made = {0};
    made.state = [device newRenderPipelineStateWithDescriptor:descriptor
                                                      options:MTLPipelineOptionBindingInfo |
                                                              MTLPipelineOptionBufferTypeInfo
                                                   reflection:&reflection
                                                        error:&error];
    made.reflection = reflection;
    if (!made.state && failure) *failure = error.localizedDescription;
    return made;
}

static id<MTLTexture> random_texture(id<MTLDevice> device, id<MTLCommandQueue> queue,
                                     MTLTextureType type) {
    const NSUInteger size = 64;
    MTLTextureDescriptor *descriptor =
        type == MTLTextureTypeCube
            ? [MTLTextureDescriptor textureCubeDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                    size:size
                                                               mipmapped:YES]
            : [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                 width:size
                                                                height:size
                                                             mipmapped:YES];
    descriptor.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
    id<MTLTexture> texture = [device newTextureWithDescriptor:descriptor];
    NSMutableData *texels = [NSMutableData dataWithLength:size * size * 4];
    for (NSUInteger slice = 0; slice < (type == MTLTextureTypeCube ? 6 : 1); slice++) {
        uint8_t *bytes = texels.mutableBytes;
        // Smooth in one direction and noisy in the other, so filtering matters.
        for (NSUInteger i = 0; i < size * size * 4; i++)
            bytes[i] = (uint8_t)((i / 4 % size) * 3 + (rng() & 63));
        [texture replaceRegion:MTLRegionMake2D(0, 0, size, size)
                   mipmapLevel:0
                         slice:slice
                     withBytes:bytes
                   bytesPerRow:size * 4
                 bytesPerImage:0];
    }
    id<MTLCommandBuffer> commands = [queue commandBuffer];
    id<MTLBlitCommandEncoder> blit = [commands blitCommandEncoder];
    [blit generateMipmapsForTexture:texture];
    [blit endEncoding];
    [commands commit];
    [commands waitUntilCompleted];
    return texture;
}

// One set of inputs, shared by both shaders.
typedef struct {
    id<MTLBuffer> varyings;
    NSMutableDictionary<NSNumber *, id<MTLBuffer>> *buffers;
    NSMutableDictionary<NSNumber *, id<MTLTexture>> *textures;
    id<MTLSamplerState> sampler;
    bool clockwise;
} Inputs;

static bool same_bindings(MTLRenderPipelineReflection *a, MTLRenderPipelineReflection *b,
                          NSString **failure) {
    NSMutableDictionary *seen = [NSMutableDictionary dictionary];
    for (id<MTLBinding> binding in a.fragmentBindings) {
        NSString *key = [NSString stringWithFormat:@"%lu.%lu", (unsigned long)binding.type,
                                                   (unsigned long)binding.index];
        NSUInteger size = binding.type == MTLBindingTypeBuffer
                              ? ((id<MTLBufferBinding>)binding).bufferDataSize
                              : 0;
        seen[key] = @(size);
    }
    for (id<MTLBinding> binding in b.fragmentBindings) {
        if (!binding.used) continue;
        NSString *key = [NSString stringWithFormat:@"%lu.%lu", (unsigned long)binding.type,
                                                   (unsigned long)binding.index];
        NSUInteger size = binding.type == MTLBindingTypeBuffer
                              ? ((id<MTLBufferBinding>)binding).bufferDataSize
                              : 0;
        // A slot that only one of them reads is fine. A buffer of another size is not.
        if (seen[key] && [seen[key] unsignedIntegerValue] != size) {
            *failure = [NSString stringWithFormat:@"buffer %@ is %lu bytes in one and %@ in the other",
                                                  key, (unsigned long)size, seen[key]];
            return false;
        }
    }
    return true;
}

static void add_inputs(id<MTLDevice> device, id<MTLCommandQueue> queue, Inputs *inputs,
                       MTLRenderPipelineReflection *reflection, float range) {
    for (id<MTLBinding> binding in reflection.fragmentBindings) {
        NSNumber *index = @(binding.index);
        if (binding.type == MTLBindingTypeBuffer && !inputs->buffers[index]) {
            NSUInteger size = MAX(((id<MTLBufferBinding>)binding).bufferDataSize, 16);
            id<MTLBuffer> buffer = [device newBufferWithLength:size
                                                       options:MTLResourceStorageModeShared];
            float *values = buffer.contents;
            // A negative range asks for values from zero up to its size, as colours
            // and strengths are. A positive one gives both signs.
            for (NSUInteger i = 0; i < size / 4; i++)
                values[i] = range < 0 ? unit() * -range : (unit() * 2 - 1) * range;
            inputs->buffers[index] = buffer;
        } else if (binding.type == MTLBindingTypeTexture && !inputs->textures[index]) {
            inputs->textures[index] =
                random_texture(device, queue, ((id<MTLTextureBinding>)binding).textureType);
        }
    }
}

static NSArray<id<MTLTexture>> *draw(id<MTLDevice> device, id<MTLCommandQueue> queue,
                                     Pipeline made, Inputs *inputs, NSUInteger targets,
                                     NSUInteger size, MTLPixelFormat format, NSUInteger draws,
                                     double *gpu_milliseconds) {
    NSMutableArray<id<MTLTexture>> *colors = [NSMutableArray array];
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    for (NSUInteger i = 0; i < targets; i++) {
        MTLTextureDescriptor *descriptor =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format
                                                               width:size
                                                              height:size
                                                           mipmapped:NO];
        descriptor.usage = MTLTextureUsageRenderTarget;
        descriptor.storageMode = MTLStorageModeShared;
        [colors addObject:[device newTextureWithDescriptor:descriptor]];
        pass.colorAttachments[i].texture = colors[i];
        pass.colorAttachments[i].loadAction = MTLLoadActionClear;
        pass.colorAttachments[i].clearColor = MTLClearColorMake(0.25, 0.5, 0.75, 1);
        pass.colorAttachments[i].storeAction = MTLStoreActionStore;
    }
    MTLTextureDescriptor *depth =
        [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
                                                           width:size
                                                          height:size
                                                       mipmapped:NO];
    depth.usage = MTLTextureUsageRenderTarget;
    depth.storageMode = MTLStorageModePrivate;
    pass.depthAttachment.texture = [device newTextureWithDescriptor:depth];
    pass.depthAttachment.loadAction = MTLLoadActionClear;
    pass.depthAttachment.storeAction = MTLStoreActionDontCare;
    id<MTLCommandBuffer> commands = [queue commandBuffer];
    id<MTLRenderCommandEncoder> encoder = [commands renderCommandEncoderWithDescriptor:pass];
    [encoder setRenderPipelineState:made.state];
    [encoder setCullMode:MTLCullModeNone];
    [encoder setFrontFacingWinding:inputs->clockwise ? MTLWindingClockwise
                                                     : MTLWindingCounterClockwise];
    [encoder setVertexBuffer:inputs->varyings offset:0 atIndex:0];
    for (id<MTLBinding> binding in made.reflection.fragmentBindings) {
        NSNumber *index = @(binding.index);
        if (binding.type == MTLBindingTypeBuffer)
            [encoder setFragmentBuffer:inputs->buffers[index] offset:0 atIndex:binding.index];
        else if (binding.type == MTLBindingTypeTexture)
            [encoder setFragmentTexture:inputs->textures[index] atIndex:binding.index];
        else if (binding.type == MTLBindingTypeSampler)
            [encoder setFragmentSamplerState:inputs->sampler atIndex:binding.index];
    }
    for (NSUInteger i = 0; i < draws; i++)
        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
    [encoder endEncoding];
    [commands commit];
    [commands waitUntilCompleted];
    if (gpu_milliseconds) *gpu_milliseconds = (commands.GPUEndTime - commands.GPUStartTime) * 1000;
    return colors;
}

static double median(NSMutableArray<NSNumber *> *values) {
    [values sortUsingSelector:@selector(compare:)];
    return values.count ? values[values.count / 2].doubleValue : 0;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc < 2) return 2;
        NSArray *jobs = [NSJSONSerialization
            JSONObjectWithData:[NSData dataWithContentsOfFile:@(argv[1])]
                       options:0
                         error:NULL];
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        id<MTLCommandQueue> queue = [device newCommandQueue];
        if (!device || ![jobs isKindOfClass:NSArray.class]) return 2;
        for (NSDictionary *job in jobs) {
            @autoreleasepool {
                NSMutableDictionary *report = [NSMutableDictionary dictionary];
                report[@"name"] = job[@"name"];
                NSString *failure = nil;
                NSString *read[3];
                NSArray *files = @[ job[@"naga"], job[@"hylo"], job[@"vertex"] ];
                for (int i = 0; i < 3; i++)
                    read[i] = [NSString stringWithContentsOfFile:files[i]
                                                        encoding:NSUTF8StringEncoding
                                                           error:NULL];
                double compile_ms[2] = {0, 0};
                id<MTLLibrary> naga = compile(device, read[0], job[@"options"], NULL, &failure);
                id<MTLLibrary> hylo =
                    naga ? compile(device, read[1], job[@"options"], NULL, &failure) : nil;
                id<MTLLibrary> stage =
                    hylo ? compile(device, read[2], job[@"options"], NULL, &failure) : nil;
                id<MTLFunction> vertex = [stage newFunctionWithName:@"hylo_vertex"];
                id<MTLFunction> functions[2] = {[naga newFunctionWithName:job[@"entry"]],
                                                [hylo newFunctionWithName:job[@"entry"]]};
                NSUInteger targets = [job[@"targets"] unsignedIntegerValue];
                Pipeline made[2] = {{0}, {0}};
                Pipeline timed[2] = {{0}, {0}};
                if (vertex && functions[0] && functions[1]) {
                    for (int i = 0; i < 2 && !failure; i++) {
                        made[i] = pipeline(device, vertex, functions[i], targets,
                                           MTLPixelFormatRGBA32Float, &failure);
                        timed[i] = pipeline(device, vertex, functions[i], targets,
                                            MTLPixelFormatRGBA16Float, &failure);
                    }
                } else if (!failure)
                    failure = @"a function is missing";
                if (!failure) same_bindings(made[0].reflection, made[1].reflection, &failure);
                if (failure) {
                    report[@"error"] = failure;
                } else {
                    // Time the front end again, now that neither source is new to it.
                    for (int round = 0; round < 3; round++)
                        for (int i = 0; i < 2; i++) {
                            double ms = 0;
                            // A new function makes the source new, so nothing is cached.
                            NSString *fresh = [read[i]
                                stringByAppendingFormat:@"\nfloat hylo_fresh%d_%u() { return %u.0; }\n",
                                                        round, rng(), rng()];
                            compile(device, fresh, job[@"options"], &ms, NULL);
                            if (round == 0 || ms < compile_ms[i]) compile_ms[i] = ms;
                        }
                    NSUInteger varying_floats = [job[@"varyingFloats"] unsignedIntegerValue];
                    NSArray<NSNumber *> *ranges = job[@"ranges"];
                    NSUInteger identical = 0, finite = 0, pixels = 0, varied = 0;
                    double worst = 0;
                    NSUInteger differing = 0;
                    for (NSUInteger set = 0; set < ranges.count; set++) {
                        rng_state = 0x9E3779B97F4A7C15ull * (set + 1) ^ [job[@"seed"] unsignedLongLongValue];
                        float range = ranges[set].floatValue;
                        Inputs inputs = {0};
                        inputs.buffers = [NSMutableDictionary dictionary];
                        inputs.textures = [NSMutableDictionary dictionary];
                        inputs.clockwise = set & 1;
                        MTLSamplerDescriptor *sampler = [MTLSamplerDescriptor new];
                        sampler.minFilter = sampler.magFilter = MTLSamplerMinMagFilterLinear;
                        sampler.mipFilter = MTLSamplerMipFilterLinear;
                        sampler.sAddressMode = sampler.tAddressMode = MTLSamplerAddressModeRepeat;
                        inputs.sampler = [device newSamplerStateWithDescriptor:sampler];
                        // For each float of a varying: its value at the corner, and its change
                        // across and down the target.
                        inputs.varyings = [device newBufferWithLength:MAX(varying_floats, 1) * 12 + 16
                                                              options:MTLResourceStorageModeShared];
                        float *values = inputs.varyings.contents;
                        for (NSUInteger i = 0; i < MAX(varying_floats, 1) * 3; i++)
                            values[i] = (unit() * 2 - 1) * (i % 3 ? fabsf(range) * 0.5f : fabsf(range));
                        add_inputs(device, queue, &inputs, made[0].reflection, range);
                        add_inputs(device, queue, &inputs, made[1].reflection, range);
                        const NSUInteger size = 64;
                        NSArray<id<MTLTexture>> *a =
                            draw(device, queue, made[0], &inputs, targets, size,
                                 MTLPixelFormatRGBA32Float, 1, NULL);
                        NSArray<id<MTLTexture>> *b =
                            draw(device, queue, made[1], &inputs, targets, size,
                                 MTLPixelFormatRGBA32Float, 1, NULL);
                        bool equal = true;
                        for (NSUInteger target = 0; target < targets; target++) {
                            NSMutableData *left = [NSMutableData dataWithLength:size * size * 16];
                            NSMutableData *right = [NSMutableData dataWithLength:size * size * 16];
                            MTLRegion all = MTLRegionMake2D(0, 0, size, size);
                            [a[target] getBytes:left.mutableBytes bytesPerRow:size * 16 fromRegion:all mipmapLevel:0];
                            [b[target] getBytes:right.mutableBytes bytesPerRow:size * 16 fromRegion:all mipmapLevel:0];
                            const float *x = left.bytes, *y = right.bytes;
                            const uint32_t *xb = left.bytes, *yb = right.bytes;
                            bool changes = false;
                            for (NSUInteger i = 0; i < size * size * 4; i++) {
                                pixels++;
                                if (isfinite(x[i])) finite++;
                                if (xb[i] != xb[i % 4]) changes = true;
                                if (xb[i] == yb[i] || (isnan(x[i]) && isnan(y[i]))) continue;
                                equal = false;
                                differing++;
                                double gap = fabs((double)x[i] - (double)y[i]);
                                if (!(gap <= worst)) worst = isfinite(gap) ? gap : INFINITY;
                            }
                            if (changes) varied++;
                        }
                        if (equal) identical++;
                    }
                    // GPU time: many full-target draws, the two shaders taking turns.
                    rng_state = 0xC0FFEEull ^ [job[@"seed"] unsignedLongLongValue];
                    Inputs inputs = {0};
                    inputs.buffers = [NSMutableDictionary dictionary];
                    inputs.textures = [NSMutableDictionary dictionary];
                    MTLSamplerDescriptor *sampler = [MTLSamplerDescriptor new];
                    sampler.minFilter = sampler.magFilter = MTLSamplerMinMagFilterLinear;
                    sampler.mipFilter = MTLSamplerMipFilterLinear;
                    inputs.sampler = [device newSamplerStateWithDescriptor:sampler];
                    inputs.varyings = [device newBufferWithLength:MAX(varying_floats, 1) * 12 + 16
                                                          options:MTLResourceStorageModeShared];
                    float *values = inputs.varyings.contents;
                    for (NSUInteger i = 0; i < MAX(varying_floats, 1) * 3; i++) values[i] = unit();
                    add_inputs(device, queue, &inputs, timed[0].reflection, 1);
                    add_inputs(device, queue, &inputs, timed[1].reflection, 1);
                    NSMutableArray<NSNumber *> *gpu[2] = {[NSMutableArray array],
                                                         [NSMutableArray array]};
                    NSUInteger rounds = [job[@"timingRounds"] unsignedIntegerValue];
                    for (NSUInteger round = 0; round < rounds + 1; round++)
                        for (int i = 0; i < 2; i++) {
                            int which = (round & 1) ? 1 - i : i;
                            double ms = 0;
                            @autoreleasepool {
                                draw(device, queue, timed[which], &inputs, targets, 1024,
                                     MTLPixelFormatRGBA16Float, 16, &ms);
                            }
                            if (round) [gpu[which] addObject:@(ms)];
                        }
                    report[@"sets"] = @(ranges.count);
                    report[@"identicalSets"] = @(identical);
                    report[@"differingValues"] = @(differing);
                    report[@"worstDifference"] = isfinite(worst) ? @(worst) : @"not finite";
                    report[@"finiteShare"] = @(pixels ? (double)finite / pixels : 0);
                    report[@"variedTargets"] = @(varied);
                    report[@"compileMs"] = @[ @(compile_ms[0]), @(compile_ms[1]) ];
                    if (rounds) {
                        report[@"gpuMs"] = @[ @(median(gpu[0])), @(median(gpu[1])) ];
                        report[@"gpuMsRange"] = @[
                            gpu[0].firstObject, gpu[0].lastObject, gpu[1].firstObject, gpu[1].lastObject
                        ];
                    }
                }
                NSData *line = [NSJSONSerialization dataWithJSONObject:report options:0 error:NULL];
                fwrite(line.bytes, 1, line.length, stdout);
                fputc('\n', stdout);
                fflush(stdout);
            }
        }
    }
    return 0;
}
