#!/bin/sh
# B: the program of A in an iOS Simulator app.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../simulator.sh"
out="$root/.reports/experiments/ffi-ios-sim"
"$hermes_folder/experiments/ffi/build.sh" ios-sim "$out"
app="$out/HyloHermes.app"
mkdir -p "$app"
cp "$out/ffi" "$app/HyloHermes"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>HyloHermes</string>
<key>CFBundleIdentifier</key><string>dev.hylo.hermes.experiment</string>
<key>CFBundleName</key><string>HyloHermes</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>UILaunchScreen</key><dict/>
</dict></plist>
PLIST
# An ad-hoc signature, which needs no certificate.
codesign -f -s - "$app" 2>/dev/null
simulator "$app" dev.hylo.hermes.experiment
