set -e
cd $(dirname $0); . ./lib.sh
$cxx $cflags -std=c++20 -fno-rtti -c stats.cpp -o c/stats.o; vm vm; hbc frame.js c/frame.hbc
time static frame frame.js & 
SFLAGS="-include $B/stats.h" SOBJ=$B/c/stats.o static frame-stats frame.js
wait
uptime; for i in 1 2; do HYLO_FRAMES=20 bin/frame; HYLO_FRAMES=20 bin/vm c/frame.hbc;  HYLO_JIT=1 HYLO_FRAMES=20 bin/vm c/frame.hbc; done; HS_OUT=c/frame.sites HYLO_FRAMES=5 bin/frame-stats; wc -l c/frame.sites
