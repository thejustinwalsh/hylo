set -e
cd $(dirname $0); . ./lib.sh
for x in "$@"; do static $x $x.js; done
