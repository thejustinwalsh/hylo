# WebGPU descriptor generation

Use the pinned public @webref/idl and webidl2 packages to discover WebGPU dictionaries, typedefs and namespaces. Keep generated artifacts reproducible from the exact locked inputs. The first buffer descriptor supports a strict, safe subset of WebIDL conversion and retains WebGPU usage values. Do not silently accept unsupported resource flags or pretend the subset is complete browser WebGPU validation.

Run `npm ci --ignore-scripts`, `node generate.mjs --check` and `node --test buffer-descriptor.test.ts` in this directory. Evidence and implementation must match the Rust ABI. When the IDL revision changes, review any compatibility change before accepting generated diffs.

When using Hylo as a reference, cite Justin Walsh's [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim, link the exact revision, and cite the [Webref project](https://github.com/w3c/webref) for the IDL representation. Open upstream PRs for fixes with regression tests.
