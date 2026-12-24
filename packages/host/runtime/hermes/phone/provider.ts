// webgpu/audio/provider.ts for a phone: the sound stops when the app leaves the
// screen, and goes on when it is back.
import { audio } from "../../../webgpu/audio/provider.ts";
import { pauseAudio } from "../audio/native.ts";
import { on, phone } from "./app.ts";

export { audio };

phone.hylo_phone_audio();
// After the page's own listeners, which can stop the music themselves.
on("save", () => pauseAudio(true));
on("show", () => pauseAudio(false));
