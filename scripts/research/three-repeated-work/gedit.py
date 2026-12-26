import re,sys,os
f=sys.argv[1]; s=open(f).read(); V=os.environ['V'].split('+')
def sub(p,r,n=None):
    global s
    s,c=re.subn(p,r,s); assert c and (n is None or c==n),(p,c)
def im(a,k): return f"(({a} & 65535) * {k} + (({a} >>> 16) * {k&65535} << 16) | 0)"
if 'imul' in V:
    i=s.index('Math.imul(h12 ^ val'); a,b=s[:i-400],s[i-400:i+1200]; c=s[i+1200:]
    b=re.sub(r'(\w+ \^?=) Math\.imul\((.*), (\d+)\);',lambda m:f"__t = {m[2]}; {m[1]} {im('__t',int(m[3]))};",b)
    b=re.sub(r'(let h12 = )',r'let __t; \1',b); s=a+b+c; print(b)
def after(cls,d):
    global s
    m=re.search(rf'\n(?:class {cls}|(?:let|var|const) {cls} = class(?: \w+)?)\b[^\n]*\n',s); j=s.index('\n}',m.start())
    j=s.index('\n',j+1)+1; s=s[:j]+d+'\n'+s[j:]
if 'inline' in V:
    n0=re.search(r'\nclass (\w+) extends EventDispatcher \{(?:(?!\nclass ).)*?\n  getUpdateType\(\)',s,re.S)[1]
    def decl(names): return ''.join(f'const {k} = {c}.prototype.{m};' for k,c,m in names)
    sub(r'const updateType = node\.getUpdateType\(\);','let __t; const updateType = (__t = node.getUpdateType) === __mGUT ? node.updateType : __t.call(node);')
    sub(r'const reference2 = node\.updateReference\(this\);','let __t2; const reference2 = (__t2 = node.updateReference) === __mUR ? node : __t2.call(node, this);',3)
    sub(r'const (nodeUpdate\w*Map) = this\._getMaps\(this\.(update\w*Map), reference2\);',r'let \1, __t3; if ((__t3 = this._getMaps) === __mGM) { const __r = this.\2; let maps = __r.get(reference2); if (maps === void 0) { maps = { renderId: 0, frameId: 0 }; __r.set(reference2, maps); } \1 = maps; } else \1 = __t3.call(this, this.\2, reference2);',6)
    sub(r'let map = this\._getWeakMap\(keys\);','let map, __t; if ((__t = this._getWeakMap) === __mGW) { const length = keys.length; let weakMap = this.weakMaps[length]; if (weakMap === void 0) { weakMap = new WeakMap(); this.weakMaps[length] = weakMap; } map = weakMap; } else map = __t.call(this, keys);',3)
    after(n0,decl([('__mGUT',n0,'getUpdateType'),('__mUR',n0,'updateReference')]))
    after('NodeFrame',decl([('__mGM','NodeFrame','_getMaps')])); after('ChainMap',decl([('__mGW','ChainMap','_getWeakMap')]))
if 'getter' in V:
    sub(r'const a = this\.values;','const a = this._values === null ? this.values : this._values;',7)
    sub(r'const b = this\.buffer;','const b = this._buffer === null ? this.buffer : this._buffer;')
    sub(r'const updateRanges = this\.updateRanges;','const updateRanges = this._updateRanges;')
open(f,'w').write(s)
