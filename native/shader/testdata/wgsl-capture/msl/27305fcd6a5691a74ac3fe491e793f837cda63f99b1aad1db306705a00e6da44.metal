// language: metal3.2
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct OutputStruct {
    metal::float4 color;
};
struct objectStruct {
    metal::packed_float3 nodeUniform0_;
    float nodeUniform1_;
    metal::packed_float3 nodeUniform2_;
    float nodeUniform3_;
    metal::float3x3 nodeUniform5_;
    metal::float4x4 nodeUniform7_;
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

struct main_Input {
    metal::float3 v_positionView [[user(loc0), center_perspective]];
    metal::float3 v_normalViewGeometry [[user(loc1), center_perspective]];
};
struct main_Output {
    metal::float4 color [[color(0)]];
};
fragment main_Output main_(
  main_Input varyings [[stage_in]]
, constant objectStruct& object [[buffer(1)]]
, constant renderStruct& render [[buffer(0)]]
) {
    OutputStruct output = {};
    metal::float4 DiffuseColor = {};
    metal::float3 EmissiveColor = {};
    metal::float4 Output = {};
    metal::float3 directDiffuse = {};
    metal::float3 normalViewGeometry = {};
    metal::float3 NORMAL_normalView = {};
    metal::float3 normalView = {};
    metal::float3 nodeVar0_ = {};
    metal::float3 nodeVar1_ = {};
    float nodeVar2_ = {};
    float nodeVar3_ = {};
    float nodeVar4_ = {};
    float nodeVar5_ = {};
    float nodeVar6_ = {};
    metal::float3 nodeVar7_ = {};
    metal::float3 nodeVar8_ = {};
    metal::float3 nodeVar9_ = {};
    metal::float3 nodeVar10_ = {};
    metal::float3 nodeVar11_ = {};
    metal::float3 indirectDiffuse = {};
    metal::float3 irradiance = {};
    metal::float4 nodeVar12_ = {};
    metal::float4 nodeVar13_ = {};
    metal::float4 nodeVar14_ = {};
    float ambientOcclusion = {};
    metal::float3 nodeVar15_ = {};
    metal::float3 totalDiffuse = {};
    metal::float3 nodeVar16_ = {};
    metal::float3 totalSpecular = {};
    metal::float3 directSpecular = {};
    metal::float3 indirectSpecular = {};
    metal::float3 nodeVar17_ = {};
    metal::float3 outgoingLight = {};
    metal::float3 nodeVar18_ = {};
    metal::float4 nodeVar19_ = {};
    const auto v_positionView = varyings.v_positionView;
    const auto v_normalViewGeometry = varyings.v_normalViewGeometry;
    metal::float3 _e5 = object.nodeUniform0_;
    DiffuseColor = metal::float4(_e5, 1.0);
    float _e12 = DiffuseColor.w;
    float _e15 = object.nodeUniform1_;
    DiffuseColor.w = _e12 * _e15;
    DiffuseColor.w = 1.0;
    metal::float3 _e23 = object.nodeUniform2_;
    float _e26 = object.nodeUniform3_;
    EmissiveColor = _e23 * metal::float3(_e26);
    directDiffuse = metal::float3(0.0, 0.0, 0.0);
    normalViewGeometry = metal::normalize(v_normalViewGeometry);
    metal::float3 _e38 = normalViewGeometry;
    NORMAL_normalView = _e38;
    metal::float3 _e41 = NORMAL_normalView;
    normalView = _e41;
    metal::float3 _e45 = render.nodeUniform6_;
    nodeVar0_ = _e45 - v_positionView;
    metal::float3 _e49 = nodeVar0_;
    nodeVar1_ = metal::normalize(_e49);
    metal::float3 _e53 = normalView;
    metal::float3 _e55 = nodeVar1_;
    nodeVar2_ = metal::dot(_e53, _e55);
    float _e59 = render.nodeUniform9_;
    if (_e59 > 0.0) {
        metal::float3 _e64 = nodeVar0_;
        nodeVar4_ = metal::length(_e64);
        float _e68 = nodeVar4_;
        float _e71 = render.nodeUniform9_;
        nodeVar5_ = _e68 / _e71;
        float _e75 = nodeVar5_;
        float _e77 = nodeVar5_;
        float _e80 = nodeVar5_;
        float _e83 = nodeVar5_;
        nodeVar6_ = metal::clamp(1.0 - (((_e75 * _e77) * _e80) * _e83), 0.0, 1.0);
        float _e92 = nodeVar4_;
        float _e95 = render.nodeUniform10_;
        float _e102 = nodeVar6_;
        float _e104 = nodeVar6_;
        nodeVar3_ = (1.0 / metal::max(metal::pow(_e92, _e95), 0.01)) * (_e102 * _e104);
    } else {
        metal::float3 _e109 = nodeVar0_;
        float _e113 = render.nodeUniform10_;
        nodeVar3_ = 1.0 / metal::max(metal::pow(metal::length(_e109), _e113), 0.01);
    }
    metal::float3 _e122 = render.nodeUniform8_;
    float _e124 = nodeVar3_;
    nodeVar7_ = _e122 * metal::float3(_e124);
    float _e129 = nodeVar2_;
    metal::float3 _e135 = nodeVar7_;
    nodeVar8_ = metal::float3(metal::clamp(_e129, 0.0, 1.0)) * _e135;
    metal::float4 _e139 = DiffuseColor;
    nodeVar9_ = _e139.xyz * metal::float3(0.31830987);
    metal::float3 _e146 = nodeVar8_;
    metal::float3 _e148 = nodeVar9_;
    nodeVar10_ = _e146 * _e148;
    metal::float3 _e152 = directDiffuse;
    metal::float3 _e154 = nodeVar10_;
    nodeVar11_ = _e152 + _e154;
    metal::float3 _e158 = nodeVar11_;
    directDiffuse = _e158;
    indirectDiffuse = metal::float3(0.0, 0.0, 0.0);
    irradiance = metal::float3(0.0, 0.0, 0.0);
    metal::float4 _e171 = DiffuseColor;
    nodeVar12_ = _e171 * metal::float4(0.31830987);
    metal::float3 _e177 = irradiance;
    metal::float4 _e181 = nodeVar12_;
    nodeVar13_ = metal::float4(_e177, 1.0) * _e181;
    metal::float3 _e185 = indirectDiffuse;
    metal::float4 _e189 = nodeVar13_;
    nodeVar14_ = metal::float4(_e185, 1.0) + _e189;
    metal::float4 _e193 = nodeVar14_;
    indirectDiffuse = _e193.xyz;
    ambientOcclusion = 1.0;
    metal::float3 _e199 = indirectDiffuse;
    float _e201 = ambientOcclusion;
    nodeVar15_ = _e199 * metal::float3(_e201);
    metal::float3 _e206 = nodeVar15_;
    indirectDiffuse = _e206;
    metal::float3 _e209 = directDiffuse;
    metal::float3 _e211 = indirectDiffuse;
    nodeVar16_ = _e209 + _e211;
    metal::float3 _e215 = nodeVar16_;
    totalDiffuse = _e215;
    directSpecular = metal::float3(0.0, 0.0, 0.0);
    indirectSpecular = metal::float3(0.0, 0.0, 0.0);
    metal::float3 _e228 = directSpecular;
    metal::float3 _e230 = indirectSpecular;
    nodeVar17_ = _e228 + _e230;
    metal::float3 _e234 = nodeVar17_;
    totalSpecular = _e234;
    metal::float3 _e237 = totalDiffuse;
    metal::float3 _e239 = totalSpecular;
    nodeVar18_ = _e237 + _e239;
    metal::float3 _e243 = nodeVar18_;
    outgoingLight = _e243;
    metal::float3 _e246 = outgoingLight;
    metal::float3 _e248 = EmissiveColor;
    float _e252 = DiffuseColor.w;
    nodeVar19_ = metal::max(metal::float4(_e246 + _e248, _e252), metal::float4(0.0));
    metal::float4 _e259 = nodeVar19_;
    Output = _e259;
    metal::float4 _e263 = nodeVar19_;
    output.color = _e263;
    OutputStruct _e265 = output;
    const auto _tmp = _e265;
    return main_Output { _tmp.color };
}
