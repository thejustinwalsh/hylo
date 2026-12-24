// Runs the original build and the optimized build of one app next to each
// other. Each button sends one action to both copies and steps both by the
// same number of frames. Then it reads the state of each copy and writes on
// the page whether they agree, whether either logged an error, and whether
// the state still makes sense. A browser test reads that verdict: see
// safety.spec.ts.
//
// `?app=three` or `?app=match-3d` picks the app. `?fault=N` makes the
// optimized copy miss every Nth action. That stands in for a miscompile, to
// show that the test notices one.

const APPS = {
  three: {
    title: "three.js scene",
    ready: (w) => w.__ready === true,
    actions: [
      ["Orbit left", { key: "ArrowLeft" }],
      ["Orbit right", { key: "ArrowRight" }],
      ["Orbit up", { key: "ArrowUp" }],
      ["Orbit down", { key: "ArrowDown" }],
      ["Zoom in", { key: "Equal" }],
      ["Zoom out", { key: "Minus" }],
      ["Add object", { key: "KeyA" }],
      ["Remove object", { key: "KeyD" }],
      ["Reverse spin", { key: "KeyS" }],
      ["Play clip", { key: "Space" }],
      ["Pick centre", { click: [0.5, 0.5] }],
      ["Pick left", { click: [0.3, 0.5] }],
      ["Pick right", { click: [0.7, 0.45] }],
      ["Pick high", { click: [0.5, 0.3] }],
      ["Pick low", { click: [0.45, 0.7] }],
      ["Run 1 frame", { frames: 1 }],
      ["Run 30 frames", { frames: 30 }],
    ],
    state: (w) => w.__state(),
    reached(state, far) {
      far.frames = Math.max(far.frames ?? 0, state.frame);
      far.picks = Math.max(far.picks ?? 0, state.picks);
      far.objectsMade = Math.max(far.objectsMade ?? 0, state.created);
      far.clipPlayed ||= state.animation[0] > 0;
    },
    invariants(state) {
      const problems = [];
      const finite = (values) => values.every((value) => Number.isFinite(value));
      if (state.objects.length !== state.created - state.removed) problems.push("object count");
      if (state.selected !== null && !state.objects.some((o) => o.name === state.selected)) {
        problems.push("selected object is not in the scene");
      }
      // With no object left the box is empty, and three.js writes an empty box as infinite.
      const bounded = state.objects.length === 0 || finite(state.bounds);
      if (!finite(state.camera) || !finite(state.pivot) || !bounded) {
        problems.push("a matrix or bound is not finite");
      }
      for (const object of state.objects) {
        const length = Math.hypot(...object.quaternion);
        if (Math.abs(length - 1) > 1e-4) problems.push(`${object.name} quaternion is not unit`);
        if (!finite(object.world)) problems.push(`${object.name} matrix is not finite`);
      }
      if (state.orbit[2] < 3 || state.orbit[2] > 20) problems.push("camera distance out of range");
      if (state.orbit[1] < 0.2 - 1e-9 || state.orbit[1] > 2.9 + 1e-9)
        problems.push("polar angle out of range");
      return problems;
    },
  },
  "match-3d": {
    title: "Match-3D",
    ready: (w) => typeof w.__game === "function" && w.document.querySelector(".m3d-btn") !== null,
    actions: [
      ["Start", { key: "Enter" }],
      ["Left", { key: "ArrowLeft" }],
      ["Right", { key: "ArrowRight" }],
      ["Rotate", { key: "ArrowUp" }],
      ["Soft drop", { key: "ArrowDown" }],
      ["Hard drop", { key: "Space" }],
      ["Pause", { key: "KeyP" }],
      ["Restart", { key: "KeyR" }],
      ["Run 1 frame", { frames: 1 }],
      ["Run 20 frames", { frames: 20 }],
      ["Run 90 frames", { frames: 90 }],
    ],
    state(w) {
      const game = w.__game();
      const text = (selector) =>
        Array.from(w.document.querySelectorAll(selector), (node) => node.textContent.trim());
      return {
        phase: game ? game.state : "none",
        board: game ? game.snapshot() : null,
        elapsed: game ? Math.round(game._elapsed * 1e6) / 1e6 : 0,
        hud: text(".m3d-hud b, .m3d-hud [class*=value], .m3d-menu-stat b"),
        comboClasses: Array.from(w.document.querySelectorAll("[class*=combo]"), (n) => n.className),
        menuHidden: w.document.querySelector(".m3d-menu")?.hidden ?? null,
      };
    },
    reached(state, far) {
      far.phases = [...new Set([...(far.phases ?? []), state.phase])].sort();
      const board = state.board;
      if (!board) return;
      far.score = Math.max(far.score ?? 0, board.score);
      far.level = Math.max(far.level ?? 0, board.level);
      far.lines = Math.max(far.lines ?? 0, board.lines);
      const filled = board.grid.flat().filter((cell) => cell !== null && cell !== undefined).length;
      far.cellsFilled = Math.max(far.cellsFilled ?? 0, filled);
    },
    invariants(state, previous) {
      const problems = [];
      if (!["none", "menu", "playing", "paused", "gameover"].includes(state.phase)) {
        problems.push(`unknown phase ${state.phase}`);
      }
      const board = state.board;
      if (!board) return problems;
      if (board.grid.length !== board.rows) problems.push("grid height changed");
      for (const row of board.grid) {
        if (row.length !== board.cols) problems.push("grid width changed");
        for (const cell of row) {
          if (
            cell !== null &&
            cell !== undefined &&
            typeof cell !== "number" &&
            typeof cell !== "object"
          ) {
            problems.push("a cell holds something that is not a gem");
          }
        }
      }
      if (!Number.isInteger(board.score) || board.score < 0) problems.push("score is not a count");
      if (!Number.isInteger(board.level) || board.level < 1) problems.push("level is below one");
      if (board.falling) {
        if (board.falling.x < 0 || board.falling.x >= board.cols)
          problems.push("falling column is off the board");
        if (board.falling.gems.length !== 3) problems.push("falling column is not three gems");
      }
      if (board.over && state.phase === "playing")
        problems.push("the board is over but the game plays on");
      const before = previous?.board;
      if (
        before &&
        !before.over &&
        previous.phase === state.phase &&
        board.score < before.score &&
        board.lines >= before.lines
      ) {
        problems.push("score went down");
      }
      return problems;
    },
  },
};

