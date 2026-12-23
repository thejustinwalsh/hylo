const N = 64;
const ITERATIONS = 100000000;
let seed = 42;
const x: number[] = [];
for (let i = 0; i < N; i++) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  x.push(0.5 + (seed / 2147483647) * 0.5);
}
const start = Date.now();
let sum = 1.0;
for (let i = 0; i < ITERATIONS; i++) sum = sum * x[i % N] + x[(i * 7) % N];
const elapsed = Date.now() - start;
console.log("loop_data_dependent:" + elapsed);
console.log("sum:" + sum);
