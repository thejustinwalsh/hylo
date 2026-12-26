import re
s=open(__import__('sys').argv[1]).read()
def rep(a,b,n=None):
    global s
    c=s.count(a); assert c>0 and (n is None or c==n),(a,c); s=s.replace(a,b)
def after_class(cls,decl):
    global s
    i=s.index(f'\nclass {cls} '); j=s.index('\n}\n',i)+3; s=s[:j]+decl+'\n'+s[j:]
k=[0]
def g(recv,meth,cap,inl,args=''):
    k[0]+=1; return f"( ( __t = {recv}.{meth} ) === {cap} ? {inl} : __t.call( {recv}{', '+args if args else ''} ) )"
rep("const updateType = node.getUpdateType();","let __t; const updateType = "+g('node','getUpdateType','__mGUT','node.updateType')+";")
for x in ["getUpdateBeforeType","getUpdateAfterType"]:
    rep(f"const updateType = node.{x}();","let __t; const updateType = "+g('node',x,'__m'+x,'node.'+x[3].lower()+x[4:])+";")
rep("const reference = node.updateReference( this );","const reference = "+g('node','updateReference','__mUR','node','this')+";",3)
after_class('Node','const __mGUT = Node.prototype.getUpdateType, __mUR = Node.prototype.updateReference, __mgetUpdateBeforeType = Node.prototype.getUpdateBeforeType, __mgetUpdateAfterType = Node.prototype.getUpdateAfterType;')
for c in ['Before','After','']:
    rep(f"const nodeUpdate{c}Map = this._getMaps( this.update{c}Map, reference );",f"""let nodeUpdate{c}Map; if ( ( __t = this._getMaps ) === __mGM ) {{ const __r = this.update{c}Map; let maps = __r.get( reference ); if ( maps === undefined ) {{ maps = {{ renderId: 0, frameId: 0 }}; __r.set( reference, maps ); }} nodeUpdate{c}Map = maps; }} else nodeUpdate{c}Map = __t.call( this, this.update{c}Map, reference );""",2)
after_class('NodeFrame','const __mGM = NodeFrame.prototype._getMaps;')
rep("let map = this._getWeakMap( keys );","""let map, __t; if ( ( __t = this._getWeakMap ) === __mGW ) { const length = keys.length; let weakMap = this.weakMaps[ length ]; if ( weakMap === undefined ) { weakMap = new WeakMap(); this.weakMaps[ length ] = weakMap; } map = weakMap; } else map = __t.call( this, keys );""")
after_class('ChainMap','const __mGW = ChainMap.prototype._getWeakMap;')
rep("const distance = planes[ i ].distanceToPoint( center );","""const __p = planes[ i ]; let __t, __n; const distance = ( __t = __p.distanceToPoint ) === __mDP ? ( __n = __p.normal, ( ( __t = __n.dot ) === __mDOT ? __n.x * center.x + __n.y * center.y + __n.z * center.z : __t.call( __n, center ) ) + __p.constant ) : __t.call( __p, center );""")
after_class('Plane','const __mDP = Plane.prototype.distanceToPoint;'); after_class('Vector3','const __mDOT = Vector3.prototype.dot;')
after_class('Frustum','')
rep("const value = this.getValueFromReference();","let value, __t; if ( ( __t = this.getValueFromReference ) === __mGV ) { const object = this.reference; const { properties } = this; value = object[ properties[ 0 ] ]; for ( let i = 1; i < properties.length; i ++ ) value = value[ properties[ i ] ]; } else value = __t.call( this );")
i=s.index('getValueFromReference( object = this.reference ) {',s.index('getValueFromReference( object = this.reference ) {')+0)
cls=re.findall(r'\nclass (\w+) ',s[:s.index('getValueFromReference( object = this.reference ) {\n\n\t\tconst { properties } = this;')])[-1]; print(cls)
after_class(cls,f'const __mGV = {cls}.prototype.getValueFromReference;')
open(__import__('sys').argv[1],'w').write(s); print(k)
