# Sourced. simulator <app folder> <bundle id>: runs an app without a window in
# an iPhone simulator of its own, prints its output, then removes the simulator.
simulator() {
  runtime=$(xcrun simctl list runtimes | sed -n 's/^iOS .* - \(com\.apple.*\)$/\1/p' | tail -1)
  type=$(xcrun simctl list devicetypes | sed -n 's/^iPhone 1[67] (\(.*\))$/\1/p' | tail -1)
  device=$(xcrun simctl create hylo-hermes "$type" "$runtime")
  trap 'xcrun simctl shutdown "$device" >/dev/null 2>&1; xcrun simctl delete "$device"' EXIT
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" >/dev/null
  xcrun simctl install "$device" "$1"
  xcrun simctl launch --console-pty "$device" "$2"
}
