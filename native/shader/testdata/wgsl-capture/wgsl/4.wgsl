// Three.js r184 - Node System

// directives


// structs


// uniforms

struct renderStruct {
	cameraProjectionMatrix : mat4x4<f32>,
	cameraViewMatrix : mat4x4<f32>
};
@binding( 0 ) @group( 0 )
var<uniform> render : renderStruct;

struct objectStruct {
	nodeUniform3 : f32,
	nodeUniform6 : mat4x4<f32>,
	nodeUniform7 : f32,
	nodeUniform8 : vec2<f32>,
	nodeUniform10 : vec2<f32>
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

// varyings

struct VaryingsStruct {
	@location( 0 ) nodeVarying4 : vec3<f32>,
	@location( 1 ) nodeVarying5 : vec2<f32>,
	@location( 2 ) nodeVarying6 : f32,
	@builtin( position ) builtinClipSpace : vec4<f32>
};
var<private> varyings : VaryingsStruct;

// vars
var<private> modelViewMatrix : mat4x4<f32>;
var<private> nodeVar2 : vec4<f32>;
var<private> nodeVar3 : f32;
var<private> nodeVar4 : f32;
var<private> VERTEX_nodeVar5 : vec4<f32>;
var<private> positionLocal : vec3<f32>;
var<private> v_modelViewProjection : vec4<f32>;
var<private> v_positionView : vec4<f32>;
var<private> VERTEX_v_modelViewProjection : vec4<f32>;

// codes


@vertex
fn main( @location( 0 ) position : vec3<f32>,
	@location( 1 ) uv : vec2<f32>,
	@location( 2 ) nodeAttribute0 : vec3<f32>,
	@location( 3 ) nodeAttribute1 : vec3<f32>,
	@location( 4 ) nodeAttribute2 : f32,
	@location( 5 ) nodeAttribute9 : f32 ) -> VaryingsStruct {

	// flow
	// code

	positionLocal = position;
	positionLocal = nodeAttribute0;
	varyings.nodeVarying4 = nodeAttribute1;
	varyings.nodeVarying5 = uv;
	varyings.nodeVarying6 = nodeAttribute2;
	modelViewMatrix = ( render.cameraViewMatrix * object.nodeUniform6 );
	nodeVar2 = ( modelViewMatrix * vec4<f32>( nodeAttribute0, 1.0 ) );
	nodeVar3 = cos( object.nodeUniform7 );
	nodeVar4 = sin( object.nodeUniform7 );
	v_positionView = vec4<f32>( ( nodeVar2.xy + ( mat2x2<f32>( nodeVar3, nodeVar4, ( - nodeVar4 ), nodeVar3 ) * ( ( position.xy - ( object.nodeUniform8 - vec2<f32>( 0.5 ) ) ) * ( vec2<f32>( length( object.nodeUniform6[ 0u ].xyz ), length( object.nodeUniform6[ 1u ].xyz ) ) * vec2<f32>( ( nodeAttribute9 * ( 130.51377191204136 / object.nodeUniform10.y ) ) ) ) ) ) ), nodeVar2.zw );
	VERTEX_nodeVar5 = ( render.cameraProjectionMatrix * v_positionView );
	VERTEX_v_modelViewProjection = VERTEX_nodeVar5;

	// result

	varyings.builtinClipSpace = VERTEX_v_modelViewProjection;

	return varyings;

}
