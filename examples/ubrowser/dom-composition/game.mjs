const button = document.querySelector("button");
const stage = document.querySelector("section");
const score = document.getElementById("score");

button.addEventListener("click", () => {
  score.textContent = "Score: 7";
  stage.classList.add("playing");
});
