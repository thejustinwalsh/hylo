// `<audio>` and `new Audio()`, which play through Web Audio. A sound is decoded
// whole, and elements with the same address share it.
import { DomElement, type DomDocument, type DomEvent } from "./dom.ts";
import { sourceOf, webPage } from "../workers/web-address.ts";

type Context = AudioContext;
let Context: (new () => Context) | undefined;
let shared: Context | undefined;
/** The class that makes the sound, once the page has one. */
export function setAudioContext(context: unknown): void {
  Context = context as typeof Context;
}
function sharedContext(): Context {
  if (!Context) throw new DOMException("There is no audio", "NotSupportedError");
  return (shared ??= new Context());
}

const sounds = new Map<string, WeakRef<AudioBuffer>>();
const loading = new Map<string, Promise<AudioBuffer>>();
function loadSound(url: string): Promise<AudioBuffer> {
  const sound = sounds.get(url)?.deref();
  if (sound) return Promise.resolve(sound);
  let work = loading.get(url);
  if (!work) {
    work = (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      const sound = await sharedContext().decodeAudioData(await response.arrayBuffer());
      sounds.set(url, new WeakRef(sound));
      return sound;
    })().finally(() => loading.delete(url));
    loading.set(url, work);
  }
  return work;
}

/** The elements that sound, which must outlive the page's references to them. */
const playing = new Set<AudioElement>();
const enum Ready {
  Nothing = 0,
  Metadata = 1,
  EnoughData = 4,
}
const enum Network {
  Empty = 0,
  Idle = 1,
  Loading = 2,
  NoSource = 3,
}
type Pending = { resolve(): void; reject(error: unknown): void };

/** What the decoder reads: no Opus. */
function canPlay(type: string): "" | "maybe" | "probably" {
  const [, container = "", codecs] =
    /^\s*audio\/([\w.+-]+)\s*(?:;\s*codecs\s*=\s*"?([^"]*)"?)?\s*$/i.exec(type) ?? [];
  const known: Record<string, RegExp> = {
    mpeg: /^mp3$/,
    mp3: /^mp3$/,
    wav: /^1$/,
    "x-wav": /^1$/,
    wave: /^1$/,
    flac: /^flac$/,
    aac: /^$/,
    ogg: /^(vorbis|flac)$/,
    webm: /^vorbis$/,
    mp4: /^(mp4a\.40\.2|mp3)$/,
    "x-m4a": /^mp4a\.40\.2$/,
  };
  const name = container.toLowerCase();
  const codec = Object.hasOwn(known, name) ? known[name] : undefined;
  if (!codec) return "";
  if (codecs !== undefined) return codec.test(codecs.trim()) ? "probably" : "";
  if (name === "webm") return "";
  return /^(mpeg|mp3|aac|flac)$/.test(name) ? "probably" : "maybe";
}

export class AudioElement extends DomElement {
  error: { code: number; message: string } | null = null;
  readyState: number = Ready.Nothing;
  networkState: number = Network.Empty;
  seeking = false;
  paused = true;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  srcObject = null;
  readonly HAVE_NOTHING = 0;
  readonly HAVE_METADATA = 1;
  readonly HAVE_CURRENT_DATA = 2;
  readonly HAVE_FUTURE_DATA = 3;
  readonly HAVE_ENOUGH_DATA = 4;
  #sound?: AudioBuffer;
  #source?: AudioBufferSourceNode;
  #output?: GainNode;
  /** The position when the clock of the context showed `#since`. */
  #position = 0;
  #since = 0;
  #rate = 1;
  #volume = 1;
  #muted: boolean;
  #waiting: Pending[] = [];
  #ticks?: ReturnType<typeof setInterval>;
  /** Counts the sources, so that a late answer for an old one has no effect. */
  #load = 0;

