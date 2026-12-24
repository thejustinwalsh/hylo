// The WGSL front end and the Metal back end, without a GPU.
//
// Run: bun native/shader/wgsl/msl.test.ts
import assert from "node:assert/strict";
import { emitMsl, readSlots, type Slots } from "./msl.ts";
import { parse } from "./parse.ts";
import { UnsupportedWgsl } from "./refuse.ts";

const slots: Slots = {
  entry: "main_",
  buffers: { object: 1 },
  textures: { map: 0 },
  samplers: { map_sampler: 0 },
};
const head = `
diagnostic( off, derivative_uniformity );
struct OutputStruct { @location( 0 ) color: vec4<f32> };
var<private> output : OutputStruct;
struct objectStruct { tint : vec3<f32>, strength : f32, direction : vec3<f32>, matrix : mat4x4<f32>, count : u32 };
@binding( 0 ) @group( 1 ) var<uniform> object : objectStruct;
@binding( 1 ) @group( 0 ) var map_sampler : sampler;
@binding( 2 ) @group( 0 ) var map : texture_2d<f32>;
var<private> total : vec3<f32>;
`;
const compile = (body: string, extra = "") =>
  emitMsl(
    parse(`${head}${extra}
@fragment
fn main( @location( 0 ) v_uv : vec2<f32>, @location( 2 ) @interpolate( flat ) v_id : u32, @builtin( front_facing ) front : bool ) -> OutputStruct {
${body}
	output.color = vec4<f32>( total, 1.0 ) * textureSample( map, map_sampler, v_uv ) * object.strength;
	return output;
}`),
    "fragment",
    slots,
  );
const refuses = (body: string, reason: RegExp, extra = "") =>
  assert.throws(
    () => compile(body, extra),
    (error) => error instanceof UnsupportedWgsl && reason.test(error.message),
  );

