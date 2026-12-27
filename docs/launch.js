const research = document.querySelector(".research-menu");
document.addEventListener("click", (event) => {
  if (!research.contains(event.target)) research.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && research.open) {
    research.open = false;
    research.querySelector("summary").focus();
  }
});
research.addEventListener("focusout", (event) => {
  if (event.relatedTarget && !research.contains(event.relatedTarget)) research.open = false;
});
const panels = document.querySelectorAll("[data-example]");
const choices = document.querySelectorAll("[data-choice]");
function choose(index) {
  for (const option of choices)
    option.setAttribute("aria-pressed", String(option.dataset.choice === index));
  for (const panel of panels) panel.hidden = panel.dataset.example !== index;
  document
    .querySelectorAll("[data-outcome]")
    .forEach((p) => (p.hidden = p.dataset.outcome !== index));
}
for (const button of choices) button.addEventListener("click", () => choose(button.dataset.choice));
for (const step of document.querySelectorAll(".step")) {
  const copy = step.querySelector("button");
  const command = step.querySelector("code");
  if (!copy || !command) continue;
  const label = copy.getAttribute("aria-label");
  const feedback = document.createElement("span");
  feedback.className = "sr-only";
  feedback.setAttribute("role", "status");
  step.append(feedback);
  let reset;
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(command.textContent);
      copy.textContent = "Copied";
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(command);
      copy.textContent = "Selected";
    }
    clearTimeout(reset);
    feedback.textContent =
      copy.textContent === "Copied" ? "Copied to clipboard" : "Text selected for copying";
    copy.setAttribute("aria-label", feedback.textContent);
    reset = setTimeout(() => {
      copy.textContent = "Copy";
      copy.setAttribute("aria-label", label);
      feedback.textContent = "";
    }, 1800);
  });
}
const sample = document.querySelector("#uv");
if (sample) {
  const update = () => {
    const t = Number(sample.value) / 100;
    const rgb = [0.1 + 0.9 * t, 0.2 + 0.25 * t, 0.9 - 0.8 * t];
    document.querySelector("#rgb").textContent = "RGB  " + rgb.map((x) => x.toFixed(3)).join("  ");
    document.querySelector("#mixPoint").setAttribute("cx", String(35 + t * 380));
    document.querySelector("#uvLabel").textContent = "uv.x = " + t.toFixed(2);
  };
  sample.addEventListener("input", update);
  update();
}
