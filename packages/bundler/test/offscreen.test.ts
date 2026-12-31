import { expect, it } from "vitest";
import { bitmapsOf, ImageData, pixelsOf } from "../../host/blitz-dom/bitmaps.ts";
import {
  OffscreenCanvas,
  OffscreenCanvasRenderingContext2D,
  ImageBitmapRenderingContext,
} from "../../host/blitz-dom/offscreen.ts";
import { cloneImagesWith } from "../../host/workers/image-messages.ts";
import { scriptGaps } from "../src/gaps.ts";

const snapshot = bitmapsOf(() => {
  throw Error("Unexpected file decode");
});
const clone = cloneImagesWith(structuredClone);

it("moves an unbound canvas once, preserving aliases and rejecting a bound surface", () => {
  const original = new OffscreenCanvas(2, 1);
  expect(() => clone(original)).toThrowError(expect.objectContaining({ name: "DataCloneError" }));
  const { first, second } = clone(
    { first: original, second: original },
    { transfer: [original as never] },
  );
  expect(first).toBe(second);
  expect(first.width).toBe(2);
  expect(original.width).toBe(0);
  expect(() => original.getContext("2d")).toThrowError(
    expect.objectContaining({ name: "InvalidStateError" }),
  );
  first.getContext("2d");
  const good = new OffscreenCanvas(1, 1);
  for (const other of [first, original, good]) {
    expect(() => clone(good, { transfer: [good, other] as never })).toThrow();
    expect(good.width).toBe(1);
  }
  expect(scriptGaps('new OffscreenCanvas(1,1).getContext("bitmaprenderer")', "card.ts")).toEqual(
    [],
  );
});

it("keeps snapshots stable and hands off only completed pixels", async () => {
  const canvas = new OffscreenCanvas(3, 1);
  const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  expect(ctx).toBeInstanceOf(OffscreenCanvasRenderingContext2D);
  expect(canvas.getContext("2d")).toBe(ctx);
  expect(canvas.getContext("bitmaprenderer")).toBeNull();
  ctx.fillStyle = "#f00";
  ctx.fillRect(0, 0, 3, 1);
  const prior = await snapshot(canvas);
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray([0, 255, 0, 255, 0, 0, 255, 255]), 2),
    0,
    0,
    1,
    0,
    1,
    1,
  );
  ctx.drawImage(canvas, 0, 0, 2, 1, 1, 0, 2, 1);
  ctx.clearRect(0, 0, 1, 1);
  const frame = canvas.transferToImageBitmap();
  expect([...pixelsOf(frame)!.data]).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 255]);
  expect([...pixelsOf(prior)!.data]).toEqual([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  expect(ctx.getImageData(0, 0, 3, 1).data.every((byte) => byte === 0)).toBe(true);
  const display = new OffscreenCanvas(3, 1);
  const sink = display.getContext("bitmaprenderer") as ImageBitmapRenderingContext;
  sink.transferFromImageBitmap(frame);
  expect(frame.width).toBe(0);
  expect(() => sink.transferFromImageBitmap(frame)).toThrow();
  expect([...pixelsOf(display.transferToImageBitmap())!.data]).toEqual([
    0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 255,
  ]);
});
