p='packages/host/runtime/hermes/native.cpp'; s=open(p).read()
if 'hyloCount' not in s:
    k='    rt.global().setProperty(\n        rt, "hyloFrame",'
    assert s.count(k)==1
    s=s.replace(k,'''    rt.global().setProperty(rt, "hyloCount", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "hyloCount"), 1,
        [](Runtime &, const Value &, const Value *args, size_t) { uint64_t c[2] = {0, 0}; thread_selfcounts(1, c, 16); return Value((double)c[(int)args[0].getNumber()]); }));
'''+k)
    s='#include <stdint.h>\n#include <stddef.h>\nextern "C" int thread_selfcounts(uint32_t, void *, size_t);\n'+s
    open(p,'w').write(s)
