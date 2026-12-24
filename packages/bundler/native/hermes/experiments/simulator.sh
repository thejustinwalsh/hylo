# Sourced. simulator <app folder> <bundle id> <text to wait for> [screenshot]:
# runs an app in an iPhone simulator of its own, with no window on the desktop,
# prints what the app printed, then removes the simulator. HYLO_SIMULATOR names
# one that exists and is shut down, to use instead. The app writes to a
# file: with --console-pty the output of a short program was sometimes lost.
simulator() {
  if [ -n "${HYLO_SIMULATOR:-}" ]; then
    device=$HYLO_SIMULATOR
    trap 'xcrun simctl uninstall "$device" dev.hylo.hermes.experiment; xcrun simctl shutdown "$device"' EXIT
  else
    runtime=$(xcrun simctl list runtimes | sed -n 's/^iOS .* - \(com\.apple.*\)$/\1/p' | tail -1)
    type=$(xcrun simctl list devicetypes | sed -n 's/^iPhone 1[67] (\(.*\))$/\1/p' | tail -1)
    device=$(xcrun simctl create hylo-hermes "$type" "$runtime")
    trap 'xcrun simctl shutdown "$device" >/dev/null 2>&1; xcrun simctl delete "$device"' EXIT
  fi
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" >/dev/null
  xcrun simctl install "$device" "$1"
  console="$root/.reports/tmp/console.txt"
  : > "$console"
  xcrun simctl launch "--stdout=$console" "--stderr=$console" "$device" "$2" >/dev/null
  waited=0
  until grep -qE "$3|FAILED" "$console" || [ $waited -ge 300 ]; do sleep 2; waited=$((waited + 2)); done
  [ -z "${4:-}" ] || xcrun simctl io "$device" screenshot "$4" >/dev/null 2>&1
  cat "$console"
  [ $waited -lt 300 ] || { echo "gave up after 300 s"; return 1; }
  ! grep -q FAILED "$console"
}
