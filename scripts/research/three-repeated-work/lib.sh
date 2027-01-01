# HE=<engine folder>; sets compile flags
. ../hylo-three-passes/.reports/bench/env.sh
HE=${HE:-$R/hermes-intl}
h=$HE
include="-I$h/macos -I$h/source/include -I$h/source/public -I$h/source/API -I$h/source/API/jsi -I$h/source/external/llvh/include -I$h/source/external/llvh/gen/include -I$h/configured/external/llvh/include -DHERMESVM_ALLOW_CONCURRENT_GC -DHERMESVM_ALLOW_INLINE_ASM -DHERMESVM_INDIRECT_THREADING -DHERMES_CHECK_NATIVE_STACK -DHERMES_USE_BOOST_CONTEXT=1 -DHERMES_ENABLE_UNICODE_REGEXP_PROPERTY_ESCAPES -DSTATIC_HERMES $(cat $h/defines)"
cflags="-O2 -DNDEBUG -w -ffunction-sections -fdata-sections $include"
cc="clang -mmacosx-version-min=15.0"; cxx="clang++ -mmacosx-version-min=15.0"
link="-Wl,-dead_strip -framework Foundation -framework Network -L/usr/lib/swift"
# emitc src unit out
emitc() { $h/host/shermes -w -O -Xes6-block-scoping ${SHF:-} -emit-c -exported-unit=$2 $1 -o $3; }
hbc() { $h/host/hermesc -w -O -Xes6-block-scoping ${SHF:-} -emit-binary -out $2 $1; }
# static name src : builds $B/bin/name
static() { emitc $2 app $B/c/$1.c && $cc $cflags -fno-strict-aliasing ${SFLAGS:-} -c $B/c/$1.c -o $B/c/$1.o && $cxx $cflags -std=c++17 "-DUNITS=U(app)" ${SFLAGS:+-DHS} -c $B/runner.cpp -o $B/c/$1-r.o && $cxx $B/c/$1-r.o $B/c/$1.o ${SOBJ:-} $h/macos/libhermes.a $link -o $B/bin/$1; }
vm() { $cxx $cflags -std=c++17 -c $B/runner.cpp -o $B/c/$1-r.o && $cxx $B/c/$1-r.o $h/macos/libhermes.a $link -o $B/bin/$1; }
