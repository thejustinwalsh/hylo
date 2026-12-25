#!/bin/bash
# phone.sh ios-sim|android <folder of stage.ts> <name>: the app of phone-page.ts, with the built page
# and the workers of that folder, in .reports/hermes-workers/<name>. Then ios.sh and apk.sh
# of runtime/hermes/test pack it with the page's files: HYLO_FILES_FROM or the second argument.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
stage=$(cd "$2" && pwd)
script=$(ls "$stage"/page/assets/index-*.js)
files="$here/ticks.ts"
for worker in "$stage"/worker-[0-9]*.ts; do files="$files $worker"; done
export HYLO_FOR=phone HYLO_WASM="$(find "$stage/page" -name "*.wasm")"
export HYLO_BUNDLE="/worker-table.ts=$stage/worker-table.ts built-page=$script /audio/provider.ts=$root/packages/host/runtime/hermes/test/no-audio.ts"
exec "$here/build.sh" "$1" "$3" "$here/phone-page.ts" $files
