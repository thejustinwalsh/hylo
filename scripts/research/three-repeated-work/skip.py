# skip.py <out dir> [flags|dynamic]: a copy of the published build in which work for unchanged things can be skipped, by flag
import re,sys,os,shutil
T='../match-3d/node_modules/three/build/'; O=sys.argv[1]; F=sys.argv[2] if len(sys.argv)>2 else 'dynamic'; os.makedirs(O,exist_ok=True)
names=['mat','sph','look','key','pipe','uni','render','bind','sort']
hdr=''.join(f'const P_{n} = '+(f'( globalThis.mode ?? "" ).split( "," ).includes( "p.{n}" )' if F=='dynamic' else str('p.'+n in F.split(',')).lower())+';\n' for n in names)
if F=='count': hdr+='const _n = ( k, c = 1 ) => { const n = globalThis._N ??= {}; n[ k ] = ( n[ k ] ?? 0 ) + c; };\n'
def load(f):
    global s; s=open(T+f).read()
def ed(a,b,n=1,first=False):
    global s
    p=r'\s*'.join(re.escape(t) for t in a.split()); ms=list(re.finditer(p,s)); assert ms and (first or len(ms)==n),(a,len(ms))
    for m in reversed(ms[:1] if first else ms): s=s[:m.start()]+b+s[m.end():]
def save(f):
    global s
    i=s.index('*/')+3
    open(O+'/'+f,'w').write(s[:i]+hdr+s[i:])
load('three.core.js')
ed('updateMatrix() { this.matrix.compose( this.position, this.quaternion, this.scale );','''updateMatrix() {
		if ( P_mat && this.pivot === null ) {
			const p = this.position, q = this.quaternion, s = this.scale, l = this._last;
			if ( l === undefined ) this._last = [ p.x, p.y, p.z, q._x, q._y, q._z, q._w, s.x, s.y, s.z ];
			else if ( l[ 0 ] === p.x && l[ 1 ] === p.y && l[ 2 ] === p.z && l[ 3 ] === q._x && l[ 4 ] === q._y && l[ 5 ] === q._z && l[ 6 ] === q._w && l[ 7 ] === s.x && l[ 8 ] === s.y && l[ 9 ] === s.z ) return;
			else { l[ 0 ] = p.x; l[ 1 ] = p.y; l[ 2 ] = p.z; l[ 3 ] = q._x; l[ 4 ] = q._y; l[ 5 ] = q._z; l[ 6 ] = q._w; l[ 7 ] = s.x; l[ 8 ] = s.y; l[ 9 ] = s.z; }
		}
		this.matrix.compose( this.position, this.quaternion, this.scale );''')
ed('if ( this.matrixWorldAutoUpdate === true ) { if ( this.parent === null ) {','''if ( this.matrixWorldAutoUpdate === true ) {
				if ( P_sph ) this._wv = ( this._wv === undefined ? 0 : this._wv ) + 1;
				if ( this.parent === null ) {''',2)
ed('if ( geometry.boundingSphere === null ) geometry.computeBoundingSphere(); _sphere$3.copy(','''if ( geometry.boundingSphere === null ) geometry.computeBoundingSphere();
			if ( P_sph ) { let c = object._ws; if ( c === undefined ) c = object._ws = { v: - 1, g: null, s: new Sphere() };
				if ( c.v !== object._wv || c.g !== geometry.boundingSphere ) { c.v = object._wv; c.g = geometry.boundingSphere; c.s.copy( c.g ).applyMatrix4( object.matrixWorld ); }
				return this.intersectsSphere( c.s ); }
			_sphere$3.copy(''')
