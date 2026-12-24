// language: metal3.2
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct OutputStruct {
    metal::float4 color;
};
struct objectStruct {
    float nodeUniform1_;
    float nodeUniform2_;
    char _pad2[8];
    metal::float4x4 nodeUniform5_;
};

struct main_Input {
    metal::float2 nodeVarying4_ [[user(loc0), center_perspective]];
};
struct main_Output {
    metal::float4 color [[color(0)]];
};
fragment main_Output main_(
  main_Input varyings [[stage_in]]
, metal::sampler nodeUniform0_sampler [[sampler(0)]]
, metal::texture2d<float, metal::access::sample> nodeUniform0_ [[texture(0)]]
, constant objectStruct& object [[buffer(1)]]
) {
    OutputStruct output = {};
    metal::float4 nodeVar0_ = {};
    const auto nodeVarying4_ = varyings.nodeVarying4_;
    metal::float4 _e4 = nodeUniform0_.sample(nodeUniform0_sampler, nodeVarying4_);
    nodeVar0_ = _e4;
    metal::float4 _e13 = nodeVar0_;
    float _e16 = object.nodeUniform1_;
    float _e19 = object.nodeUniform1_;
    float _e22 = object.nodeUniform2_;
    metal::float4 _e25 = nodeVar0_;
    output.color = metal::mix(metal::float4(0.0, 0.0, 0.0, 0.0), _e13, metal::smoothstep(_e16, _e19 + _e22, metal::dot(_e25.xyz, metal::float3(0.2126, 0.7152, 0.0722))));
    OutputStruct _e35 = output;
    const auto _tmp = _e35;
    return main_Output { _tmp.color };
}
