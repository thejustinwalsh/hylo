import { expect, it } from "vitest";
import { chooseAndroid, chooseSimulator, encode, messages } from "../src/phone-dev.ts";

const simulator = (name: string, version: string, state = "Shutdown") => ({
  name,
  state,
  udid: name + version,
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-" + version.replace(".", "-"),
});

it("takes the simulator that runs, or an iPhone of the newest iOS", () => {
  const list = [
    simulator("iPhone 13", "15.5", "Booted"),
    simulator("iPhone 16", "18.5"),
    simulator("iPad Air", "27.2"),
    simulator("iPhone 17", "27.2"),
  ];
  expect(chooseSimulator(list).udid).toBe("iPhone 1727.2");
  expect(chooseSimulator([...list, simulator("iPad Pro", "17.0", "Booted")]).name).toBe("iPad Pro");
  expect(chooseSimulator(list, "iPhone 16").udid).toBe("iPhone 1618.5");
  expect(() => chooseSimulator(list, "iPhone 13")).toThrow("iPhone 17 (iPhone 1727.2)");
  expect(() => chooseSimulator([])).toThrow("Add one in Xcode");
});

it("takes the only Android device, and asks when there are more", () => {
  const head = "List of devices attached\n";
  expect(chooseAndroid(head)).toBeUndefined();
  expect(chooseAndroid(head + "emulator-5554\tdevice\nABC\tunauthorized\n")).toBe("emulator-5554");
  const two = head + "emulator-5554\tdevice\nABC\tdevice\n";
  expect(() => chooseAndroid(two)).toThrow("--device: emulator-5554, ABC");
  expect(chooseAndroid(two, "ABC")).toBe("ABC");
  expect(() => chooseAndroid(two, "XYZ")).toThrow("no device XYZ");
  expect(() => chooseAndroid(head + "ABC\tunauthorized\n", "ABC")).toThrow("Allow USB debugging");
});

it("reads messages from a stream that is cut anywhere", () => {
  const stream = Buffer.concat([
    encode({ type: "a", id: 1, text: "é" }, Buffer.from([1, 2, 3])),
    encode({ type: "b", id: 2 }),
  ]);
  for (let size = 1; size <= stream.length; size++) {
    const found: unknown[] = [];
    const read = messages(({ type }, body) => found.push([type, [...body]]));
    for (let at = 0; at < stream.length; at += size) read(stream.subarray(at, at + size));
    expect(found).toEqual([
      ["a", [1, 2, 3]],
      ["b", []],
    ]);
  }
});
