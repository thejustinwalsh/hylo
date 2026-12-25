// A provisioning profile (.mobileprovision): which app may run on which devices, and who may
// sign it. Everything here comes from the file that the developer names. Nothing looks in the
// keychain, which only codesign reads, for the one certificate that the developer names.
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { PlistValue } from "./mac-app.ts";

export interface Profile {
  readonly name: string;
  /** The team and the app, such as TEAM123456.com.example.game or TEAM123456.*. */
  readonly app: string;
  readonly expires: Date;
  readonly platforms: readonly string[];
  readonly entitlements: { readonly [key: string]: PlistValue };
  readonly certificates: readonly { readonly name: string; readonly fingerprint: string }[];
}

/** Reads the property list inside the profile's signature. */
export function readProfile(file: string): Profile {
  if (!existsSync(file))
    throw new Error(`--profile is a .mobileprovision file, and there is no ${file}`);
  const text = readFileSync(file, "latin1");
  const [list] = /<\?xml[^]*?<\/plist>/.exec(text) ?? [];
  const wrong = () => new Error(`${file} is not a provisioning profile`);
  if (!list) throw wrong();
  const ask = (key: string, format: "raw" | "json") => {
    const { status, stdout } = spawnSync("plutil", ["-extract", key, format, "-o", "-", "-"], {
      input: Buffer.from(list, "latin1"),
      encoding: "utf8",
    });
    return status === 0 ? stdout.trim() : undefined;
  };
  const entitlements = JSON.parse(ask("Entitlements", "json") ?? "{}") as Profile["entitlements"];
  const app = entitlements["application-identifier"];
  const expires = new Date(ask("ExpirationDate", "raw") ?? "");
  if (typeof app !== "string" || Number.isNaN(expires.getTime())) throw wrong();
  const certificates = [];
  for (let index = 0; ; index++) {
    const data = ask("DeveloperCertificates." + index, "raw");
    if (!data) break;
    const { subject, fingerprint } = new X509Certificate(Buffer.from(data, "base64"));
    certificates.push({
      name: /^CN=(.*)$/m.exec(subject)?.[1] ?? "",
      fingerprint: fingerprint.replaceAll(":", ""),
    });
  }
  return {
    name: ask("Name", "raw") ?? "",
    app,
    expires,
    platforms: JSON.parse(ask("Platform", "json") ?? "[]") as string[],
    entitlements,
    certificates,
  };
}

/** Throws when an iPhone would refuse the app `id` with this profile. */
export function checkProfile(profile: Profile, id: string, now = new Date()): void {
  const { app, expires, platforms } = profile;
  if (!platforms.includes("iOS"))
    throw new Error(`The profile is for ${platforms.join(" and ") || "no system"}, not for iOS`);
  if (expires <= now)
    throw new Error(`The profile expired on ${expires.toISOString().slice(0, 10)}. Make a new one`);
  const allowed = app.slice(app.indexOf(".") + 1);
  if (allowed.endsWith("*") ? !id.startsWith(allowed.slice(0, -1)) : id !== allowed)
    throw new Error(
      `The profile is for the app id ${allowed}, and this app is ${id}. Set --app-id` +
        (id.endsWith(".dev") ? ". A build with --dev adds .dev to it" : ""),
    );
}

/** The fingerprint of the named certificate, so that codesign cannot take another one. */
export function certificateOf({ certificates }: Profile, identity: string): string {
  const found = certificates.filter(
    ({ name, fingerprint }) => name === identity || fingerprint === identity.toUpperCase(),
  );
  if (found.length === 1) return found[0]!.fingerprint;
  throw new Error(
    found.length
      ? `The profile has ${found.length} certificates with the name ${identity}. Give --sign the fingerprint of one: ` +
          found.map(({ fingerprint }) => fingerprint).join(", ")
      : `The profile does not allow the certificate ${identity}. It allows: ` +
          (certificates.map(({ name }) => name).join(", ") || "none"),
  );
}

/** What the signed app may do: the entries that every app has, for this one app. */
export function entitlementsOf({ app, entitlements }: Profile, id: string): PlistValue {
  const own = ["com.apple.developer.team-identifier", "get-task-allow", "beta-reports-active"];
  return {
    "application-identifier": app.slice(0, app.indexOf(".") + 1) + id,
    ...Object.fromEntries(
      own.flatMap((key) => (key in entitlements ? [[key, entitlements[key]!]] : [])),
    ),
  };
}
