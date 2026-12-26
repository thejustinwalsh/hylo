import { afterEach, describe, expect, test } from "vitest";
import { hostList, networkOf } from "../src/hosts.ts";
import { allowHosts, refusal } from "../../host/workers/allowed-hosts.ts";

const reaches = (hosts: string[], address: string) => {
  allowHosts(hostList(hosts));
  return refusal(new URL(address)) === "";
};

describe("the hosts that an app may reach", () => {
  // Later tests in this process can use the network.
  afterEach(() => allowHosts(undefined));

  test("a name is one host, on every port", () => {
    expect(reaches(["cdn.test"], "https://cdn.test/a.png")).toBe(true);
    expect(reaches(["cdn.test"], "wss://cdn.test:8443/")).toBe(true);
    for (const other of ["a.cdn.test", "notcdn.test", "cdn.test.evil.test", "evil.test/cdn.test"])
      expect(reaches(["cdn.test"], `https://${other}`)).toBe(false);
    expect(reaches(["cdn.test"], "https://cdn.test@evil.test/")).toBe(false);
  });
  test("*. means the names below it", () => {
    expect(reaches(["*.cdn.test"], "https://a.b.cdn.test/")).toBe(true);
    expect(reaches(["*.cdn.test"], "https://cdn.test/")).toBe(false);
    expect(reaches(["*.cdn.test"], "https://evilcdn.test/")).toBe(false);
  });
  test("a port is that port, also when it is the usual one", () => {
    expect(reaches(["localhost:8080"], "http://localhost:8080/")).toBe(true);
    expect(reaches(["localhost:8080"], "http://localhost/")).toBe(false);
    expect(reaches(["cdn.test:443"], "https://cdn.test/")).toBe(true);
    expect(reaches(["cdn.test:443"], "http://cdn.test/")).toBe(false);
    expect(reaches(["cdn.test:80"], "https://cdn.test/")).toBe(false);
  });
  test("names are compared as in addresses", () => {
    expect(reaches(["CDN.Test", "bücher.test", "[::1]"], "https://cdn.TEST/")).toBe(true);
    expect(reaches(["bücher.test"], "https://xn--bcher-kva.test/")).toBe(true);
    expect(reaches(["[::1]:90"], "http://[::1]:90/")).toBe(true);
  });
  test("the app's own files are no host", () => {
    for (const own of ["file:///a.png", "data:,a", "blob:null/1"])
      expect(reaches([], own)).toBe(true);
    expect(reaches([], "https://cdn.test/")).toBe(false);
  });
  test("a wrong name stops the build", () => {
    for (const wrong of ["https://cdn.test", "cdn.test/a", "*", "a.*.test", "", "cdn.test:x"])
      expect(() => hostList([wrong])).toThrow("is not a host");
  });
  test("the option", () => {
    expect(networkOf(undefined)).toEqual({ network: true });
    expect(networkOf(true)).toEqual({ network: true });
    expect(networkOf(false)).toEqual({ network: false, hosts: [] });
    expect(networkOf(["CDN.test"])).toEqual({ network: true, hosts: ["cdn.test"] });
  });
});
