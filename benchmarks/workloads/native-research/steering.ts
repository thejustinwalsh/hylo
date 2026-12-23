function steering(tick: number): number {
  const state = {} as { turn: number; push: number };
  if (tick & 1) {
    state.turn = 3;
    state.push = 7;
  } else {
    state.turn = -2;
    state.push = 5;
  }
  return state.turn + state.push;
}
export function main(): number {
  let sum = 0;
  for (let tick = 0; tick < 128; tick++) sum += steering(tick);
  return sum;
}
