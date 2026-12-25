"""patch-native.py <native.cpp> <output>: adds the calls that workers.cpp needs. It goes when
native.cpp makes them itself."""
import sys

code = open(sys.argv[1]).read()
for old, new in [
    ('extern "C" int hylo_start(',
     'namespace {\nvoid installWorkers(Runtime &rt);\n}\nextern "C" void hylo_end_workers();\n\nextern "C" int hylo_start('),
    ("    install(rt);\n", "    install(rt);\n    installWorkers(rt);\n"),
    ("  // They hold values of the runtime, which ends now.\n",
     "  hylo_end_workers();\n  // They hold values of the runtime, which ends now.\n"),
]:
    if code.count(old) != 1:
        sys.exit("native.cpp has changed: " + old.strip())
    code = code.replace(old, new)
open(sys.argv[2], "w").write(code)
