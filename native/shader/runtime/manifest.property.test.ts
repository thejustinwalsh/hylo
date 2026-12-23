import { expect, test } from "bun:test";
import fc from "fast-check";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest, type ShaderRecord } from "./manifest.ts";
import { ShaderResolver } from "./resolver.ts";

// Treat the payload as opaque bytes. The live bake test covers valid SPIR-V.
test("graph-only records preserve every payload across order, stages and shared source placeholders", () => {
  const dir = mkdtempSync(join(tmpdir(), "manifest-property-"));
  try {
    fc.assert(
      fc.property(
        fc.constantFrom("vertex" as const, "fragment" as const, "compute" as const),
        fc.array(fc.uint8Array({ minLength: 1, maxLength: 48 }), { minLength: 2, maxLength: 5 }),
        (stage, payloads) => {
          const records: ShaderRecord[] = payloads.map((bytes, i) => ({
            stage,
            graphKey: "graph-" + i,
            code: "",
            artifacts: [{ target: "vulkan", format: "spirv", bytes }],
          }));
          const options = {
            three: "0.184.0",
            artifactDir: join(dir, "artifacts"),
            manifestDir: dir,
          };
          const manifest = buildManifest(records, options);
          const reversed = buildManifest(records.toReversed(), options);
          expect(reversed.entries.toReversed()).toEqual(manifest.entries);
          const resolver = new ShaderResolver(manifest, join(dir, "manifest.json"), "vulkan");
          for (const [i, record] of records.entries()) {
            expect(resolver.byGraphKey(record.graphKey, stage)?.bytes).toEqual(payloads[i]);
            const other = stage === "compute" ? "vertex" : "compute";
            expect(resolver.byGraphKey(record.graphKey, other)).toBeNull();
          }
          expect(resolver.bySource("", stage)).toBeNull();
        },
      ),
      { seed: 271828, numRuns: 50 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
