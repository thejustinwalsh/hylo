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
};
struct objectStruct {
    float nodeUniform1_;
    float nodeUniform2_;
    char _pad2[8];
    metal::float4x4 nodeUniform5_;
};
struct VaryingsStruct {
    metal::float2 nodeVarying4_;
    char _pad1[8];
    metal::float4 builtinClipSpace;
};
metal::float2 unpackFloat32x2_(uint b0, uint b1, uint b2, uint b3, uint b4, uint b5, uint b6, uint b7) {
    return metal::float2(as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0), as_type<float>(b7 << 24 | b6 << 16 | b5 << 8 | b4));
}
metal::float3 unpackFloat32x3_(uint b0, uint b1, uint b2, uint b3, uint b4, uint b5, uint b6, uint b7, uint b8, uint b9, uint b10, uint b11) {
    return metal::float3(as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0), as_type<float>(b7 << 24 | b6 << 16 | b5 << 8 | b4), as_type<float>(b11 << 24 | b10 << 16 | b9 << 8 | b8));
}

struct main_Output {
    metal::float2 nodeVarying4_ [[user(loc0), center_perspective]];
    metal::float4 builtinClipSpace [[position]];
};
struct vb_15_type { metal::uchar data[8]; };
struct vb_14_type { metal::uchar data[12]; };
vertex main_Output main_(
  constant renderStruct& render [[buffer(0)]]
, constant objectStruct& object [[buffer(1)]]
, uint v_id [[vertex_id]]
, const device vb_15_type* vb_15_in [[buffer(15)]]
, const device vb_14_type* vb_14_in [[buffer(14)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(2)]]
) {
    metal::float2 uv = {};
    if (v_id < (_buffer_sizes.buffer_size15 / 8)) {
        const vb_15_type vb_15_elem = vb_15_in[v_id];
        uv = unpackFloat32x2_(vb_15_elem.data[0], vb_15_elem.data[1], vb_15_elem.data[2], vb_15_elem.data[3], vb_15_elem.data[4], vb_15_elem.data[5], vb_15_elem.data[6], vb_15_elem.data[7]);
    }
    metal::float3 position = {};
    if (v_id < (_buffer_sizes.buffer_size14 / 12)) {
        const vb_14_type vb_14_elem = vb_14_in[v_id];
        position = unpackFloat32x3_(vb_14_elem.data[0], vb_14_elem.data[1], vb_14_elem.data[2], vb_14_elem.data[3], vb_14_elem.data[4], vb_14_elem.data[5], vb_14_elem.data[6], vb_14_elem.data[7], vb_14_elem.data[8], vb_14_elem.data[9], vb_14_elem.data[10], vb_14_elem.data[11]);
    }
    VaryingsStruct varyings = {};
    metal::float4x4 modelViewMatrix = {};
    metal::float4 VERTEX_nodeVar1_ = {};
    metal::float3 v_positionView = {};
    metal::float3 positionLocal = {};
    metal::float4 VERTEX_v_modelViewProjection = {};
    varyings.nodeVarying4_ = uv;
    positionLocal = position;
    metal::float4x4 _e8 = render.cameraViewMatrix;
    metal::float4x4 _e11 = object.nodeUniform5_;
    modelViewMatrix = _e8 * _e11;
    metal::float4x4 _e15 = modelViewMatrix;
    metal::float3 _e17 = positionLocal;
    v_positionView = (_e15 * metal::float4(_e17, 1.0)).xyz;
    metal::float4x4 _e25 = render.cameraProjectionMatrix;
    metal::float3 _e27 = v_positionView;
    VERTEX_nodeVar1_ = _e25 * metal::float4(_e27, 1.0);
    metal::float4 _e33 = VERTEX_nodeVar1_;
    VERTEX_v_modelViewProjection = _e33;
    metal::float4 _e37 = VERTEX_v_modelViewProjection;
    varyings.builtinClipSpace = _e37;
    VaryingsStruct _e39 = varyings;
    const auto _tmp = _e39;
    return main_Output { _tmp.nodeVarying4_, _tmp.builtinClipSpace };
}
