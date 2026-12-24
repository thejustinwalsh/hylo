# Sourced. emulator <name of an existing emulator> [files]: starts it read-only
# and without a window, and pushes the files to $folder. $adb talks to it.
# It stops when the script ends. HYLO_GPU is its -gpu option; without it, a
# processor draws, because there is no window. With "host", Vulkan goes through
# MoltenVK: the default, KosmicKrisp, draws wrong pixels between triangles (seams.ts).
emulator() {
  sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  port=5582
  adb="$sdk/platform-tools/adb -s emulator-$port"
  if [ "${HYLO_GPU:-}" = host ]; then
    export ANDROID_EMU_VK_SELECT_ICD="${ANDROID_EMU_VK_SELECT_ICD:-moltenvk}"
  fi
  "$sdk/emulator/emulator" -avd "$1" -port $port -read-only -no-window -no-audio -no-snapshot ${HYLO_GPU:+-gpu "$HYLO_GPU"} \
    -no-boot-anim -cores 2 -memory 2048 > "$TMPDIR/emulator.log" 2>&1 &
  emulator=$!
  trap '$adb emu kill >/dev/null 2>&1; kill $emulator 2>/dev/null' EXIT
  waited=0
  until [ "$($adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
    sleep 5
    waited=$((waited + 5))
    kill -0 $emulator || { tail -5 "$TMPDIR/emulator.log"; exit 1; }
    [ $waited -lt 900 ] || { echo "the emulator did not start in 900 s"; exit 1; }
  done
  shift
  folder=/data/local/tmp/hylo
  $adb shell mkdir -p $folder
  for file in "$@"; do $adb push "$file" $folder/ >/dev/null 2>&1; done
  $adb shell chmod -R 755 $folder
  echo "Android $($adb shell getprop ro.build.version.release), $($adb shell getprop ro.product.cpu.abi)"
}
