// M6: the interception rail. On native we want three.js to bind a precompiled artifact
// instead of compiling generated source. This test drives the rail against a *fake*
// backend + device (a real native wgpu device is the integration step) and proves the
// behaviour that matters: a known shader takes the precompiled path and never reaches the
// device's source compiler; an unknown shader falls through to the untouched runtime path
// (AOT is additive); and a tampered artifact fails loud rather than binding wrong bytes.
// Run: bun runtime/intercept.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ShaderRecord, buildManifest, writeManifest } from "./manifest.ts";
import { ShaderResolver } from "./resolver.ts";
import { ShaderInterceptor, installShaderInterception } from "./intercept.ts";

const FRAG = "#version 450\nlayout(location=0) out vec4 o;\nvoid main(){ o = vec4(1.0); }\n";
const spv = new Uint8Array([3, 2, 35, 7, 1, 0, 0, 0]); // SPIR-V magic + a word; stand-in payload

const records: ShaderRecord[] = [
  {
    graphKey: "tsl:gradient:v1",
    stage: "fragment",
    code: FRAG,
    name: "GradientMaterial",
    artifacts: [{ target: "vulkan", format: "spirv", bytes: spv }],
  },
];

const dir = mkdtempSync(join(tmpdir(), "hylo-intercept-"));
try {
  const manifestPath = join(dir, "shaders.manifest.json");
  writeManifest(manifestPath, buildManifest(records, { three: "0.184.0", artifactDir: dir }));

  // --- Resolver: load + sha256-verify, lookup by both keys ---
  const resolver = ShaderResolver.fromManifestFile(manifestPath, "vulkan");

  const bySrc = resolver.bySource(FRAG, "fragment");
  assert.ok(bySrc, "resolver finds the shader by generated source (createProgram seam)");
  assert.deepEqual(bySrc!.bytes, spv, "resolver returns the verified precompiled bytes");

  const byKey = resolver.byGraphKey("tsl:gradient:v1");
  assert.ok(byKey, "resolver finds the shader by graph cache key (getForRender bypass seam)");
  assert.deepEqual(byKey!.bytes, spv);

  assert.equal(resolver.bySource("something else", "fragment"), null, "unknown source resolves to null (runtime path)");
  assert.equal(resolver.byGraphKey("tsl:gradient:v1", "vertex"), null, "wrong stage resolves to null");

  // --- Device: a fake recording which path was taken ---
  const events: string[] = [];
  const device = {
    createPrecompiledModule(bytes: Uint8Array, target: string, label: string) {
      events.push(`precompiled:${target}:${label}:${bytes.length}b`);
      return { kind: "precompiled", bytes };
    },
  };
  const interceptor = new ShaderInterceptor(resolver, device);

  // Known shader -> precompiled route, device.createPrecompiledModule called.
  const hit = interceptor.createProgram({ code: FRAG, stage: "fragment", name: "GradientMaterial" });
  assert.equal(hit.route, "precompiled", "known shader takes the precompiled route");
  assert.equal(hit.target, "vulkan");
  assert.ok(hit.module, "a GPU module was produced from the precompiled artifact");
  assert.equal(events.length, 1, "device.createPrecompiledModule was called exactly once");

  // Unknown shader -> runtime route, device NOT touched by the rail.
  const miss = interceptor.createProgram({ code: "void other(){}", stage: "fragment", name: "" });
  assert.equal(miss.route, "runtime", "unknown shader falls through to the runtime path");
  assert.equal(events.length, 1, "the rail did not touch the device on a miss");

  // --- The monkey-patch: installShaderInterception on a fake three.js backend ---
  // Mirrors three.js WebGPUBackend.createProgram (three.webgpu.js:81929): the original
  // calls device.createShaderModule({code}); our patch must skip that for a known shader
  // and defer to the original for an unknown one.
  const originalCalls: string[] = [];
  const fakeBackend = {
    store: new WeakMap<object, { module?: unknown }>(),
    get(program: object) {
      let s = this.store.get(program);
      if (!s) this.store.set(program, (s = {}));
      return s;
    },
    createProgram(program: { code: string; stage: string; name: string }) {
      originalCalls.push(program.stage);
      this.get(program).module = { kind: "runtime-compiled", code: program.code };
    },
  };
  installShaderInterception(fakeBackend, interceptor);

  const knownProgram = { code: FRAG, stage: "fragment", name: "GradientMaterial" };
  fakeBackend.createProgram(knownProgram);
  assert.equal(originalCalls.length, 0, "patched backend did NOT run the original source compiler for a known shader");
  assert.equal((fakeBackend.get(knownProgram).module as { kind: string }).kind, "precompiled", "known shader bound a precompiled module");

  const unknownProgram = { code: "void other(){}", stage: "fragment", name: "" };
  fakeBackend.createProgram(unknownProgram);
  assert.equal(originalCalls.length, 1, "patched backend ran the original compiler for an unknown shader (additive fallback)");

  // --- Integrity: a tampered artifact must fail loud, not bind wrong bytes ---
  const badDir = mkdtempSync(join(tmpdir(), "hylo-intercept-bad-"));
  try {
    const badManifest = join(badDir, "shaders.manifest.json");
    const m = buildManifest(records, { three: "0.184.0", artifactDir: badDir });
    writeManifest(badManifest, m);
    // Corrupt the on-disk artifact after the digest was recorded.
    writeFileSync(join(badDir, m.entries[0]!.targets.vulkan!.file), new Uint8Array([9, 9, 9, 9]));
    const badResolver = ShaderResolver.fromManifestFile(badManifest, "vulkan");
    assert.throws(() => badResolver.bySource(FRAG, "fragment"), /sha256|integrity|digest/i, "corrupt artifact must throw, not bind");
  } finally {
    rmSync(badDir, { recursive: true, force: true });
  }

  console.log("M6 intercept PASS: precompiled hit bypasses the device compiler; miss keeps the runtime path; tamper fails loud");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
