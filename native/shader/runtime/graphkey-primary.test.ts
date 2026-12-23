// M8: graphKey-primary binding, wired through a real device adapter. The graph cache key is
// the robust key (structure, not source text — survives three.js codegen-formatting changes);
// the source hash is the fallback. Proves: a graphKey hit binds even when the source wouldn't
// match; a graphKey miss falls back to the source hash; both miss → runtime; and the patched
// backend binds graphKey-primary at the createProgram seam through the SPIR-V adapter.
// Run: bun native/shader/runtime/graphkey-primary.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ShaderRecord, buildManifest, writeManifest } from "./manifest.ts";
import { ShaderResolver } from "./resolver.ts";
import { GraphKeyIndex, ShaderInterceptor, installShaderInterception } from "./intercept.ts";
import { spirvModuleDevice } from "./devices.ts";

const REAL_SOURCE = "#version 450\nvoid main(){ /* the source three.js generated */ }\n";
const spv = new Uint8Array([3, 2, 35, 7, 1, 0, 0, 0]); // SPIR-V magic + a word

const records: ShaderRecord[] = [
  { graphKey: "G1", stage: "fragment", code: REAL_SOURCE, name: "Grad", artifacts: [{ target: "vulkan", format: "spirv", bytes: spv }] },
];

const dir = mkdtempSync(join(tmpdir(), "hylo-gk-"));
try {
  const manifestPath = join(dir, "shaders.manifest.json");
  writeManifest(manifestPath, buildManifest(records, { three: "0.184.0", artifactDir: dir }));
  const resolver = ShaderResolver.fromManifestFile(manifestPath, "vulkan");

  // Real device adapter: SPIR-V bytes → Uint32Array words. Record what it bound.
  const bound: { code: Uint32Array; label?: string }[] = [];
  const device = spirvModuleDevice({
    createShaderModule(d) {
      bound.push(d);
      return { kind: "spirv-module", words: d.code };
    },
  });
  const interceptor = new ShaderInterceptor(resolver, device);

  // 1. graphKey hit binds — no source needed at all (the primary, robust path).
  const a = interceptor.bindShader({ graphKey: "G1", stage: "fragment", name: "Grad" });
  assert.equal(a.route, "precompiled", "graphKey hit binds precompiled");
  assert.ok((a as { module: { kind: string } }).module.kind === "spirv-module", "bound via the real SPIR-V adapter");
  assert.equal(bound.length, 1, "device.createShaderModule called once");
  assert.equal(bound[0]!.code[0], 0x07230203, "SPIR-V magic reached the device as a word");

  // 2. graphKey hit wins even when the source would NOT match (graphKey is primary).
  const b = interceptor.bindShader({ graphKey: "G1", code: "totally different source", stage: "fragment" });
  assert.equal(b.route, "precompiled", "graphKey beats a non-matching source");

  // 3. graphKey miss → fall back to the source hash.
  const c = interceptor.bindShader({ graphKey: "MISS", code: REAL_SOURCE, stage: "fragment" });
  assert.equal(c.route, "precompiled", "source-hash fallback binds when graphKey misses");

  // 4. both miss → runtime path (additive).
  const d = interceptor.bindShader({ graphKey: "MISS", code: "unknown source", stage: "fragment" });
  assert.equal(d.route, "runtime", "graphKey miss + source miss → runtime");

  // 5. The patched backend binds graphKey-primary at the createProgram seam: a program whose
  //    CODE doesn't match the manifest still binds because graphKeyOf resolves G1.
  const original: string[] = [];
  const backend = {
    store: new WeakMap<object, { module?: unknown }>(),
    get(p: object) {
      let s = this.store.get(p);
      if (!s) this.store.set(p, (s = {}));
      return s;
    },
    createProgram(p: { code: string; stage: string; name: string }) {
      original.push(p.stage);
      this.get(p).module = { kind: "runtime-compiled" };
    },
  };
  installShaderInterception(backend, interceptor, { graphKeyOf: () => "G1" });
  const prog = { code: "DIFFERENT — would miss by source", stage: "fragment" as const, name: "Grad" };
  backend.createProgram(prog);
  assert.equal(original.length, 0, "original source compiler NOT called — graphKey bound it");
  assert.equal((backend.get(prog).module as { kind: string }).kind, "spirv-module", "graphKey-primary bound the precompiled module at the seam");

  // 6. GraphKeyIndex bridges the two seams: record(source→graphKey) at getForRender, then
  //    graphKeyOf resolves it at createProgram even when the source text wouldn't match.
  const index = new GraphKeyIndex();
  index.record("the generated source three.js built", "G1");
  assert.equal(index.graphKeyOf({ code: "the generated source three.js built", stage: "fragment", name: "" }), "G1");
  assert.equal(index.graphKeyOf({ code: "never recorded", stage: "fragment", name: "" }), undefined);
  const backend2 = {
    store: new WeakMap<object, { module?: unknown }>(),
    get(p: object) { let s = this.store.get(p); if (!s) this.store.set(p, (s = {})); return s; },
    createProgram(p: { code: string; stage: string; name: string }) { this.get(p).module = { kind: "runtime-compiled" }; },
  };
  installShaderInterception(backend2, interceptor, { graphKeyOf: index.graphKeyOf });
  const prog2 = { code: "the generated source three.js built", stage: "fragment" as const, name: "Grad" };
  backend2.createProgram(prog2);
  assert.equal((backend2.get(prog2).module as { kind: string }).kind, "spirv-module", "GraphKeyIndex routed the bind graphKey-primary");

  console.log("M8 graphKey-primary PASS: graphKey beats non-matching source, source-hash is the fallback, GraphKeyIndex bridges the seams, bound through the real SPIR-V adapter");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
