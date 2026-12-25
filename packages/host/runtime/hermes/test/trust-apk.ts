// trust-apk.ts <app.apk> <issuer.crt> <app id> <new folder> [dev]: the same Android app with a second list
// of trusted issuers, for net.ts. A release of hylo build has only the system's list, and no option
// changes that. The program, the Java code and the files stay as they are.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { androidManifest } from "../../../../bundler/src/phone-app.ts";

const [apk, issuer, id, to, kind] = process.argv.slice(2) as [string, string, string, string, string?];
const folder = resolve(to);
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const tool = (name: string) => join(sdk, "build-tools/36.0.0", name);
const java = process.env.JAVA_HOME ?? "/Applications/Android Studio.app/Contents/jbr/Contents/Home";
const run = (file: string, ...args: string[]) =>
  execFileSync(file, args, {
    cwd: folder,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, JAVA_HOME: java, PATH: `${java}/bin:${process.env.PATH}` },
  });
for (const each of ["was", "res/xml", "res/raw", "res/values", "new"])
  mkdirSync(join(folder, each), { recursive: true });
run("unzip", "-q", resolve(apk), "-d", "was");
copyFileSync(issuer, join(folder, "res/raw/issuer.crt"));
writeFileSync(
  join(folder, "res/xml/net.xml"),
  '<network-security-config><base-config><trust-anchors><certificates src="system" />' +
    '<certificates src="@raw/issuer" /></trust-anchors></base-config></network-security-config>',
);
writeFileSync(
  join(folder, "res/values/app.xml"),
  '<resources><style name="App" parent="@android:style/Theme.NoTitleBar" /></resources>',
);
const app = { id, label: id, debug: kind === "dev", network: true, version: "1.0.0", icon: false };
writeFileSync(
  join(folder, "AndroidManifest.xml"),
  androidManifest({ ...app, orientation: "any" }).replace(
    "<application ",
    '<application android:networkSecurityConfig="@xml/net" ',
  ),
);
run(tool("aapt2"), "compile", "--dir", "res", "-o", "res.zip");
const platform = join(sdk, "platforms/android-36/android.jar");
const link = ["link", "--manifest", "AndroidManifest.xml", "-I", platform, "-A", "was/assets"];
run(tool("aapt2"), ...link, "-0", "hbc", "-o", "new/base.apk", "res.zip");
cpSync(join(folder, "was/lib"), join(folder, "new/lib"), { recursive: true });
const dex = readdirSync(join(folder, "was")).filter((name) => name.endsWith(".dex"));
for (const name of dex) copyFileSync(join(folder, "was", name), join(folder, "new", name));
run("sh", "-c", "cd new && zip -q base.apk *.dex && zip -q -0 -r base.apk lib");
run(tool("zipalign"), "-f", "-P", "16", "4", "new/base.apk", "app.apk");
// A key for this run. Its password protects nothing.
run(
  "sh",
  "-c",
  "keytool -genkeypair -keystore key -alias test -keyalg RSA -keysize 2048 -validity 2 " +
    "-dname CN=test -storepass android -keypass android 2>/dev/null",
);
run(tool("apksigner"), "sign", "--ks", "key", "--ks-pass", "pass:android", "app.apk");
console.log(join(folder, "app.apk"));
