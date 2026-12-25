# Sourced. app <app folder> <executable>: makes an iOS app folder around it.
app() {
  mkdir -p "$1"
  cp "$2" "$1/HyloHermes"
  cat > "$1/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>HyloHermes</string>
<key>CFBundleIdentifier</key><string>dev.hylo.hermes.experiment</string>
<key>CFBundleName</key><string>HyloHermes</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
<key>LSRequiresIPhoneOS</key><true/>
<key>MinimumOSVersion</key><string>16.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>UILaunchScreen</key><dict/>
<key>UIStatusBarHidden</key><true/>
<key>UIApplicationSupportsIndirectInputEvents</key><true/>
</dict></plist>
PLIST
}
