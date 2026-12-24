import type { NativeDevice, NativeTexture } from "../webgpu/types/wgpu-bun";
import type { readTexture, IPixelData } from "../webgpu/binding.ts";

const RATE = 30;

/** Encodes the composed window surface with ffmpeg at a constant rate. */
export class Recorder {
  #ffmpeg;
  #start = performance.now();
  #written = 0;
  #pending?: Promise<IPixelData>;
  constructor(
    path: string,
    size: { pixelWidth: number; pixelHeight: number },
    private readonly read: typeof readTexture,
  ) {
    this.#ffmpeg = Bun.spawn(
      // prettier-ignore
      ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra",
       "-s", `${size.pixelWidth}x${size.pixelHeight}`, "-r", String(RATE), "-i", "-",
       "-vf", "scale=1280:-2", "-c:v", "h264_videotoolbox", "-b:v", "8M", "-pix_fmt", "yuv420p",
       "-movflags", "+faststart", path],
      { stdin: "pipe", stderr: "inherit" },
    );
  }
  get #due() {
    return Math.floor(((performance.now() - this.#start) * RATE) / 1000) + 1 - this.#written;
  }
  capture(device: NativeDevice, texture: NativeTexture) {
    if (this.#due > 0) this.#pending = this.read(device, texture);
  }
  /** Repeat a frame when rendering fell behind, so playback keeps real time. */
  async settle() {
    if (!this.#pending) return;
    const { pixels } = await this.#pending;
    this.#pending = undefined;
    for (let copies = this.#due; copies > 0; copies--) {
      this.#ffmpeg.stdin.write(pixels);
      this.#written++;
    }
    await this.#ffmpeg.stdin.flush();
  }
  async finish() {
    await this.settle();
    await this.#ffmpeg.stdin.end();
    if ((await this.#ffmpeg.exited) !== 0) throw new Error("ffmpeg failed");
  }
}
