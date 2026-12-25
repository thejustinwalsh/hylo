#!/bin/sh
# intl.sh macos: what intl.ts prints in Hermes, compared with Chrome in the same language.
# intl.sh <file>: compares a phone's log instead. HYLO_LANGUAGE is the user's, en-US without it.
# A script does not choose the language of a phone.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
language=${HYLO_LANGUAGE:-en-US}
"${HYLO_BUN:-$out/bun}" build "$here/intl.ts" --outfile "$out/intl.mjs" >/dev/null
node "$here/intl-browser.mjs" "$out/intl.mjs" "$language" >"$out/intl.chrome.txt"
if [ "$1" = macos ]; then
  # Foundation reads the language from the arguments of a program.
  "$here/build.sh" macos
  "$out/macos/run" "$out/intl.mjs" -AppleLanguages "($language)" -AppleLocale "$language" >"$out/intl.hermes.txt"
else
  grep -oE '(INTL|TIME) .*' "$1" >"$out/intl.hermes.txt"
fi
# The systems differ in the kind of space that they put between a time and its AM.
narrow=$(printf '\342\200\257') fixed=$(printf '\302\240')
for name in chrome hermes; do
  grep '^INTL' "$out/intl.$name.txt" | sed "s/$narrow/ /g; s/$fixed/ /g" >"$out/intl.$name.lines"
done
diff "$out/intl.chrome.lines" "$out/intl.hermes.lines" || true
same=$(grep -cxFf "$out/intl.chrome.lines" "$out/intl.hermes.lines" || true)
echo "$same of $(grep -c . "$out/intl.chrome.lines") lines are the same as in Chrome"
grep '^TIME' "$out/intl.hermes.txt"
