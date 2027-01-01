import re,sys
s=open(__import__('sys').argv[1]).read()
def w(n,t):
    assert t!=s,n; open(__import__('sys').argv[1],'w').write(t) if n==__import__('os').environ['V'] else None
def im(a,k): return f"((({a}) & 65535) * {k} + ((({a}) >>> 16) * {k&65535} << 16) | 0)"
# imul with a constant, operands are ints
def imul(t):
    out=[];
    a,b=t.split('function cyrb53',1); body,rest=b.split('\n}\n',1)
    body=re.sub(r'Math\.imul\( (.*?), (\d+) \);', lambda m:im(m[1],int(m[2]))+';',body)
    body=body.replace('value.charCodeAt( i )','value.charCodeAt( i )')
    return a+'function cyrb53'+body+'\n}\n'+rest
w('v-imul',imul(s))
# for-of over arrays
def forof(t,only=None):
    n=[0]
    def r(m):
        n[0]+=1; i=n[0]
        return f"{m[1]}const __a{i} = {m[3]};\n{m[1]}for ( let __i{i} = 0; __i{i} < __a{i}.length; __i{i} ++ ) {{ const {m[2]} = __a{i}[ __i{i} ];"
    hot=['bindGroup of bindings','binding of bindGroup.bindings','uniform of this.uniforms','node of nodeBuilder.updateNodes','node of updateNodes','renderItem of renderList','{ childNode } of','attribute of attributes','vertexBuffer of','bindGroup of']
    t2=[]
    for l in t.split('\n'):
        m=re.match(r'^(\t*)for \( const (.*?) of (.*) \) \{$',l)
        if m and any(h in l for h in hot): l=r(m)
        t2.append(l)
    print('for-of',n[0]); return '\n'.join(t2)
w('v-forof',forof(s))
def getters(t):
    c=0
    for f in ['updateNumber','updateVector2','updateVector3','updateVector4','updateColor','updateMatrix3','updateMatrix4']:
        t=t.replace(f"\t{f}( uniform ) {{\n\n\t\tlet updated = false;\n\n\t\tconst a = this.values;",f"\t{f}( uniform ) {{\n\n\t\tlet updated = false;\n\n\t\tconst a = this._values === null ? this.values : this._values;"); 
    t=t.replace("const b = this.buffer;","const b = this._buffer === null ? this.buffer : this._buffer;")
    t=t.replace("const updateRanges = this.updateRanges;","const updateRanges = this._updateRanges;").replace("this.updateRanges.length = 0;","this._updateRanges.length = 0;")
    return t
w('v-getter',getters(s))
w('v-all',forof(getters(imul(s))))
