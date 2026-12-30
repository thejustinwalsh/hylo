# Render pass packets

This opt-in proof measures how much work the host can save by making one native call for up to 256 WebGPU commands. It runs offscreen on Apple silicon using the [WebGPU example](../README.md) dependencies. Run `bash packages/host/webgpu/packets/check.sh` from the root after installing the example. Set `HYLO_NATIVE_LIB` to test a different directory containing both native libraries.

The test checks TypeScript, runs the writer tests and feeds their binary fixture to the C decoder under AddressSanitizer and UndefinedBehaviorSanitizer. The Metal check compares direct and packed paths against expected pixels for both types of draw. It alternates the measurement order across ten pairs. Each number is the mean CPU recording time in microseconds per 320 commands over 50 passes. Registration, pass creation, pass end, submission and readback are outside that interval. The timings include resource lookup, packing and replay. Application frame rate and touch latency need separate tests.

## Format

Each record has six native-endian unsigned 32-bit words. Unused words are zero. A nonzero reference is the next one-based index into the packet's resource list. Zero denotes a null group or vertex buffer. A separate list maps each reference to a retained object in the host registry. The trusted host owns all native handles.

| Opcode | Arguments in order |
| --- | --- |
| 1 | pipeline reference |
| 2 | group reference, slot |
| 3 | vertex buffer reference, slot, offset, size, whole size flag |
| 4 | index buffer reference, index format, offset, size, whole size flag |
| 5 | vertex count, instance count, first vertex, first instance |
| 6 | index count, instance count, first index, signed base vertex bits, first instance |

A whole size flag of one requires a zero size word and selects `WGPU_WHOLE_SIZE`. An explicit size of zero stays zero. Dynamic offsets and ranges beyond 32 bits drain the packet and take the original direct path. The decoder checks the whole packet before dispatch. wgpu still validates the WebGPU operations in their original order.

## Metal test ownership

This is a trusted host harness with one device and one active pass. Its private registry retains up to 1,024 objects until close. Register only live objects from the fixture's device with their correct types. Each buffer has one role in the fixture. Borrow the writer only between start and end. Flush before calling the original pass directly. Callbacks are synchronous and must not reenter the writer or keep borrowed storage.

## Static Hermes integration

Set `HYLO_GPU_PACKETS=1` when building a phone kit with [kit.sh](../../../bundler/native/hermes/kit.sh). Use that kit for the app build. The switch is compiled into the kit. Kits built without it and older kits use the direct path. After changing a kit or the generated app, collect a new training profile before comparing profile-guided builds.

[The phone installer](../../runtime/hermes/packets.ts) intercepts the six methods on the pinned render pass prototype. The writer fills a reusable array in JavaScript. A full packet, a pass change, a state change such as a scissor rectangle, an error scope, destruction or pass end drains pending commands. Unregistered objects and cross-device bindings use the original WebGPU calls. The game needs no custom interface.

The [native registry](../../runtime/hermes/gpu-packets.h) borrows handles from the host's release tracker. A key combines a one-based 16-bit slot and its nonzero generation. The slot retires before the generation wraps. The writer holds the objects during recording, and release drains the packet before invalidating the key. Native replay validates all keys, kinds and command sizes before issuing calls. Uncaptured errors raised during replay reach listeners in a microtask after the borrowed storage returns. The page thread retains submission and presentation order.

The Metal checks also exercise the phone hooks via a Bun adapter for the six native functions. The test draws adjacent red and green pixels across scissor changes, releases a group explicitly and checks callback timing. The adapter exercises the recording logic without measuring Hermes performance.

## Measuring Android presentation

A physical Moto G ran a WebGPU workload with a 90 Hz display and an arm64 release build. A separate trace counted 1,482,496 commands across the six methods and 13,289 replay calls. The ratio measures only these commands. Registration, other WebGPU calls and the GPU workload still contribute to each frame.

The profile-guided comparison used the initial Hermes integration at `21481e08`. The training and optimized builds generated identical application C. Both variants used the same profiled application objects, with SIMD, fast paths and link-time optimization enabled. The native shim selected direct calls or packets. Each run held the same input and counted distinct SurfaceFlinger presentation timestamps over 65 seconds after a two-second lead-in.

| Run order | Presented FPS | 95th percentile interval | 99th percentile interval |
| --- | ---: | ---: | ---: |
| Direct | 77.46 | 22.23 ms | 22.38 ms |
| Packets | 75.36 | 22.23 ms | 22.52 ms |
| Packets | 76.76 | 22.23 ms | 22.48 ms |
| Direct | 75.73 | 22.23 ms | 22.47 ms |

The difference changed sign between pairs. This sample supports keeping direct calls as the default. Recheck with the current kit and a new profile before choosing a path for a different build. Presentation timestamps measure buffer delivery. Measuring input latency requires separate input timestamps.
