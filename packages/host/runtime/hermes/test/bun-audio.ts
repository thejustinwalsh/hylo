// node-web-audio-api loads a file beside itself, so it stays out of Bun's bundle.
export default (await import(process.env.HYLO_NODE_AUDIO!)).default;
