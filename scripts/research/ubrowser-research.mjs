import { readFileSync } from "node:fs";

const source = "examples/ubrowser/research/measure.ts";
const reference = "examples/ubrowser/research/reference.json";
const program = readFileSync(source, "utf8");
const data = JSON.parse(readFileSync(reference, "utf8"));
const e = data.experiments;
const repo = "https://github.com/thejustinwalsh/hylo";

function excerpt(start, end) {
  const from = program.indexOf(start);
  const to = program.indexOf(end, from);
  if (from < 0 || to < from) throw new Error("μBrowser example excerpt not found: " + start);
  return program.slice(from, to).trim();
}

const entry = (id, title, description, impact, detail, input, output) => ({
  id,
  title,
  description,
  impact,
  detail,
  input,
  output,
  inLabel: "Headless host excerpt",
  outLabel: "Checked Node result",
  source,
  reference,
});

const camera = (c) => c.position.map((coordinate) => coordinate.toFixed(6)).join(", ");

export const ubrowserResearch = [
  entry(
    "orbit-controls",
    "Reuse three.js camera controls",
    "Use the same three.js OrbitControls on a host canvas driven by mouse snapshots or a standard-layout gamepad.",
    "Identical camera position after a 20-pixel drag or two controller samples",
    `The actual three.js r${data.three} OrbitControls ran in Node ${data.node}. Both input sequences produced exactly the same camera position and distance to the target. The test host supplies a canvas, its document accessors and a frame clock. μBrowser synthesizes and routes the pointer events. The camera was updated headlessly.`,
    excerpt("function orbit(", "// A host gathers"),
    `Mouse position    [${camera(e.orbit.mouse)}]
Gamepad position [${camera(e.orbit.gamepad)}]
Distance to target (mouse)   ${e.orbit.mouse.distance}
Distance to target (gamepad) ${e.orbit.gamepad.distance}`,
  ),
  entry(
    "frame-order",
    "Frame and input coordination",
    "Drive the application from a host loop. One update pumps host input, drains its enabled input feeds, runs scheduled animation callbacks and presents the canvas.",
    "One input pump and one presentation per update",
    "The trace records all four input feeds draining before the animation callback receives the host timestamp of 16. A single pump can collect input for every feed together.",
    excerpt("function frameOrder()", "  assert.deepEqual(trace"),
    e.frame.join("\n"),
  ),
  entry(
    "pointer-compatibility",
    "Mouse and pointer event dispatch",
    "Convert a host's polled position and button state into event callbacks for existing browser-oriented input handlers.",
    `${e.pointer.callbacks} listener deliveries for movement, press and release · ${e.pointer.idle} for unchanged input`,
    "The experiment registers listeners for seven event types on the canvas, document and window. Each receives the original canvas target. Unchanged snapshots emit no input events. The library supplies compatibility mouse events and a click on release. This is the library's event surface, with listener options ignored.",
    excerpt("function pointerDispatch()", "  assert.equal(idle"),
    `Idle callbacks: ${e.pointer.idle}\nActive callbacks: ${e.pointer.callbacks}\n\n${e.pointer.trace.join("\n")}`,
  ),
  entry(
    "controller-input",
    "Compose mouse and controller feeds",
    "Feed a single canvas from multiple host input sources. The gamepad helper maps orbit and pan sticks to pointer drags and triggers to wheel events.",
    "Eight recorded events from mouse motion, controller rotation, pan, zoom and disconnect",
    "Pointer IDs 1 and 2 identify the physical and synthetic pointers. Switching from orbit to pan releases the previous drag first. Disconnect releases the active button. The host receives capture and release calls through the physical pointer feed.",
    excerpt("function composeInputs()", "  assert.deepEqual(capture"),
    `${e.inputs.trace.join("\n")}\n\nHost capture calls\n${e.inputs.capture.map(([id, on]) => `pointer ${id}: ${on ? "capture" : "release"}`).join("\n")}`,
  ),
  entry(
    "canvas-resize",
    "High-DPI canvas resizing",
    "Resize events trigger a fresh read of the host's viewport and pixel ratio. Application listeners can use the updated canvas dimensions during the same update.",
    `${e.resize.css.join(" × ")} CSS pixels at ${e.resize.dpr}× pixel ratio produces ${e.resize.backing.join(" × ")} backing pixels`,
    "The host emits an old 100 × 100 notification. μBrowser uses the live viewport and updates the canvas before dispatching resize. The installed window getters also report the live viewport.",
    excerpt("function resizeSurface()", "  assert.deepEqual(trace"),
    `Notification: ${e.resize.staleEvent.join(" × ")}\nLive viewport: ${e.resize.css.join(" × ")}\nDevice pixel ratio: ${e.resize.dpr}\n${e.resize.trace[0]}`,
  ),
  entry(
    "frame-queue",
    "Predictable animation scheduling",
    "Queue the next animation callback and cancel a pending callback through the browser-style scheduling API. The host supplies the frame timestamp.",
    "One cancelled callback skipped · one requeued callback deferred",
    "During the first drain, the initial callback cancels its sibling and queues another callback. The new callback fires only on the next host frame.",
    excerpt("function frameQueue()", "  assert.deepEqual(afterFirst"),
    `After drain(16): ${e.queue.afterFirst.join(", ")}\nAfter drain(32): ${e.queue.trace.join(", ")}`,
  ),
  entry(
    "host-services",
    "Compose existing host capabilities",
    "Discover services already available in the host and wrap individual host methods. The decorator preserves live getters and the original method receiver.",
    `Node fetch reused · ${e.services.fallbackCalls} fallback initializations`,
    "The experiment wraps present() and changes the live width after constructing the decorator. The original method observes the new width, and Node's available fetch avoids constructing a substitute.",
    excerpt("function hostServices()", "  assert.equal(fetch"),
    `${e.services.trace.join("\n")}\nExisting fetch reused: ${e.services.reusedFetch}\nFallback calls: ${e.services.fallbackCalls}`,
  ),
];

export function ubrowserHero() {
  const angle = (input) =>
    ((Math.atan2(input.position[0], input.position[2]) * 180) / Math.PI).toFixed(0);
  return `<figure class="vector-comparison"><figcaption class="chart-heading">Unmodified three.js OrbitControls in a host</figcaption>
    <div class="chart-result compact"><strong>${Math.abs(Number(angle(e.orbit.mouse)))}°</strong><span>camera rotation from either input sequence</span></div>
    <div class="bar-label"><span>Mouse · 20-pixel drag</span><strong>${angle(e.orbit.mouse)}°</strong></div>
    <div class="bar-label"><span>Gamepad · two samples</span><strong>${angle(e.orbit.gamepad)}°</strong></div>
    <div class="chart-note">Both sequences start at (0, 0, 10) and end with identical camera coordinates, 10 units from the target. Headless three.js r${data.three}, Node ${data.node}.</div>
    <a class="chart-link" href="${repo}/blob/HEAD/${reference}">Recorded coordinates and input results ↗</a></figure>`;
}
