// node-web-audio-api loads a file beside itself, so it stays out of the bundle.
const { OfflineAudioContext } = await import(process.env.HYLO_NODE_AUDIO!);
export { OfflineAudioContext };
export const silentContext = undefined;
