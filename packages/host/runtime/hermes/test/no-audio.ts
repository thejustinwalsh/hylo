// webgpu/audio/provider.ts for a page without audio. The game's script removes
// AudioContext from the page, so that a game sees a browser that has none.
export const audio = {
  AudioContext: class {
    constructor() {
      throw new Error("This page runs without audio");
    }
  },
  constructors: {},
};
