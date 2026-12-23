// Both kernels above come from the same TypeScript source. See scripts/research/scene.mjs.
const canvas = document.querySelector("#galaxy");
const pen = canvas.getContext("2d", { alpha: true });
const play = document.querySelector("#play");
const scrub = document.querySelector("#tick");
const count = document.querySelector("#objects");
const number = document.querySelector("#step");
const checksum = document.querySelector("#checksum");
let engine = engine1,
  state,
  current,
  frame;
const project = (b) => [b.x * 8.35, b.z * 3.62 + b.y * 9.1];
function draw() {
  pen.setTransform(2, 0, 0, 2, 0, 0);
  pen.clearRect(0, 0, 450, 234);
  pen.translate(225, 117);
  pen.rotate(-0.27);
  pen.globalCompositeOperation = "lighter";
  const colors = ["#ffe4aa", "#5dfbe2", "#47ccfb", "#657aff", "#bc81ff"];
  for (let i = 0; i < state.count; i++) {
    const b = state.bodies[i],
      [x, y] = project(b);
    const color = colors[Math.min(4, Math.floor(state.radius[i] / 5))];
    pen.fillStyle = color;
    pen.globalAlpha = 0.42 + (0.5 * ((i * 17) % 31)) / 30;
    const s = i % 37 === 0 ? 1.8 : 1.05;
    pen.fillRect(x, y, s, s);
    if (i % 13 === 0) {
      pen.globalAlpha = 0.085;
      pen.fillRect(x - 1, y - 1, 3.5, 3.5);
    }
  }
  pen.globalAlpha = 1;
  number.textContent = current;
  scrub.value = current;
  count.textContent = (engine === engine0 ? state.count * current : 0).toLocaleString("en-US");
  checksum.textContent = engine.checksum(state).toFixed(3);
}
function seek(t, reset = false) {
  if (!state || t < current || reset) {
    state = new engine.Particles();
    current = 0;
  }
  for (; current < t; current++) engine.stepAll(state);
  draw();
}
function stop() {
  cancelAnimationFrame(frame);
  frame = undefined;
  play.textContent = current === 140 ? "Replay" : "Play";
}
function step() {
  seek(current + 1);
  if (current < 140) frame = requestAnimationFrame(step);
  else stop();
}
play.addEventListener("click", () => {
  if (frame !== undefined) {
    stop();
    return;
  }
  if (current === 140) seek(0);
  play.textContent = "Pause";
  frame = requestAnimationFrame(step);
});
scrub.addEventListener("input", () => {
  seek(Number(scrub.value));
  stop();
});
const choices = document.querySelectorAll("[data-simulation]");
for (const button of choices) {
  button.addEventListener("click", () => {
    for (const choice of choices) choice.setAttribute("aria-pressed", String(choice === button));
    engine = button.dataset.simulation === "1" ? engine1 : engine0;
    seek(current, true);
  });
}
seek(140);
stop();
