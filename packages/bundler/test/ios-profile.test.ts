import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  certificateOf,
  checkProfile,
  entitlementsOf,
  readProfile,
  type Profile,
} from "../src/ios-profile.ts";

let folder: string;
let certificate: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "hylo-profile-"));
  const file = join(folder, "cert.pem");
  // A certificate of this test only. Its key is thrown away.
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(folder, "key.pem")].concat([
      "-out",
      file,
      "-days",
      "2",
      "-subj",
      "/CN=Apple Development: Test (ABC)/O=Test",
    ]),
    { stdio: "ignore" },
  );
  certificate = readFileSync(file, "utf8").replace(/-----.*?-----|\s/g, "");
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const profileFile = (app = "TEAM123456.com.example.*") => {
  const file = join(folder, "test.mobileprovision");
  // The real file has the list between the bytes of a signature.
  writeFileSync(
    file,
    `\x30\x80\xff<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Name</key><string>Test profile</string>
<key>Platform</key><array><string>iOS</string></array>
<key>ExpirationDate</key><date>2030-01-02T03:04:05Z</date>
<key>DeveloperCertificates</key><array><data>${certificate}</data></array>
<key>Entitlements</key><dict>
<key>application-identifier</key><string>${app}</string>
<key>keychain-access-groups</key><array><string>TEAM123456.*</string></array>
<key>get-task-allow</key><true/>
<key>com.apple.developer.team-identifier</key><string>TEAM123456</string>
</dict></dict></plist>\x00\xfe`,
    "latin1",
  );
  return file;
};

// Reading uses plutil, which only macOS has.
test.runIf(process.platform === "darwin")("reads a profile, and signs for one app only", () => {
  const profile = readProfile(profileFile());
  expect(profile).toMatchObject({ name: "Test profile", platforms: ["iOS"] });
  expect(profile.expires.toISOString()).toBe("2030-01-02T03:04:05.000Z");
  const { fingerprint } = profile.certificates[0]!;
  expect(fingerprint).toMatch(/^[0-9A-F]{40}$/);
  expect(certificateOf(profile, "Apple Development: Test (ABC)")).toBe(fingerprint);
  expect(certificateOf(profile, fingerprint.toLowerCase())).toBe(fingerprint);
  // codesign takes a part of a name. Hylo does not.
  expect(() => certificateOf(profile, "Apple Development")).toThrow("It allows: Apple Dev");
  expect(entitlementsOf(profile, "com.example.game")).toEqual({
    "application-identifier": "TEAM123456.com.example.game",
    "com.apple.developer.team-identifier": "TEAM123456",
    "get-task-allow": true,
  });
});

test("says when a file is no profile", () => {
  expect(() => readProfile(join(folder, "none"))).toThrow("there is no");
  const file = join(folder, "other");
  writeFileSync(file, "text");
  expect(() => readProfile(file)).toThrow("not a provisioning profile");
});

test("says before the build why a device would refuse the app", () => {
  const profile: Profile = {
    name: "",
    app: "TEAM123456.com.example.game",
    expires: new Date("2030-01-01"),
    platforms: ["iOS"],
    entitlements: {},
    certificates: [],
  };
  const now = new Date("2029-01-01");
  const check = (change: Partial<Profile>, id = "com.example.game", at = now) =>
    checkProfile({ ...profile, ...change }, id, at);
  expect(() => check({})).not.toThrow();
  expect(() => check({ app: "TEAM123456.*" }, "any.app")).not.toThrow();
  expect(() => check({}, "com.example.game.dev")).toThrow("--dev adds .dev");
  expect(() => check({ app: "TEAM123456.com.example.*" }, "org.game")).toThrow("Set --app-id");
  expect(() => check({}, undefined, new Date("2031-01-01"))).toThrow("expired on 2030-01-01");
  expect(() => check({ platforms: ["tvOS"] })).toThrow("tvOS, not for iOS");
});
