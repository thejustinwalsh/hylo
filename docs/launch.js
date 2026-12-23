const active = document.querySelector("nav [aria-current]");
if (active) active.parentElement.scrollLeft = Math.max(0, active.offsetLeft - 40);
const panels = document.querySelectorAll("[data-example]");
const choices = document.querySelectorAll("[data-choice]");
function choose(index) {
  for (const option of choices)
    option.setAttribute("aria-pressed", String(option.dataset.choice === index));
  for (const panel of panels) panel.hidden = panel.dataset.example !== index;
  document
    .querySelectorAll("[data-outcome]")
    .forEach((p) => (p.hidden = p.dataset.outcome !== index));
  window.dispatchEvent(new CustomEvent("example", { detail: Number(index) }));
}
for (const button of choices) button.addEventListener("click", () => choose(button.dataset.choice));
const copy = document.querySelector(".step button");
copy?.addEventListener("click", async () => {
  const command = document.querySelector(".step code");
  try {
    await navigator.clipboard.writeText(command.textContent);
    copy.textContent = "Copied";
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(command);
    copy.textContent = "Selected";
  }
  setTimeout(() => (copy.textContent = "Copy"), 1800);
});
const sample = document.querySelector("#uv");
if (sample) {
  const update = () => {
    const t = Number(sample.value) / 100;
    const rgb = [0.1 + 0.9 * t, 0.2 + 0.25 * t, 0.9 - 0.8 * t];
    document.querySelector("#rgb").textContent = "RGB  " + rgb.map((x) => x.toFixed(3)).join("  ");
    document.querySelector("#mixPoint").setAttribute("cx", String(35 + t * 380));
  };
  sample.addEventListener("input", update);
  update();
}
