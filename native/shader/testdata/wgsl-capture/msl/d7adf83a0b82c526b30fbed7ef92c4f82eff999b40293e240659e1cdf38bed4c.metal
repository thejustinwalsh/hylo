// language: metal3.2
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint buffer_size15;
    uint buffer_size14;
    uint buffer_size13;
    uint buffer_size12;
    uint buffer_size11;
};

struct renderStruct {
    metal::float4x4 cameraProjectionMatrix;
    metal::float4x4 cameraViewMatrix;
};
struct objectStruct {
    float nodeUniform3_;
    char _pad1[12];
    metal::float4x4 nodeUniform6_;
    float nodeUniform7_;
    char _pad3[4];
    metal::float2 nodeUniform8_;
    metal::float2 nodeUniform10_;
    char _pad5[8];
};
struct VaryingsStruct {
    metal::float3 nodeVarying4_;
    metal::float2 nodeVarying5_;
    float nodeVarying6_;
    char _pad3[4];
    metal::float4 builtinClipSpace;
};
metal::float3 unpackFloat32x3_(uint b0, uint b1, uint b2, uint b3, uint b4, uint b5, uint b6, uint b7, uint b8, uint b9, uint b10, uint b11) {
    return metal::float3(as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0), as_type<float>(b7 << 24 | b6 << 16 | b5 << 8 | b4), as_type<float>(b11 << 24 | b10 << 16 | b9 << 8 | b8));
}
metal::float2 unpackFloat32x2_(uint b0, uint b1, uint b2, uint b3, uint b4, uint b5, uint b6, uint b7) {
    return metal::float2(as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0), as_type<float>(b7 << 24 | b6 << 16 | b5 << 8 | b4));
}
float unpackFloat32_(uint b0, uint b1, uint b2, uint b3) {
    return as_type<float>(b3 << 24 | b2 << 16 | b1 << 8 | b0);
}

