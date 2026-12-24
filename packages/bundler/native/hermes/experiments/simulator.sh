# Sourced. simulator <app folder> <bundle id> <text to wait for> [screenshot]:
# runs an app in an iPhone simulator of its own, with no window on the desktop,
# prints what the app printed, then removes the simulator. `simctl launch` does
# not always return on a busy Mac, so this waits for the text instead.
simulator() {
  runtime=$(xcrun simctl list runtimes | sed -n 's/^iOS .* - \(com\.apple.*\)$/\1/p' | tail -1)
  type=$(xcrun simctl list devicetypes | sed -n 's/^iPhone 1[67] (\(.*\))$/\1/p' | tail -1)
  device=$(xcrun simctl create hylo-hermes "$type" "$runtime")
  launcher=
  trap 'kill $launcher 2>/dev/null; xcrun simctl shutdown "$device" >/dev/null 2>&1; xcrun simctl delete "$device"' EXIT
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" >/dev/null
  xcrun simctl install "$device" "$1"
  console="$root/.reports/tmp/console.txt"
  : > "$console"
  xcrun simctl launch --console-pty "$device" "$2" > "$console" 2>&1 &
  launcher=$!
  waited=0
  until grep -qE "$3|FAILED" "$console" || [ $waited -ge 600 ]; do sleep 2; waited=$((waited + 2)); done
  [ -z "${4:-}" ] || xcrun simctl io "$device" screenshot "$4" >/dev/null 2>&1
  cat "$console"
  [ $waited -lt 600 ] || { echo "gave up after 600 s"; return 1; }
}