// The interface is the one the pipeline was made for.
let msl = compile("total = object.tint;");
assert.match(msl, /fragment hylo_Output main_\(/);
assert.match(msl, /hylo_Input varyings \[\[stage_in\]\]/);
assert.match(msl, /metal::float2 v_uv_ \[\[user\(loc0\), center_perspective\]\];/);
assert.match(msl, /uint v_id_ \[\[user\(loc2\), flat\]\];/);
assert.match(msl, /bool front_ \[\[front_facing\]\]/);
assert.match(msl, /constant objectStruct_& object_ \[\[buffer\(1\)\]\]/);
assert.match(msl, /map_ \[\[texture\(0\)\]\]/);
assert.match(msl, /metal::sampler map_sampler_ \[\[sampler\(0\)\]\]/);
assert.match(msl, /metal::float4 color_ \[\[color\(0\)\]\];/);

// A vec3 before a scalar is packed. One with four free bytes after it is not,
// and the struct is padded to WGSL's size: 12 + 4, 16, 64, 4 + 12 = 112 bytes.
assert.match(
  msl,
  /metal::packed_float3 tint_;\n    float strength_;\n    metal::float3 direction_;\n    metal::float4x4 matrix_;\n    uint count_;\n    char hylo_pad0\[12\];/,
);

// A variable is loaded into a value before the statement that reads it, and a
// private variable belongs to the entry point.
assert.match(msl, /metal::float3 total_ = \{\};/);
assert.match(msl, /metal::float3 hylo_e\d+ = object_\.tint_;\n    total_ = hylo_e\d+;/);

// Literals take the type they are used with. f32 literals are written exactly.
msl = compile("total = vec3<f32>( 1, 0.5, 3.14159265358979 ) * 2 + f32( v_id );");
assert.match(msl, /metal::float3\(1\.0, 0\.5, 3\.1415927\) \* 2\.0/);
assert.match(msl, /static_cast<float>\(v_id_\)/);

// Integers: division is guarded, a float is clamped on the way in, and signed
// arithmetic wraps.
msl = compile(
  "let a : u32 = v_id / object.count; let b = i32( object.strength ) + 1; total = vec3<f32>( f32( a ), f32( b ), 0.0 );",
);
assert.match(
  msl,
  /uint hylo_div_u32_1\(uint lhs, uint rhs\) \{\n    return lhs \/ metal::select\(rhs, uint\(1u\), rhs == 0u\);/,
);
assert.match(msl, /static_cast<int>\(metal::clamp\(hylo_e\d+, -2147483600\.0, 2147483500\.0\)\)/);
assert.match(msl, /as_type<int>\(as_type<uint>\(.*\) \+ as_type<uint>\(1\)\)/);

// Every loop is bounded, and a for loop's update runs after a continue.
msl = compile(
  "for ( var i : i32 = 0; i < 4; i++ ) { if ( i == 2 ) { continue; } total += object.tint; }",
);
assert.match(msl, /metal::uint2 hylo_bound0 = metal::uint2\(4294967295u\);/);
assert.match(msl, /if \(metal::all\(hylo_bound0 == metal::uint2\(0u\)\)\) \{ break; \}/);
assert.match(msl, /if \(!hylo_first0\) \{\n\s+int hylo_e\d+ = i_;\n\s+i_ = as_type<int>/);

// A computed index is held inside the array.
msl = compile(
  "total = vec3<f32>( table.value[ v_id ].x );",
  "struct T { value : array<vec4<f32>, 5> };\nvar<private> table : T;",
);
assert.match(msl, /table_\.value_\.inner\[metal::min\(unsigned\(v_id_\), 4u\)\]\.x/);
assert.match(msl, /struct hylo_array0 \{\n    metal::float4 inner\[5\];\n\};\nstruct T_ \{/);

// A function receives the private variables it uses, and its call is a statement.
msl = compile(
  "total = lit( 2.0 );",
  "fn lit( scale : f32 ) -> vec3<f32> { total = object.tint * scale; return total; }",
);
assert.match(
  msl,
  /metal::float3 lit_\(\n    float scale_,\n    constant objectStruct_& object_,\n    metal::float3& total_\n\) \{/,
);
assert.match(msl, /metal::float3 hylo_e\d+ = lit_\(2\.0, object_, total_\);/);

// The right side of && runs only when it is needed.
msl = compile(
  "if ( front && lit( 1.0 ).x > 0.0 ) { discard; }",
  "fn lit( scale : f32 ) -> vec3<f32> { total = object.tint * scale; return total; }",
);
assert.match(
  msl,
  /bool hylo_e\d+ = front_;\n    if \(hylo_e\d+\) \{\n        metal::float3 hylo_e\d+ = lit_/,
);
assert.match(msl, /metal::discard_fragment\(\);/);

// What the compiler does not know, it refuses.
refuses("total = vec3<f32>( mystery( 1.0 ) );", /function mystery/);
refuses(
  "total = vec3<f32>( textureLoad( map, vec2<i32>( 0, 0 ), 0 ).xyz );",
  /function textureLoad/,
);
refuses(
  "total = vec3<f32>( 1.0 ) + vec3<f32>( f32( v_id % 3 ) ) + vec2<f32>( 1.0 );",
  /vector sizes/,
);
refuses(
  "total = again( 1.0 );",
  /recursive/,
  "fn again( x : f32 ) -> vec3<f32> { return again( x ); }",
);
refuses("total = object.tint * 1u;", /do not match/);
assert.throws(() => parse("override scale : f32 = 1.0;"), UnsupportedWgsl);
assert.throws(() => parse("enable f16;"), UnsupportedWgsl);
// A slot the recorded library has and the module does not, such as naga's
// buffer of array sizes, means the two do not have the same interface.
assert.throws(
  () =>
    emitMsl(
      parse(
        `${head}@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>( object.tint, 1.0 ); }`,
      ),
      "fragment",
      { ...slots, buffers: { object: 1, _buffer_sizes: 24 }, textures: {}, samplers: {} },
    ),
  /binds _buffer_sizes/,
);
assert.throws(
  () =>
    emitMsl(
      parse(
        `${head}@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>( object.tint, 1.0 ); }`,
      ),
      "fragment",
      { entry: "main_", buffers: {}, textures: {}, samplers: {} },
    ),
  /no buffer slot for object/,
);

// Slots are read from the signature that naga wrote. A name that ends in a
// digit has an underscore there.
const recorded = readSlots(
  `fragment main_Output main_(\n  main_Input varyings [[stage_in]]\n, metal::sampler nodeUniform0_sampler [[sampler(2)]]\n, metal::texture2d<float, metal::access::sample> nodeUniform0_ [[texture(3)]]\n, constant objectStruct& object [[buffer(1)]]\n) {\n}`,
  "fragment",
);
assert.deepEqual(recorded, {
  entry: "main_",
  buffers: { object: 1 },
  textures: { nodeUniform0_: 3 },
  samplers: { nodeUniform0_sampler: 2 },
});
assert.throws(() => readSlots("vertex X main_(\n) {\n}", "fragment"), UnsupportedWgsl);

console.log(
  "PASS wgsl: interface, layout, loads, literals, integers, loops, indexes, calls, refusals",
);