struct main_Output {
    metal::float3 nodeVarying4_ [[user(loc0), center_perspective]];
    metal::float2 nodeVarying5_ [[user(loc1), center_perspective]];
    float nodeVarying6_ [[user(loc2), center_perspective]];
    metal::float4 builtinClipSpace [[position]];
};
struct vb_15_type { metal::uchar data[20]; };
struct vb_14_type { metal::uchar data[12]; };
struct vb_13_type { metal::uchar data[12]; };
struct vb_12_type { metal::uchar data[4]; };
struct vb_11_type { metal::uchar data[4]; };
vertex main_Output main_(
  constant renderStruct& render [[buffer(0)]]
, constant objectStruct& object [[buffer(1)]]
, uint v_id [[vertex_id]]
, uint i_id [[instance_id]]
, const device vb_15_type* vb_15_in [[buffer(15)]]
, const device vb_14_type* vb_14_in [[buffer(14)]]
, const device vb_13_type* vb_13_in [[buffer(13)]]
, const device vb_12_type* vb_12_in [[buffer(12)]]
, const device vb_11_type* vb_11_in [[buffer(11)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(2)]]
) {
    metal::float3 position = {};
    metal::float2 uv = {};
    if (v_id < (_buffer_sizes.buffer_size15 / 20)) {
        const vb_15_type vb_15_elem = vb_15_in[v_id];
        position = unpackFloat32x3_(vb_15_elem.data[0], vb_15_elem.data[1], vb_15_elem.data[2], vb_15_elem.data[3], vb_15_elem.data[4], vb_15_elem.data[5], vb_15_elem.data[6], vb_15_elem.data[7], vb_15_elem.data[8], vb_15_elem.data[9], vb_15_elem.data[10], vb_15_elem.data[11]);
        uv = unpackFloat32x2_(vb_15_elem.data[12], vb_15_elem.data[13], vb_15_elem.data[14], vb_15_elem.data[15], vb_15_elem.data[16], vb_15_elem.data[17], vb_15_elem.data[18], vb_15_elem.data[19]);
    }
    metal::float3 nodeAttribute0_ = {};
    if (i_id < (_buffer_sizes.buffer_size14 / 12)) {
        const vb_14_type vb_14_elem = vb_14_in[i_id];
        nodeAttribute0_ = unpackFloat32x3_(vb_14_elem.data[0], vb_14_elem.data[1], vb_14_elem.data[2], vb_14_elem.data[3], vb_14_elem.data[4], vb_14_elem.data[5], vb_14_elem.data[6], vb_14_elem.data[7], vb_14_elem.data[8], vb_14_elem.data[9], vb_14_elem.data[10], vb_14_elem.data[11]);
    }
    metal::float3 nodeAttribute1_ = {};
    if (i_id < (_buffer_sizes.buffer_size13 / 12)) {
        const vb_13_type vb_13_elem = vb_13_in[i_id];
        nodeAttribute1_ = unpackFloat32x3_(vb_13_elem.data[0], vb_13_elem.data[1], vb_13_elem.data[2], vb_13_elem.data[3], vb_13_elem.data[4], vb_13_elem.data[5], vb_13_elem.data[6], vb_13_elem.data[7], vb_13_elem.data[8], vb_13_elem.data[9], vb_13_elem.data[10], vb_13_elem.data[11]);
    }
    float nodeAttribute2_ = {};
    if (i_id < (_buffer_sizes.buffer_size12 / 4)) {
        const vb_12_type vb_12_elem = vb_12_in[i_id];
        nodeAttribute2_ = unpackFloat32_(vb_12_elem.data[0], vb_12_elem.data[1], vb_12_elem.data[2], vb_12_elem.data[3]);
    }
    float nodeAttribute9_ = {};
    if (i_id < (_buffer_sizes.buffer_size11 / 4)) {
        const vb_11_type vb_11_elem = vb_11_in[i_id];
        nodeAttribute9_ = unpackFloat32_(vb_11_elem.data[0], vb_11_elem.data[1], vb_11_elem.data[2], vb_11_elem.data[3]);
    }
    VaryingsStruct varyings = {};
    metal::float4x4 modelViewMatrix = {};
    metal::float4 nodeVar2_ = {};
    float nodeVar3_ = {};
    float nodeVar4_ = {};
    metal::float4 VERTEX_nodeVar5_ = {};
    metal::float3 positionLocal = {};
    metal::float4 v_positionView = {};
    metal::float4 VERTEX_v_modelViewProjection = {};
    positionLocal = position;
    positionLocal = nodeAttribute0_;
    varyings.nodeVarying4_ = nodeAttribute1_;
    varyings.nodeVarying5_ = uv;
    varyings.nodeVarying6_ = nodeAttribute2_;
    metal::float4x4 _e17 = render.cameraViewMatrix;
    metal::float4x4 _e20 = object.nodeUniform6_;
    modelViewMatrix = _e17 * _e20;
    metal::float4x4 _e24 = modelViewMatrix;
    nodeVar2_ = _e24 * metal::float4(nodeAttribute0_, 1.0);
    float _e31 = object.nodeUniform7_;
    nodeVar3_ = metal::cos(_e31);
    float _e36 = object.nodeUniform7_;
    nodeVar4_ = metal::sin(_e36);
    metal::float4 _e40 = nodeVar2_;
    float _e43 = nodeVar3_;
    float _e45 = nodeVar4_;
    float _e47 = nodeVar4_;
    float _e50 = nodeVar3_;
    metal::float2 _e57 = object.nodeUniform8_;
    metal::float4 _e65 = object.nodeUniform6_[0];
    metal::float4 _e71 = object.nodeUniform6_[1];
    float _e78 = object.nodeUniform10_.y;
    metal::float4 _e88 = nodeVar2_;
    v_positionView = metal::float4(_e40.xy + (metal::float2x2(metal::float2(_e43, _e45), metal::float2(-(_e47), _e50)) * ((position.xy - (_e57 - metal::float2(0.5))) * (metal::float2(metal::length(_e65.xyz), metal::length(_e71.xyz)) * metal::float2(nodeAttribute9_ * (130.51378 / _e78))))), _e88.zw);
    metal::float4x4 _e94 = render.cameraProjectionMatrix;
    metal::float4 _e96 = v_positionView;
    VERTEX_nodeVar5_ = _e94 * _e96;
    metal::float4 _e100 = VERTEX_nodeVar5_;
    VERTEX_v_modelViewProjection = _e100;
    metal::float4 _e104 = VERTEX_v_modelViewProjection;
    varyings.builtinClipSpace = _e104;
    VaryingsStruct _e106 = varyings;
    const auto _tmp = _e106;
    return main_Output { _tmp.nodeVarying4_, _tmp.nodeVarying5_, _tmp.nodeVarying6_, _tmp.builtinClipSpace };
}
