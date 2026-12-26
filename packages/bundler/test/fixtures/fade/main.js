// Menus that fade in, on a page that has no canvas yet. For one, a script makes the first
// style, and for the other the frame before.
const start = performance.now();
const since = () => Math.round(performance.now() - start);
for (const main of document.querySelectorAll("main")) {
  main.addEventListener("transitionend", () =>
    console.log(`${main.id}: ${getComputedStyle(main).opacity} after ${since()} ms`),
  );
  if (main.id === "read") getComputedStyle(main).opacity;
  requestAnimationFrame(() => requestAnimationFrame(() => main.classList.add("shown")));
}
