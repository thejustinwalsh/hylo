cd $(dirname $0)
python3 modes.py static cycles 7 scene3p all all, all,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind few few, few,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none none, none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind,p.sort none,bundle none,batched
python3 modes.py hbc cycles 5 scene3p all all, all,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none none, none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind,p.sort none,bundle none,batched
python3 modes.py jit cycles 5 scene3p all all, all,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none none, none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind
python3 modes.py static cycles 9 scene2p x y p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind; python3 modes.py hbc cycles 7 scene2p x y p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind
HYLO_FRAMES=150 python3 modes.py node cpu 7 scene3p all all, all,p.uni all,p.pipe all,p.key all,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind 
HYLO_FRAMES=150 python3 modes.py node cpu 7 scene3p none none, none,p.mat none,p.pipe none,p.key none,p.sort none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind none,p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind,p.sort none,bundle none,batched
HYLO_FRAMES=400 python3 modes.py node cpu 7 scene2p x y p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind
