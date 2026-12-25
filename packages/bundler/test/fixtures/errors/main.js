// The build runs the page in Chrome first, and stops at an error there.
if (!navigator.webdriver) {
  console.error("error logged");
  const each = () => {
    requestAnimationFrame(each);
    throw new Error("error in a frame");
  };
  requestAnimationFrame(each);
  const button = document.getElementById("state");
  button.addEventListener("click", () => {
    throw new Error("error in a listener");
  });
  button.addEventListener("click", () => console.log("the next listener runs"));
  setTimeout(() => button.click(), 200);
  addEventListener("error", (event) => console.log("the page heard: " + event.message));
  setTimeout(() => {
    throw new Error("error in a timer");
  }, 100);
  Promise.reject(new Error("error in a promise"));
  const device = await (await navigator.gpu.requestAdapter()).requestDevice();
  device.createBuffer({ size: 4, usage: 0 });
  setTimeout(() => {
    button.textContent = "Later";
    requestAnimationFrame(() => {
      console.log("still here");
      window.close();
    });
  }, 2500);
}
