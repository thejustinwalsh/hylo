// Code whose result must be the same in Chrome and in the native document.
// `a` is an audio element, `log` its events without repeats.
/** A WAV file with a tone. */
function tone(seconds) {
  const samples = 8000 * seconds;
  const bytes = new DataView(new ArrayBuffer(44 + samples * 2));
  const word = (at, text) => [...text].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  bytes.setUint32(4, 36 + samples * 2, true);
  word(8, "WAVEfmt ");
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, 8000, true);
  bytes.setUint32(28, 16000, true);
  bytes.setUint16(32, 2, true);
  bytes.setUint16(34, 16, true);
  word(36, "data");
  bytes.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++)
    bytes.setInt16(44 + i * 2, Math.sin((i / 8000) * 440 * 2 * Math.PI) * 3000, true);
  return "data:audio/wav;base64," + btoa(String.fromCharCode(...new Uint8Array(bytes.buffer)));
}

export const setup = `
const url = ${JSON.stringify(tone(0.4))}, log = [];
// For what happens in the middle of a sound. A slow computer can miss the middle of the short one.
const long = ${JSON.stringify(tone(3))};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A slow computer needs longer than the 250 ms which are enough elsewhere.
const until = async (test) => { for (let i = 0; i < 100 && !test(); i++) await wait(50); };
const end = async (a) => { await until(() => a.ended); await wait(20); };
const ready = (a) => until(() => a.readyState === 4);
const watch = (a) => {
  for (const type of ["loadstart", "durationchange", "loadedmetadata", "loadeddata", "canplay", "canplaythrough", "play", "playing", "pause", "waiting", "seeking", "seeked", "timeupdate", "ended", "volumechange", "ratechange", "emptied", "abort", "error"])
    a.addEventListener(type, () => log.at(-1) !== type && log.push(type));
  return a;
};
const events = () => log.splice(0).join(" ");
const state = (a) => [a.paused, a.ended, a.readyState, a.networkState, Math.round(a.currentTime * 5) / 5, a.duration ? +a.duration.toFixed(2) : null];
const name = (promise) => promise.then(() => "resolved", (error) => error.name);
const loaded = async (src = url) => { const a = watch(new Audio(src)); await wait(250); await ready(a); await wait(20); log.length = 0; return a; };
`;

