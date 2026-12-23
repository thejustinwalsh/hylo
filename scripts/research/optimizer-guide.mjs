// Data for the optimizer page. Examples and measured results come from
// optimizations.mjs and the checked benchmark evidence.
export const optimizerIntro =
  "Hylo is an experimental TypeScript and JavaScript optimizer. It analyzes source before bundling and emits JavaScript that can avoid temporary objects, repeated property reads, helper calls and loop overhead. Use it on a hot path, inspect the decisions and compare the two builds on your runtime.";

export const optimizerSetup = {
  title: "Run the optimizer in Vite",
  description:
    "Install the package, then add Hylo in vite.config.ts. It runs the eight JavaScript passes listed below.",
  code: "import { defineConfig } from 'vite';\nimport { hylo } from 'hylo-optimizer/vite';\n\nexport default defineConfig({ plugins: [hylo()] });",
  followup:
    "Run your normal Vite build. The plugin guide explains decision callbacks, choosing passes and scoping modules.",
  link: "plugins.html",
  linkLabel: "Install and configure the bundler plugins",
};

export const optimizerGroups = [
  {
    title: "Data representation",
    ids: [
      "scalar-replacement",
      "scratch-reuse",
      "tuple-replacement",
      "shape-stabilization",
      "command-buffers",
    ],
    description:
      "Replace private records and tuples with locals, reuse non-retained scratch objects, stabilize field initialization, or split a local command buffer into field arrays.",
  },
  {
    title: "Loops and calls",
    ids: ["inlining", "loop-unrolling", "loop-bound-cache"],
    description:
      "Expand eligible helper calls and short fixed loops, or cache a private array's stable length.",
  },
  {
    title: "Expressions and cleanup",
    ids: ["simplification"],
    description:
      "Fold supported literal expressions, remove unused pure declarations, and simplify immediate reads from object literals.",
  },
  {
    title: "Shader analysis",
    ids: ["shader-eligibility"],
    description:
      "Report eligibility for ahead-of-time compilation of a material graph. The gate records a decision and leaves source unchanged.",
  },
];

// Compare whole lines after trimming indentation. The comparison is visual only;
// output is still the actual compiler output checked by optimizations.mjs.
export function optimizerLineDiff(input, output) {
  const before = input.trimEnd().split("\n");
  const after = output.trimEnd().split("\n");
  const a = before.map((line) => line.trim());
  const b = after.map((line) => line.trim());
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i] === b[j] ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const unchangedBefore = new Set();
  const unchangedAfter = new Set();
  let i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      unchangedBefore.add(i++);
      unchangedAfter.add(j++);
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }
  return {
    before: before.map((line, index) => ({ line, changed: !unchangedBefore.has(index) })),
    after: after.map((line, index) => ({ line, changed: !unchangedAfter.has(index) })),
  };
}
