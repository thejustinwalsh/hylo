export function shaderPreview() {
  // The selected position is used by launch.js to compute the RGB value in the
  // gradient formula. This is a CPU illustration of the actual shader input.
  return `<figure class="shader-preview">
    <svg viewBox="0 0 450 128" width="450" height="128" aria-label="Color gradient from blue to orange with midpoint selected.">
      <defs><linearGradient id="mix"><stop stop-color="rgb(10%,20%,90%)"/><stop offset="1" stop-color="rgb(100%,45%,10%)"/></linearGradient></defs>
      <rect x="35" y="8" width="380" height="87" rx="4" fill="url(#mix)"/>
      <circle id="mixPoint" cx="225" cy="50" r="8" stroke="white" stroke-width="2" fill="none"/>
      <g fill="#bac8d9" font-family="ui-monospace,monospace" font-size="12" text-anchor="middle"><text x="35" y="117">0</text><text id="uvLabel" x="225" y="117">uv.x = 0.50</text><text x="415" y="117">1</text></g>
    </svg>
    <figcaption>Gradient material (CPU preview)</figcaption>
    <div class="uv"><input type="range" id="uv" aria-label="Horizontal texture coordinate" value="50" min="0" max="100"><output id="rgb" for="uv">RGB 0.550 0.325 0.500</output></div>
  </figure>`;
}
