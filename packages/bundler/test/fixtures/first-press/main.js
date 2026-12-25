// The first click loads the game, and the second one starts it. Each makes a pipeline.
const button = document.getElementById("load");
const canvas = document.getElementById("game");
let started = false;

button.addEventListener("click", async () => {
  if (started) return;
  started = true;
  const device = await (await navigator.gpu.requestAdapter()).requestDevice();
  const context = canvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format });
  const pipelineOf = (color) => {
    const module = device.createShaderModule({
      code: `@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment fn f() -> @location(0) vec4f { return vec4f(${color}, 1.0); }`,
    });
    return device.createRenderPipeline({
      layout: "auto",
      vertex: { module },
      fragment: { module, targets: [{ format }] },
    });
  };
  let pipeline = pipelineOf("1.0, 0.0, 0.0");
  button.addEventListener("click", () => {
    pipeline = pipelineOf("0.0, 1.0, 0.0");
    button.dataset.state = "playing";
  });
  const frame = () => {
    const encoder = device.createCommandEncoder();
    const view = context.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    button.dataset.state ??= "loaded";
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
