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

## Ownership and scope

This is a trusted host harness with one device and one active pass. Its private registry retains up to 1,024 objects until close. Register only live objects from the fixture's device with their correct types. Each buffer has one role in the fixture. Borrow the writer only between start and end. Flush before calling the original pass directly. Callbacks are synchronous and must not reenter the writer or keep borrowed storage.

The shipping host remains unchanged. Integrating with arbitrary pages requires device and lifetime checks, release and error-scope barriers, and switching safely between passes. The proof does no draw reordering or asynchronous submission.
