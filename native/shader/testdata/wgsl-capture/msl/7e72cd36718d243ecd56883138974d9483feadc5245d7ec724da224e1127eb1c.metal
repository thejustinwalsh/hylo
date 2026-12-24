// language: metal3.2
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct OutputStruct {
    metal::float4 color;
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

struct main_Input {
    metal::float3 nodeVarying4_ [[user(loc0), center_perspective]];
    metal::float2 nodeVarying5_ [[user(loc1), center_perspective]];
    float nodeVarying6_ [[user(loc2), center_perspective]];
};
struct main_Output {
    metal::float4 color [[color(0)]];
};
fragment main_Output main_(
  main_Input varyings [[stage_in]]
, constant objectStruct& object [[buffer(1)]]
) {
    OutputStruct output = {};
    metal::float4 DiffuseColor = {};
    float nodeVar0_ = {};
    metal::float4 Output = {};
    metal::float4 nodeVar1_ = {};
    const auto nodeVarying4_ = varyings.nodeVarying4_;
    const auto nodeVarying5_ = varyings.nodeVarying5_;
    const auto nodeVarying6_ = varyings.nodeVarying6_;
    nodeVar0_ = 1.0 - metal::smoothstep(0.05, 0.5, metal::length(nodeVarying5_ - metal::float2(0.5)));
    float _e15 = nodeVar0_;
    DiffuseColor = metal::float4(nodeVarying4_ * metal::float3((_e15 * 1.4) + 0.6), 1.0);
    float _e28 = DiffuseColor.w;
    float _e30 = nodeVar0_;
    DiffuseColor.w = _e28 * (_e30 * nodeVarying6_);
    float _e35 = DiffuseColor.w;
    float _e38 = object.nodeUniform3_;
    if (_e35 <= _e38) {
        metal::discard_fragment();
    }
    metal::float4 _e42 = DiffuseColor;
    float _e46 = DiffuseColor.w;
    nodeVar1_ = metal::max(metal::float4(_e42.xyz, _e46), metal::float4(0.0));
    metal::float4 _e53 = nodeVar1_;
    Output = _e53;
    metal::float4 _e57 = nodeVar1_;
    output.color = _e57;
    OutputStruct _e59 = output;
    const auto _tmp = _e59;
    return main_Output { _tmp.color };
}
