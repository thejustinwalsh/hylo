import * as native from "node-web-audio-api";
import type { AudioModule } from "../../../../packages/ubrowser/core.ts";
import { prepareAudio } from "./context.ts";

// Loading the provider is the app's start, not a frame: pay the one-time costs here.
prepareAudio();

// The provider uses WebAudio's native Node-API objects directly. Install only
// audio constructors, preserving the host's generic events and media services.
export const audio: AudioModule = {
  AudioContext: native.AudioContext,
  constructors: {
    BaseAudioContext: native.BaseAudioContext,
    OfflineAudioContext: native.OfflineAudioContext,
    AudioBuffer: native.AudioBuffer,
    AudioListener: native.AudioListener,
    AudioNode: native.AudioNode,
    AudioScheduledSourceNode: native.AudioScheduledSourceNode,
    AudioDestinationNode: native.AudioDestinationNode,
    AudioParam: native.AudioParam,
    AudioParamMap: native.AudioParamMap,
    AudioWorklet: native.AudioWorklet,
    AudioWorkletNode: native.AudioWorkletNode,
    PeriodicWave: native.PeriodicWave,
    ScriptProcessorNode: native.ScriptProcessorNode,
    AnalyserNode: native.AnalyserNode,
    AudioBufferSourceNode: native.AudioBufferSourceNode,
    BiquadFilterNode: native.BiquadFilterNode,
    ChannelMergerNode: native.ChannelMergerNode,
    ChannelSplitterNode: native.ChannelSplitterNode,
    ConstantSourceNode: native.ConstantSourceNode,
    ConvolverNode: native.ConvolverNode,
    DelayNode: native.DelayNode,
    DynamicsCompressorNode: native.DynamicsCompressorNode,
    GainNode: native.GainNode,
    IIRFilterNode: native.IIRFilterNode,
    MediaStreamAudioSourceNode: native.MediaStreamAudioSourceNode,
    OscillatorNode: native.OscillatorNode,
    PannerNode: native.PannerNode,
    StereoPannerNode: native.StereoPannerNode,
    WaveShaperNode: native.WaveShaperNode,
  },
};
