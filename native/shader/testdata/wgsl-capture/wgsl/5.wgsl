// Three.js r184 - Node System

// global
diagnostic( off, derivative_uniformity );


// structs

struct OutputStruct {
	@location( 0 ) color: vec4<f32>
};
var<private> output : OutputStruct;

// uniforms

struct objectStruct {
	nodeUniform3 : f32,
	nodeUniform6 : mat4x4<f32>,
	nodeUniform7 : f32,
	nodeUniform8 : vec2<f32>,
	nodeUniform10 : vec2<f32>
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

// vars
var<private> DiffuseColor : vec4<f32>;
var<private> nodeVar0 : f32;
var<private> Output : vec4<f32>;
var<private> nodeVar1 : vec4<f32>;

// codes


@fragment
fn main( @location( 0 ) nodeVarying4 : vec3<f32>,
	@location( 1 ) nodeVarying5 : vec2<f32>,
	@location( 2 ) nodeVarying6 : f32 ) -> OutputStruct {

	// flow
	// code

	nodeVar0 = ( 1.0 - smoothstep( 0.05, 0.5, length( ( nodeVarying5 - vec2<f32>( 0.5 ) ) ) ) );
	DiffuseColor = vec4<f32>( ( nodeVarying4 * vec3<f32>( ( ( nodeVar0 * 1.4 ) + 0.6 ) ) ), 1.0 );
	DiffuseColor.w = ( DiffuseColor.w * ( nodeVar0 * nodeVarying6 ) );

	if ( ( DiffuseColor.w <= object.nodeUniform3 ) ) {

		discard;
		

	}

	nodeVar1 = max( vec4<f32>( DiffuseColor.xyz, DiffuseColor.w ), vec4<f32>( 0.0 ) );
	Output = nodeVar1;

	// result

	output.color = nodeVar1;

	return output;

}