if F=='count':
    ed('this.matrix.compose( this.position, this.quaternion, this.scale );','_n( "matrix composed" ); const _b = this.matrix.elements.slice(); this.matrix.compose( this.position, this.quaternion, this.scale ); if ( _b.every( ( v, i ) => v === this.matrix.elements[ i ] ) ) _n( "matrix composed, same" );')
    ed('this.matrixWorld.multiplyMatrices( this.parent.matrixWorld, this.matrix );','{ _n( "world matrix" ); const _b = this.matrixWorld.elements.slice(); this.matrixWorld.multiplyMatrices( this.parent.matrixWorld, this.matrix ); if ( _b.every( ( v, i ) => v === this.matrixWorld.elements[ i ] ) ) _n( "world matrix, same" ); }',2)
    ed('intersectsObject( object ) { if','intersectsObject( object ) { _n( "culled" ); { const e = object.matrixWorld.elements, p = object._pm; if ( p !== undefined && p.every( ( v, i ) => v === e[ i ] ) ) _n( "culled, object same" ); object._pm = e.slice(); } if',first=True)
save('three.core.js')
load('three.webgpu.js')
ed('_vector4 .copy( geometry.boundingSphere.center )','if ( P_sph && object._ws !== undefined ) { const c = object._ws.s.center; _vector4.set( c.x, c.y, c.z, 1 ).applyMatrix4( _projScreenMatrix ); } else _vector4 .copy( geometry.boundingSphere.center )')
ed('_chainKeys$3[ 0 ] = object; _chainKeys$3[ 1 ] = material;','''let ro = undefined;
		if ( P_look && object._ros !== undefined ) for ( let i = 0; i < object._ros.length; i ++ ) { const r = object._ros[ i ]; if ( r.material === material && r.context === renderContext && r.lightsNode === lightsNode && r._pass === passId && r._dead !== true ) { ro = r; break; } }
		_chainKeys$3[ 0 ] = object; _chainKeys$3[ 1 ] = material;''')
ed('let renderObject = chainMap.get( _chainKeys$3 );','let renderObject = ro !== undefined ? ro : chainMap.get( _chainKeys$3 );')
ed('chainMap.set( _chainKeys$3, renderObject );','chainMap.set( _chainKeys$3, renderObject ); if ( P_look ) { renderObject._pass = passId; ( object._ros ??= [] ).push( renderObject ); }')
ed('chainMap.delete( renderObject.getChainArray() );','chainMap.delete( renderObject.getChainArray() ); renderObject._dead = true;')
ed('get needsUpdate() { return /*this.object.static !== true &&*/ (','''get needsUpdate() {
		if ( P_key && this.camera.isArrayCamera !== true ) {
			const n = this._nodes, call = this.renderer.info.calls, sh = this.material.isShadowPassMaterial === true, rs = this.object.receiveShadow, x = this.renderer.contextNode;
			if ( n._kc !== call || n._ks !== this.scene || n._kl !== this.lightsNode || n._km !== sh || n._kr !== rs || n._kx !== x || n._kv !== x.version ) { n._kc = call; n._ks = this.scene; n._kl = this.lightsNode; n._km = sh; n._kr = rs; n._kx = x; n._kv = x.version; n._k = this.getDynamicCacheKey(); }
			return this.initialNodesCacheKey !== n._k || this.clippingNeedsUpdate;
		}
		return /*this.object.static !== true &&*/ (''')
ed('return data.pipeline === undefined || this.backend.needsRenderUpdate( renderObject );','''if ( P_pipe && data.pipeline !== undefined ) {
			const m = renderObject.material, call = renderObject.renderer.info.calls;
			if ( m._pcall === call && renderObject._pv === m._pv && renderObject._pclip === renderObject.clippingContextCacheKey ) return false;
			const u = this.backend.needsRenderUpdate( renderObject ); if ( u ) m._pv = ( m._pv ?? 0 ) + 1; m._pcall = call; renderObject._pv = m._pv; renderObject._pclip = renderObject.clippingContextCacheKey; return u;
		}
		return data.pipeline === undefined || this.backend.needsRenderUpdate( renderObject );''')
