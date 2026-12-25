#!/bin/sh
# Makes the source of the Hermes that Hylo uses, for build-engine.sh.
#   source.sh <folder>
# It is Meta's branch static_h, with the WebAssembly branch of Hermes' maintainer merged
# into it. webassembly.patch has what the merge needs. Everything is MIT.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
folder=$1
# static_h, December 24, 2026.
base=859a8cef1d98c60f299fa9c95bcde744568dbde9
# tmikov/hermes, wasm-new, October 23, 2026.
wasm=7aac952c2952e5eac90eb41ad1fae4e1b4dbfb07
[ -d "$folder/.git" ] || git clone -q --filter=blob:none --no-checkout https://github.com/meta/hermes "$folder"
cd "$folder"
git fetch -q --filter=blob:none origin "$base"
git fetch -q --filter=blob:none https://github.com/tmikov/hermes "$wasm"
git checkout -q --detach "$base"
git -c user.name=hylo -c user.email=hylo@localhost.invalid merge -q -X theirs -m "Merge WebAssembly" "$wasm"
git apply --index "$here/webassembly.patch"
git -c user.name=hylo -c user.email=hylo@localhost.invalid commit -q -m "Fit WebAssembly to the newer VM"