const query = new URLSearchParams(location.search);
const app = APPS[query.get("app") ?? "three"];
const fault = Number(query.get("fault") ?? 0);
const name = query.get("app") ?? "three";
const frames = {
  original: document.getElementById("original"),
  optimized: document.getElementById("optimized"),
};
const verdict = document.getElementById("verdict");
document.getElementById("title").textContent = `${app.title}: as written and optimized`;

const errors = [];
const invariantProblems = [];
let actions = 0;
let agreed = true;
let previous = null;
// How far into the app the run got, so a run that only sat on a menu shows.
const far = {};

function publish(message) {
  verdict.dataset.equal = String(agreed);
  verdict.dataset.difference = difference;
  verdict.dataset.errors = errors.join(" | ");
  verdict.dataset.invariants = invariantProblems.join(" | ");
  verdict.dataset.actions = String(actions);
  verdict.textContent = message;
}

/** Where two values first differ, as a path and the two values found there. */
function firstDifference(a, b, path = "state") {
  if (Object.is(a, b)) return null;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return `${path}: ${JSON.stringify(a)} as written, ${JSON.stringify(b)} optimized`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const found = firstDifference(a[key], b[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

let difference = "";

function read(which) {
  const w = frames[which].contentWindow;
  return { state: app.state(w), draws: w.__hylo.draws(), errors: w.__hylo.errors() };
}

function compare(label) {
  let original;
  let optimized;
  try {
    original = read("original");
    optimized = read("optimized");
  } catch (error) {
    errors.push(`reading state failed: ${error}`);
    publish(`After ${label}: the state could not be read.`);
    return;
  }
  const [a, b] = [JSON.stringify(original), JSON.stringify(optimized)];
  document.getElementById("original-state").textContent = a.slice(0, 1500);
  document.getElementById("optimized-state").textContent = b.slice(0, 1500);
  if (a !== b) {
    agreed = false;
    difference ||= `after ${actions} actions (${label}), ${firstDifference(original, optimized)}`;
  }
  for (const which of ["original", "optimized"]) {
    for (const error of which === "original" ? original.errors : optimized.errors) {
      const entry = `${which}: ${error}`;
      if (!errors.includes(entry)) errors.push(entry);
    }
  }
  for (const problem of app.invariants(optimized.state, previous)) {
    if (!invariantProblems.includes(problem)) invariantProblems.push(problem);
  }
  previous = optimized.state;
  app.reached(optimized.state, far);
  // Tell the script that started this page how far the run got.
  navigator.sendBeacon(
    "/report",
    JSON.stringify({
      app: name,
      fault,
      actions,
      agreed,
      difference,
      problems: [...errors, ...invariantProblems].join(" | ").slice(0, 600),
      errors: errors.length,
      invariants: invariantProblems.length,
      draws: original.draws,
      far,
      rendering:
        frames.optimized.contentWindow.__rendering ??
        (frames.optimized.contentDocument.querySelector("canvas") ? "canvas" : null),
    }),
  );
  publish(
    `After ${actions} actions (${label}): ${agreed ? "the builds agree" : "THE BUILDS DIFFER"}, ` +
      `${errors.length} errors, ${invariantProblems.length} broken invariants, ` +
      `${original.draws} random draws.`,
  );
}

function perform(label, action) {
  actions++;
  for (const which of ["original", "optimized"]) {
    if (which === "optimized" && fault > 0 && actions % fault === 0) continue;
    const control = frames[which].contentWindow.__hylo;
    if (action.key) control.key(action.key);
    if (action.click) control.click(action.click[0], action.click[1]);
    control.step(action.frames ?? 2);
  }
  compare(label);
}

async function load(which) {
  const frame = frames[which];
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.src = `./${name}/${which}/index.html`;
  await loaded;
  const started = Date.now();
  while (!app.ready(frame.contentWindow)) {
    if (Date.now() - started > 60000) throw new Error(`${which} build did not become ready`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

try {
  await Promise.all([load("original"), load("optimized")]);
  for (const which of ["original", "optimized"]) frames[which].contentWindow.__hylo.takeControl();
  const controls = document.getElementById("controls");
  for (const [label, action] of app.actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => perform(label, action));
    controls.append(button);
  }
  verdict.dataset.ready = "true";
  compare("loading");
} catch (error) {
  errors.push(String(error));
  publish(`Loading failed: ${error}`);
}