# Has the material changed since this render object last wrote its uniforms? The check of the material that three.js makes for a still object is made for a moved one too, once per render and material.
ed('if ( renderObjectData.worldMatrix.equals( object.matrixWorld ) !== true ) { renderObjectData.worldMatrix.copy( object.matrixWorld ); return false; }','''if ( renderObjectData.worldMatrix.equals( object.matrixWorld ) !== true ) {
			renderObjectData.worldMatrix.copy( object.matrixWorld );
			if ( P_uni ) {
				const d = this.getMaterialData( material );
				if ( d._renderId !== renderId ) { d._renderId = renderId; let same = d.transmission === undefined || d.transmission === 0;
					for ( const property in d ) { const value = d[ property ], now = material[ property ];
						if ( property === '_renderId' || property === '_equal' ) continue;
						if ( value.equals !== undefined ) { if ( value.equals( now ) === false ) { value.copy( now ); same = false; } }
						else if ( now.isTexture === true ) { if ( value.id !== now.id || value.version !== now.version ) { value.id = now.id; value.version = now.version; same = false; } }
						else if ( value !== now ) { d[ property ] = now; same = false; } }
					d._equal = same; if ( same === false ) material._mv = ( material._mv ?? 0 ) + 1; }
				const v = material._mv ?? 0; renderObject._skip = renderObject._mv === v; renderObject._mv = v;
			}
			return false;
		}''')
i=s.index( 'equals( renderObject, lightsData, renderId ) {' ); j=s.index( 'geometryData', i ); s=s[:i]+s[i:j].replace( 'materialData._equal = false;', 'materialData._equal = false; if ( P_uni ) material._mv = ( material._mv ?? 0 ) + 1;' )+s[j:]
ed('needsRefresh( renderObject, nodeFrame ) {','needsRefresh( renderObject, nodeFrame ) { if ( P_uni ) renderObject._skip = false;')
ed('updateForRender( renderObject ) { const nodeFrame = this.getNodeFrameForRender( renderObject ); const nodeBuilder = renderObject.getNodeBuilderState(); for ( const node of nodeBuilder.updateNodes ) {','''updateForRender( renderObject ) {
		const nodeFrame = this.getNodeFrameForRender( renderObject );
		const nodeBuilder = renderObject.getNodeBuilderState();
		if ( P_uni || P_render ) {
			let g = nodeBuilder._groups;
			if ( g === undefined ) { g = nodeBuilder._groups = { material: [], object: [], render: [], id: - 1, nodes: new Set() };
				for ( const n of nodeBuilder.updateNodes ) if ( n.getUpdateType() !== 'object' ) g.render.push( n ); else if ( n.constructor.type === 'MaterialReferenceNode' && n.material == null && n.node && n.uniformType !== 'texture' ) { g.material.push( n ); g.nodes.add( n.node ); } else g.object.push( n ); }
			if ( ! P_render || g.id !== nodeFrame.renderId ) { g.id = nodeFrame.renderId; for ( let i = 0; i < g.render.length; i ++ ) nodeFrame.updateNode( g.render[ i ] ); }
			_skipNodes = P_uni && renderObject._skip === true ? g.nodes : null;
			if ( _skipNodes === null ) for ( let i = 0; i < g.material.length; i ++ ) nodeFrame.updateNode( g.material[ i ] );
			for ( let i = 0; i < g.object.length; i ++ ) nodeFrame.updateNode( g.object[ i ] );
			return;
		}
		for ( const node of nodeBuilder.updateNodes ) {''')
s=s.replace('class UniformsGroup extends','let _skipNodes = null;\nclass UniformsGroup extends',1)
ed('update() { let updated = false; for ( const uniform of this.uniforms ) {','''update() {
		let updated = false;
		if ( P_uni && _skipNodes !== null ) {
			let rest = this._rest; if ( this._restOf !== _skipNodes ) { this._restOf = _skipNodes; rest = this._rest = this.uniforms.filter( ( u ) => ! _skipNodes.has( u.nodeUniform?.node ) ); }
			for ( let i = 0; i < rest.length; i ++ ) if ( this.updateByType( rest[ i ] ) === true ) updated = true;
			return updated;
		}
		for ( const uniform of this.uniforms ) {''')
ed('_updateBindings( bindings ) { for ( const bindGroup of bindings ) {','''_updateBindings( bindings ) {
		for ( const bindGroup of bindings ) {
			if ( P_bind ) { let shared = bindGroup._shared; if ( shared === undefined ) shared = bindGroup._shared = bindGroup.bindings.length > 0 && bindGroup.bindings.every( ( b ) => b.groupNode?.shared === true ); if ( shared ) { const call = this.nodes.nodeFrame.renderId; if ( bindGroup._done === call ) continue; bindGroup._done = call; } }''')
