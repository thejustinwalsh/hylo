function graph(name) {
  if (name === "shaders")
    return `<defs><linearGradient id="mix"><stop stop-color="rgb(10%,20%,90%)"/><stop offset="1" stop-color="rgb(100%,45%,10%)"/></linearGradient></defs>
    <rect x="35" y="38" width="380" height="144" fill="url(#mix)"/><circle id="mixPoint" cx="225" cy="110" r="8" stroke="white" stroke-width="2" fill="none"/>
    <path d="M35 182v7M225 182v7M415 182v7" stroke="#bdc7da"/>
    <text x="35" y="208">0</text><text x="225" y="208">uv.x = 0.5</text><text x="415" y="208">1</text>`;
  if (name === "native") {
    return [1, 2, 3, 4, 5]
      .map(
        (
          v,
          i,
        ) => `<rect x="${40 + i * 78}" width="54" height="${6 * v * v}" y="${180 - 6 * v * v}" fill="${["#ad82f6", "#9393f8", "#64bafa", "#41d8ea", "#55e8c7"][i]}"/>
      <text x="${67 + i * 78}" y="${168 - 6 * v * v}">${v * v}</text><text x="${67 + i * 78}" y="203">${v}²</text>`,
      )
      .join("");
  }
  if (name === "benchmarks") {
    const branch = (x, y, n, dx) =>
      n < 2
        ? dot(x, y, String(n), n ? "#59dfcc" : "#b984fa")
        : `<path d="M${x - dx} ${y + 47}L${x} ${y}L${x + dx} ${y + 47}" stroke="#7587ad" fill="none"/>${branch(x - dx, y + 47, n - 1, dx / 2)}${branch(x + dx, y + 47, n - 2, dx / 2)}${dot(x, y, String(n), "#80d8f7")}`;
    return branch(225, 22, 5, 101);
  }
  const rows = {
    optimizer: [
      ["Local", "d.dx"],
      ["Read", "number"],
      ["Save", "object"],
    ],
    plugins: [
      ["app.ts", "6 × 7"],
      ["Hylo", "42"],
      ["Bun", "42"],
    ],
    ubrowser: [
      ["Input", "pointermove"],
      ["Callback", "16 ms"],
      ["Canvas", "present"],
    ],
    test262: [
      ["2 paths", "map.js"],
      ["−1 helper", "_FIXTURE.js"],
      ["1 case", "map.js"],
    ],
  }[name];
  return (
    `<path stroke="#567791" fill="none" d="M70 103H380M144 97l6 6-6 6M300 97l6 6-6 6"/>` +
    rows
      .map(
        ([label, detail], i) =>
          `${dot(73 + i * 152, 103, label, ["#be90ff", "#71d1f8", "#57e4c6"][i], 48)}<text x="${73 + i * 152}" y="179">${detail}</text>`,
      )
      .join("")
  );
}
function dot(x, y, label, color, r = 14) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="#151d27" stroke="${color}"/><text x="${x}" y="${y + 4}" fill="${color}">${label}</text>`;
}
export function figure(id, caption) {
  return `<figure><svg viewBox="0 0 450 234" width="450" height="234" aria-hidden="true" fill="#bac8d9" font-family="ui-monospace,monospace" font-size="12" text-anchor="middle">
    <defs><pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".75" fill="#364050"/></pattern></defs>
    <rect width="450" height="234" fill="url(#grid)"/><path d="M0 9H18M9 0V18M432 9H450M441 0V18M0 225H18M9 216V234M432 225H450M441 216V234" stroke="#596575"/>${graph(id)}</svg>
    <figcaption>${caption}</figcaption></figure>`;
}
