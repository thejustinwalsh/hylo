# μBrowser host experiments

Run the headless experiments from the Hylo root with Node 26.9.0 and the locked three.js dependency.

```sh
bun run bootstrap
node examples/ubrowser/research/measure.ts
```

[reference.json](reference.json) records the actual outputs of seven experiments. The first drives the unmodified three.js r184 OrbitControls with a physical pointer snapshot sequence and synthesized gamepad events. Both drive a 20-pixel horizontal drag and produce identical camera coordinates. The host supplies document accessors, input state, an event target and a headless canvas. The remaining experiments exercise frame coordination, pointer event routing, merged input feeds, device-pixel-ratio resizing, animation cancellation and composable host capabilities.

The experiments use headless services and recorded input sequences. No graphics rendering, GPU timings or real hardware capture are measured. The executable script asserts the expected result for each case.
