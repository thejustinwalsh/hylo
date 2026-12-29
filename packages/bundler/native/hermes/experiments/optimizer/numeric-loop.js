"use strict";
const display = typeof print === "function" ? print : console.log;
function kernel(limit, scale, seed) {
  let sum = seed;
  for (let i = 0; i < limit; i++) sum += i * scale + i * scale * scale + 7;
  return sum;
}
function run(calls) {
  let checksum = 0;
  for (let i = 0; i < calls; i++) {
    checksum += kernel(4096 + (i % 8), -1.25 + (i % 16) / 8, i / 16);
  }
  return checksum;
}
for (let warm = 0; warm < 7; warm++) run(200);
for (let sample = 0; sample < 9; sample++) {
  const start = performance.now();
  const checksum = run(350);
  display(JSON.stringify({ sample, ms: performance.now() - start, checksum }));
}