  constructor(document: DomDocument, handle: number) {
    super(document, handle);
    this.#muted = this.hasAttribute("muted");
    if (this.#address() && (this.preload !== "none" || this.autoplay)) this.load();
  }

  get src(): string {
    const src = this.getAttribute("src");
    return src === null ? "" : this.#resolve(src);
  }
  set src(url: string) {
    this.setAttribute("src", url);
  }
  override setAttribute(name: string, value: unknown) {
    super.setAttribute(name, value);
    if (name === "src") this.load();
  }
  currentSrc = "";
  get preload(): string {
    return this.getAttribute("preload") ?? "metadata";
  }
  set preload(value: string) {
    this.setAttribute("preload", value);
  }
  get autoplay(): boolean {
    return this.hasAttribute("autoplay");
  }
  set autoplay(on: boolean) {
    this.toggleAttribute("autoplay", Boolean(on));
  }
  get controls(): boolean {
    return this.hasAttribute("controls");
  }
  set controls(on: boolean) {
    this.toggleAttribute("controls", Boolean(on));
  }
  get loop(): boolean {
    return this.hasAttribute("loop");
  }
  set loop(on: boolean) {
    this.#rebase();
    this.toggleAttribute("loop", Boolean(on));
    if (this.#source) this.#source.loop = Boolean(on);
  }
  get duration(): number {
    return this.#sound?.duration ?? NaN;
  }
  get ended(): boolean {
    return !!this.#sound && !this.loop && !this.#source && this.#position >= this.#sound.duration;
  }
  get buffered() {
    return this.#ranges();
  }
  get seekable() {
    return this.#ranges();
  }
  #ranges() {
    const end = this.duration;
    return { length: this.#sound ? 1 : 0, start: () => 0, end: () => end };
  }

  get volume(): number {
    return this.#volume;
  }
  set volume(value: number) {
    if (!(value >= 0 && value <= 1))
      throw new DOMException(`The volume ${value} is outside the range [0, 1].`, "IndexSizeError");
    if (this.#volume === value) return;
    this.#volume = value;
    this.#setGain();
    this.#later("volumechange");
  }
  get muted(): boolean {
    return this.#muted;
  }
  set muted(on: boolean) {
    if (this.#muted === Boolean(on)) return;
    this.#muted = Boolean(on);
    this.#setGain();
    this.#later("volumechange");
  }
  #setGain() {
    if (this.#output) this.#output.gain.value = this.#muted ? 0 : this.#volume;
  }
  get playbackRate(): number {
    return this.#rate;
  }
  set playbackRate(rate: number) {
    if (this.#rate === rate) return;
    this.#rebase();
    this.#rate = rate;
    if (this.#source) this.#source.playbackRate.value = rate;
    this.#later("ratechange");
  }

  get currentTime(): number {
    if (!this.#source || !this.#output) return this.#position;
    const time = this.#position + (this.#output.context.currentTime - this.#since) * this.#rate;
    const { duration } = this;
    return this.#source.loop ? time % duration : Math.min(time, duration);
  }
  set currentTime(value: number) {
    if (!Number.isFinite(value)) throw new TypeError("The time is not a finite number");
    if (!this.#sound) this.#position = Math.max(0, value);
    else this.#seek(value);
  }
  #rebase() {
    this.#position = this.currentTime;
    if (this.#output) this.#since = this.#output.context.currentTime;
  }
  #seek(value: number) {
    this.#silence();
    this.#position = Math.min(Math.max(0, value), this.duration);
    this.readyState = Ready.Metadata;
    if (this.seeking) return;
    this.seeking = true;
    const load = this.#load;
    this.#later("seeking");
    // After the tasks that the page adds now, such as the `play` of a sound that starts again.
    this.#task(() =>
      this.#task(() => {
        if (load !== this.#load) return;
        this.seeking = false;
        this.#send("timeupdate");
        this.#send("seeked");
        this.#ready();
      }),
    );
  }

  canPlayType(type: string): string {
    return canPlay(String(type));
  }

  #resolve(url: string): string {
    const { baseUrl } = this.ownerDocument;
    try {
      return webPage() ? sourceOf(url, baseUrl, baseUrl) : new URL(url, baseUrl || undefined).href;
    } catch {
      return url;
    }
  }
  /** The address of the first source that can play. */
  #address(): string {
    if (this.hasAttribute("src")) return this.src;
    const source = (this.children as DomElement[]).find(
      (child) =>
        child.localName === "source" &&
        child.hasAttribute("src") &&
        (!child.getAttribute("type") || canPlay(child.getAttribute("type")!)),
    );
    return source ? this.#resolve(source.getAttribute("src")!) : "";
  }

  load(): void {
    const load = ++this.#load;
    const hadSource = this.networkState !== Network.Empty;
    const position = this.currentTime;
    this.#silence();
    this.#settle(new DOMException("The play() request was interrupted by a new load request.", "AbortError"));
    if (hadSource) {
      this.#later("abort");
      this.#later("emptied");
      if (position) this.#later("timeupdate");
      this.paused = true;
    }
    if (this.#rate !== this.defaultPlaybackRate) {
      this.#rate = this.defaultPlaybackRate;
      this.#later("ratechange");
    }
    this.#sound = undefined;
    this.#position = 0;
    this.error = null;
    this.seeking = false;
    this.readyState = Ready.Nothing;
    const url = this.#address();
    this.currentSrc = url;
    this.networkState = url ? Network.NoSource : Network.Empty;
    if (!url) return;
    // As in browsers, the tasks of the running script come first.
    queueMicrotask(() =>
      this.#task(() => {
        if (load !== this.#load) return;
        this.networkState = Network.Loading;
        this.#send("loadstart");
        loadSound(url).then(
          (sound) => this.#task(() => load === this.#load && this.#loaded(sound)),
          (error) => this.#task(() => load === this.#load && this.#failed(url, error)),
        );
      }),
    );
  }
  #loaded(sound: AudioBuffer) {
    this.#sound = sound;
    this.#position = Math.min(this.#position, sound.duration);
    this.readyState = Ready.Metadata;
    this.#send("durationchange");
    this.#send("loadedmetadata");
    this.#send("progress");
    this.networkState = Network.Idle;
    this.#send("suspend");
    this.#send("loadeddata");
    if (this.autoplay && this.paused) {
      this.paused = false;
      this.#send("play");
    }
    this.#ready();
  }
  #failed(url: string, error: unknown) {
    console.warn(`Audio failed to load: ${url.slice(0, 200)}`, (error as Error)?.message);
    const message = "Failed to load because no supported source was found.";
    this.networkState = Network.NoSource;
    this.error = { code: 4, message };
    this.#settle(new DOMException(message, "NotSupportedError"));
    this.#send("error");
  }
  /** The sound can start from here, after a load or a seek. */
  #ready() {
    this.readyState = Ready.EnoughData;
    this.#send("canplay");
    if (!this.paused) {
      this.#sounds();
      this.#send("playing");
      this.#settle();
    }
    this.#send("canplaythrough");
  }

  play(): Promise<void> {
    if (this.error) {
      const { message } = this.error;
      return Promise.reject(new DOMException(message, "NotSupportedError"));
    }
    if (this.networkState === Network.Empty) this.load();
    if (this.ended) this.#seek(0);
    const promise = new Promise<void>((resolve, reject) => this.#waiting.push({ resolve, reject }));
    const isReady = this.readyState === Ready.EnoughData;
    if (this.paused) {
      this.paused = false;
      this.#later("play");
      if (isReady) {
        this.#sounds();
        this.#later("playing");
      } else this.#later("waiting");
    }
    if (isReady) {
      const waiting = this.#waiting.splice(0);
      this.#task(() => waiting.forEach(({ resolve }) => resolve()));
    }
    return promise;
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.#silence();
    this.#later("timeupdate");
    this.#later("pause");
    this.#settle(
      new DOMException("The play() request was interrupted by a call to pause().", "AbortError"),
    );
  }
  #settle(error?: DOMException) {
    for (const { resolve, reject } of this.#waiting.splice(0)) error ? reject(error) : resolve();
  }

  /**
   * The node of this element in a graph of the page, for `createMediaElementSource`.
   * The sound then no longer goes to the speakers by itself.
   */
  connectTo(context: Context): AudioNode {
    const wasPlaying = !!this.#source;
    this.#silence();
    this.#output?.disconnect();
    this.#output = context.createGain();
    this.#setGain();
    if (wasPlaying) this.#sounds();
    return this.#output;
  }
  /** Start the sound at the current position. */
  #sounds() {
    if (this.#source || !this.#sound) return;
    if (!this.#output) {
      const context = sharedContext();
      this.#output = context.createGain();
      this.#output.connect(context.destination);
      this.#setGain();
    }
    const { context } = this.#output;
    if (context === shared && context.state !== "running") void shared.resume();
    const source = context.createBufferSource();
    source.buffer = this.#sound;
    source.loop = this.loop;
    source.playbackRate.value = this.#rate;
    source.connect(this.#output);
    source.onended = () => this.#source === source && this.#finish();
    this.#since = context.currentTime;
    source.start(0, this.#position);
    this.#source = source;
    playing.add(this);
    this.#ticks = setInterval(() => {
      if (!this.loop && this.currentTime >= this.duration) this.#finish();
      else this.#send("timeupdate");
    }, 250);
  }
  #silence() {
    if (!this.#source) return;
    this.#position = this.currentTime;
    const source = this.#source;
    this.#source = undefined;
    source.onended = null;
    source.stop();
    source.disconnect();
    clearInterval(this.#ticks);
    playing.delete(this);
  }
  #finish() {
    this.#silence();
    this.#position = this.duration;
    this.paused = true;
    this.#send("timeupdate");
    this.#send("pause");
    this.#send("ended");
  }

  #task(work: () => void) {
    setTimeout(work, 0);
  }
  #later(type: string) {
    this.#task(() => this.#send(type));
  }
  #send(type: string) {
    const event = Object.assign(new Event(type), {}) as unknown as DomEvent;
    Object.defineProperty(event, "target", { value: this });
    Object.defineProperty(event, "currentTarget", { value: this, writable: true });
    this.invoke(event);
  }
}


/** `new Audio(url)` */
export function newAudio(document: DomDocument, url?: string): AudioElement {
  const audio = document.createElement("audio") as AudioElement;
  audio.preload = "auto";
  if (url !== undefined) audio.src = url;
  return audio;
}

/** Let a graph of the page take the sound of an element. */
export function supportMediaElements(Class: { prototype: object }): void {
  Object.defineProperty(Class.prototype, "createMediaElementSource", {
    configurable: true,
    writable: true,
    value(this: Context, element: AudioElement) {
      if (!(element instanceof AudioElement)) throw new TypeError("This is not an audio element");
      return Object.assign(element.connectTo(this), { mediaElement: element });
    },
  });
}
