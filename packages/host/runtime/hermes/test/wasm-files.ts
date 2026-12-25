// wasm-files.ts <three.js folder> <output folder>: a mesh that Draco compressed, for wasm.ts.
const [three, out] = process.argv.slice(2);
const Encoder = require(`${three}/examples/jsm/libs/draco/draco_encoder.js`);
const draco = Encoder();
const rings = 160;
const positions = new Float32Array((rings + 1) * (rings + 1) * 3);
const indices = new Uint32Array(rings * rings * 6);
for (let y = 0, at = 0, i = 0; y <= rings; y++)
  for (let x = 0; x <= rings; x++, at += 3) {
    const a = (y / rings) * Math.PI;
    const b = (x / rings) * Math.PI * 2;
    const r = 1 + 0.1 * Math.sin(a * 9) * Math.cos(b * 7);
    positions.set(
      [r * Math.sin(a) * Math.cos(b), r * Math.cos(a), r * Math.sin(a) * Math.sin(b)],
      at,
    );
    if (y === rings || x === rings) continue;
    const n = y * (rings + 1) + x;
    indices.set([n, n + 1, n + rings + 1, n + 1, n + rings + 2, n + rings + 1], i);
    i += 6;
  }
const mesh = new draco.Mesh();
const builder = new draco.MeshBuilder();
builder.AddFacesToMesh(mesh, indices.length / 3, indices);
builder.AddFloatAttributeToMesh(mesh, draco.POSITION, positions.length / 3, 3, positions);
const encoder = new draco.Encoder();
encoder.SetSpeedOptions(5, 5);
encoder.SetEncodingMethod(draco.MESH_EDGEBREAKER_ENCODING);
const result = new draco.DracoInt8Array();
const size = encoder.EncodeMeshToDracoBuffer(mesh, result);
const bytes = new Int8Array(size);
for (let i = 0; i < size; i++) bytes[i] = result.GetValue(i);
await Bun.write(`${out}/mesh.drc`, bytes);
console.log(`${out}/mesh.drc: ${size} bytes for ${positions.length / 3} vertices`);
export {};
