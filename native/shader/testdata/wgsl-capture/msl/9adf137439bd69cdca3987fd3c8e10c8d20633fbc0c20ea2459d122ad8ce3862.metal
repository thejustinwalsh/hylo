// language: metal3.2
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint buffer_size15;
    uint buffer_size14;
};

struct renderStruct {
    metal::float4x4 cameraProjectionMatrix;
    metal::float4x4 cameraViewMatrix;
    metal::packed_float3 nodeUniform8_;
    float nodeUniform9_;
    float nodeUniform10_;
    char _pad5[12];
    metal::float3 nodeUniform6_;
};
struct objectStruct {
    metal::packed_float3 nodeUniform0_;
    float nodeUniform1_;
    metal::packed_float3 nodeUniform2_;
    float nodeUniform3_;
    metal::float3x3 nodeUniform5_;
    metal::float4x4 nodeUniform7_;
};
struct VaryingsStruct {
    metal::float3 v_positionView;
    metal::float3 v_normalViewGeometry;
    metal::float4 builtinClipSpace;
};
metal::float3 unpackFloat32x3_(uint b0, uint b1, uint b2, uint b3, uint b4, uint b5, uint b6, uint b7, uint b8, uint b9, uint b10, uint b11) {
    return metal::float3(as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0), as_type<float>(b7 << 24 | b6 << 16 | b5 << 8 | b4), as_type<float>(b11 << 24 | b10 << 16 | b9 << 8 | b8));
}

struct main_Output {
    metal::float3 v_positionView [[user(loc0), center_perspective]];
    metal::float3 v_normalViewGeometry [[user(loc1), center_perspective]];
    metal::float4 builtinClipSpace [[position]];
};
struct vb_15_type { metal::uchar data[12]; };
struct vb_14_type { metal::uchar data[12]; };
vertex main_Output main_(
  constant renderStruct& render [[buffer(0)]]
, constant objectStruct& object [[buffer(1)]]
, uint v_id [[vertex_id]]
, const device vb_15_type* vb_15_in [[buffer(15)]]
, const device vb_14_type* vb_14_in [[buffer(14)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(2)]]
) {
    metal::float3 normal = {};
    if (v_id < (_buffer_sizes.buffer_size15 / 12)) {
        const vb_15_type vb_15_elem = vb_15_in[v_id];
        normal = unpackFloat32x3_(vb_15_elem.data[0], vb_15_elem.data[1], vb_15_elem.data[2], vb_15_elem.data[3], vb_15_elem.data[4], vb_15_elem.data[5], vb_15_elem.data[6], vb_15_elem.data[7], vb_15_elem.data[8], vb_15_elem.data[9], vb_15_elem.data[10], vb_15_elem.data[11]);
    }
    metal::float3 position = {};
    if (v_id < (_buffer_sizes.buffer_size14 / 12)) {
        const vb_14_type vb_14_elem = vb_14_in[v_id];
        position = unpackFloat32x3_(vb_14_elem.data[0], vb_14_elem.data[1], vb_14_elem.data[2], vb_14_elem.data[3], vb_14_elem.data[4], vb_14_elem.data[5], vb_14_elem.data[6], vb_14_elem.data[7], vb_14_elem.data[8], vb_14_elem.data[9], vb_14_elem.data[10], vb_14_elem.data[11]);
    }
    VaryingsStruct varyings = {};
    metal::float3 normalLocal = {};
    metal::float4x4 modelViewMatrix = {};
    metal::float4 VERTEX_nodeVar20_ = {};
    metal::float3 positionLocal = {};
    metal::float4 VERTEX_v_modelViewProjection = {};
    normalLocal = normal;
    metal::float4x4 _e7 = render.cameraViewMatrix;
    metal::float3x3 _e10 = object.nodeUniform5_;
    metal::float3 _e12 = normalLocal;
    varyings.v_normalViewGeometry = metal::normalize((_e7 * metal::float4(_e10 * _e12, 0.0)).xyz);
    positionLocal = position;
    metal::float4x4 _e23 = render.cameraViewMatrix;
    metal::float4x4 _e26 = object.nodeUniform7_;
    modelViewMatrix = _e23 * _e26;
    metal::float4x4 _e31 = modelViewMatrix;
    metal::float3 _e33 = positionLocal;
    varyings.v_positionView = (_e31 * metal::float4(_e33, 1.0)).xyz;
    metal::float4x4 _e41 = render.cameraProjectionMatrix;
    metal::float3 _e44 = varyings.v_positionView;
    VERTEX_nodeVar20_ = _e41 * metal::float4(_e44, 1.0);
    metal::float4 _e50 = VERTEX_nodeVar20_;
    VERTEX_v_modelViewProjection = _e50;
    metal::float4 _e54 = VERTEX_v_modelViewProjection;
    varyings.builtinClipSpace = _e54;
    VaryingsStruct _e56 = varyings;
    const auto _tmp = _e56;
    return main_Output { _tmp.v_positionView, _tmp.v_normalViewGeometry, _tmp.builtinClipSpace };
}
