// The canvas gets one picture. After that, only the page's text changes.
const device = await (await navigator.gpu.requestAdapter()).requestDevice();
const context = document.getElementById("game").getContext("webgpu");
context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
const encoder = device.createCommandEncoder();
const view = context.getCurrentTexture().createView();
encoder
  .beginRenderPass({
    colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 1, 1] }],
  })
  .end();
device.queue.submit([encoder.finish()]);
