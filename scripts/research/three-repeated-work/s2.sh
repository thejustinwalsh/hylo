set -e
cd $(dirname $0); . ./lib.sh
$cxx $cflags -std=c++20 -fno-rtti -c stats.cpp -o c/stats.o
[ -n "$NOBUILD" ] || SFLAGS="-include $B/stats.h" SOBJ=$B/c/stats.o static $1-stats $1.js
HS_OUT=c/$1.sites HYLO_FRAMES=5 bin/$1-stats