ed('if ( this.opaque.length > 1 ) this.opaque.sort( customOpaqueSort || painterSortStable );','''if ( P_sort && this.opaque.length > 1 && ! customOpaqueSort ) {
			const a = this.opaque, n = a.length; let k = this._order; let same = k !== undefined && k.n === n;
			if ( same ) for ( let i = 0; i < n; i ++ ) { const r = a[ i ], j = i * 4; if ( k.v[ j ] !== r.id || k.v[ j + 1 ] !== r.z || k.v[ j + 2 ] !== r.renderOrder || k.v[ j + 3 ] !== r.groupOrder ) { same = false; break; } }
			if ( same ) { const c = a.slice(); for ( let i = 0; i < n; i ++ ) a[ i ] = c[ k.o[ i ] ]; }
			else { const v = new Array( n * 4 ), at = new Map(); for ( let i = 0; i < n; i ++ ) { const r = a[ i ], j = i * 4; v[ j ] = r.id; v[ j + 1 ] = r.z; v[ j + 2 ] = r.renderOrder; v[ j + 3 ] = r.groupOrder; at.set( r, i ); }
				a.sort( painterSortStable ); this._order = { n, v, o: a.map( ( r ) => at.get( r ) ) }; }
		} else if ( this.opaque.length > 1 ) this.opaque.sort( customOpaqueSort || painterSortStable );''')
if F=='count':
    ed('get needsUpdate() {','get needsUpdate() { _n( "cache key" ); { const k = this.getDynamicCacheKey(); if ( k === this._pk ) _n( "cache key, same" ); this._pk = k; }',first=True)
    ed('_needsRenderUpdate( renderObject ) { const data = this.get( renderObject );','_needsRenderUpdate( renderObject ) { const data = this.get( renderObject ); _n( "pipeline check" ); if ( data.pipeline !== undefined && ! this.backend.needsRenderUpdate( renderObject ) ) _n( "pipeline check, same" );')
    ed('let ro = undefined;','_n( "render object lookup" ); if ( object._ros2 === undefined ) object._ros2 = new Set(); const _k = material.id + " " + renderContext.id + " " + lightsNode?.id + " " + passId; if ( object._ros2.has( _k ) ) _n( "render object lookup, same" ); object._ros2.add( _k ); let ro = undefined;')
    ed('needsRefresh( renderObject ) { const nodeFrame = this.getNodeFrameForRender( renderObject ); const monitor = renderObject.getMonitor(); return monitor.needsRefresh( renderObject, nodeFrame );','needsRefresh( renderObject ) { const nodeFrame = this.getNodeFrameForRender( renderObject ); const monitor = renderObject.getMonitor(); _n( "refresh check" ); const _r = monitor.needsRefresh( renderObject, nodeFrame ); if ( ! _r ) _n( "refresh check, same" ); else _n( monitor.hasNode ? "refreshed, material has nodes" : "refreshed, other" ); return _r;')
    ed('updateNode( node ) { const updateType = node.getUpdateType();','updateNode( node ) { const updateType = node.getUpdateType(); _n( "node " + ( node.constructor.type === "MaterialReferenceNode" ? "material" : updateType ) );')
    ed('updateByType( uniform ) {','updateByType( uniform ) { const _r = this._ubt( uniform ); _n( "uniform" ); if ( ! _r ) _n( "uniform, same" ); return _r; } _ubt( uniform ) {')
    s=s.replace('class RenderList {','class RenderList { ',1)
    ed('if ( P_sort && this.opaque.length > 1','{ const k = this.opaque.map( ( r ) => r.id + " " + r.z ).join(); _n( "sort" ); _n( "sorted items", this.opaque.length ); if ( k === this._k ) { _n( "sort, same" ); _n( "sorted items, same", this.opaque.length ); } this._k = k; } if ( P_sort && this.opaque.length > 1')
save('three.webgpu.js'); shutil.copy(T+'three.tsl.js',O)