export const cases = Object.entries({
  "a new element":
    "const a = watch(new Audio(url)); const before = state(a); await wait(250); await ready(a); await wait(20); return [before, state(a), events(), a.preload, a.volume, a.loop, a.src === url, a.currentSrc === url]",
  "without a source": "const a = new Audio(); return [state(a), a.src, a.preload, a.localName]",
  "play to the end":
    "const a = await loaded(); const promise = a.play(); const now = state(a); const result = await name(promise); await end(a); return [now, result, state(a), events()]",
  "play before it is loaded":
    "const a = watch(new Audio(long)); const result = await name(a.play()); await wait(50); a.pause(); return [result, events()]",
  "pause and go on":
    "const a = await loaded(long); await a.play(); await until(() => a.currentTime > 0.1); a.pause(); const at = a.currentTime; await wait(100); const stopped = a.currentTime === at && at > 0.05; await a.play(); await end(a); return [stopped, state(a), events()]",
  "pause before it is loaded":
    "const a = new Audio(url); const promise = a.play(); a.pause(); return [await name(promise), a.paused]",
  "seek when paused":
    "const a = await loaded(); a.currentTime = 0.2; const now = [a.seeking, a.currentTime]; await until(() => !a.seeking); await wait(50); return [now, a.seeking, state(a), events()]",
  "seek too far":
    "const a = await loaded(); a.currentTime = 9; await until(() => !a.seeking); await wait(50); return [state(a).slice(4)]",
  "play again":
    "const a = await loaded(long); a.currentTime = 2.8; await a.play(); await end(a); log.length = 0; await a.play(); const again = a.currentTime < 2; await until(() => log.includes('canplaythrough')); a.pause(); const [start, rest] = events().split(' playing'); return [again, start, rest.includes('canplaythrough')]",
  "from the start as it plays":
    "const a = await loaded(long); await a.play(); await until(() => a.currentTime > 0.1); log.length = 0; const before = a.currentTime; a.currentTime = 0; a.play(); await wait(60); const on = [!a.paused, before > 0.1]; await end(a); return [on, a.ended]",
  "volume, mute and rate":
    "const a = await loaded(); a.volume = 0.5; a.volume = 0.5; await wait(20); const one = events(); a.muted = true; await wait(20); const two = events(); a.playbackRate = 2; await wait(20); return [one, two, events(), a.volume, a.muted, a.playbackRate]",
  "a wrong volume": "const a = new Audio(); try { a.volume = 2 } catch (error) { return [error.name, a.volume] }",
  // Beside a sound at the normal rate, as the clock of a busy computer can stand still and jump.
  // After a jump to the end of the fast sound there is nothing to measure, so it starts again.
  "at twice the rate":
    "const [a, b] = [await loaded(long), await loaded(long)]; b.playbackRate = 2; let rate; for (let i = 0; i < 10; i++) { a.currentTime = b.currentTime = 0; await Promise.all([a.play(), b.play()]); await until(() => a.currentTime > 0.1 && b.currentTime > 0.1); const [one, two] = [a.currentTime, b.currentTime]; await until(() => a.currentTime > one + 0.4); const [three, four] = [a.currentTime, b.currentTime]; a.pause(); b.pause(); rate = (four - two) / (three - one); if (four < 2.9) break; } return rate > 1.8 && rate < 2.2 || rate",
  loop: "const a = await loaded(); a.loop = true; await a.play(); let last = 0, again = false; for (let i = 0; i < 1000 && !again; i++) { await wait(5); again = a.currentTime < last; last = a.currentTime; } const on = [a.paused, a.ended, again, a.outerHTML.includes('loop')]; a.loop = false; await until(() => a.ended); return [on, a.ended]",
  "a bad file":
    "const a = watch(new Audio('data:audio/wav;base64,AAAA')); const result = await name(a.play()); await wait(50); return [result, state(a), a.error.code, log.at(-1)]",
  "another source as it plays":
    "const a = await loaded(long); await a.play(); await until(() => a.currentTime > 0.1); log.length = 0; a.src = url + '#2'; const now = state(a); await wait(50); await ready(a); await wait(20); return [now, state(a), events()]",
  "one listener and a property":
    "const a = new Audio(); let n = 0; a.addEventListener('canplaythrough', (e) => (n += e.target === a && !e.bubbles), { once: true }); a.oncanplaythrough = () => (n += 10); a.src = url; await until(() => n > 10); await wait(50); return n",
  "a copy":
    "const a = await loaded(); a.volume = 0.5; a.loop = true; const b = a.cloneNode(); await ready(b); return [b.volume, b.loop, b.paused, b.src === a.src, b.readyState]",
  "in the page":
    "document.body.innerHTML = `<audio id=x src='${url}' preload=auto loop></audio>`; const a = document.getElementById('x'); await ready(a); await wait(20); return [state(a), a.loop, getComputedStyle(a).display]",
  "source elements":
    "document.body.innerHTML = `<audio id=x preload=auto><source src='nothing.foo' type='audio/foo'><source src='${url}' type='audio/wav'></audio>`; const a = document.getElementById('x'); await ready(a); await wait(20); return [a.readyState, a.currentSrc === url, a.src]",
  "canPlayType":
    "const a = new Audio(); return ['audio/mpeg', 'audio/ogg', 'audio/ogg; codecs=vorbis', 'audio/ogg; codecs=\"vorbis\"', 'audio/wav', 'audio/mp4', 'audio/mp4; codecs=\"mp4a.40.2\"', 'audio/flac', 'audio/foo', ''].map((type) => a.canPlayType(type))",
  "in a graph":
    "const context = new AudioContext(); const a = await loaded(); const node = context.createMediaElementSource(a); node.connect(context.destination); context.resume(); await a.play(); await end(a); return [node.mediaElement === a, a.ended]",
});
