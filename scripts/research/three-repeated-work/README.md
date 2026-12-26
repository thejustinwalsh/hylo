# Skip repeated work of three.js in each frame

Working scripts of an experiment, kept as they were. They are not part of any build, they expect folders that only existed on one machine, and nothing here is ready to merge.

- `skip.py` changes a copy of three.js so that a frame skips work whose inputs did not change: materials, spheres, lookups, keys, pipelines, uniforms, the render list, bindings and sorting. `gskip.sh` names the parts and tries each alone.
- `proto.cjs` puts the bodies of small methods in place of their calls, behind a check that the method is still the same.
- `gv.sh`, `gs.sh`, `times.sh`, `cmp.sh` and `runner.cpp` build a game with Static Hermes and measure frames. `scene2.src.js` and `scene3.src.js` are small scenes.
- `hermes-lookup-cache.patch` gives Hermes a cache for reads by name that its inline caches miss. It was dropped: it is not proven sound and not fully tested, so it must not be offered upstream as it is.

With all parts of `skip.py`, frames of statically compiled code were 13.5 % shorter on a Mac, and 3 to 5 % in the phones' simulators. The next step is to measure on a real phone, and then to write the parts that pay as passes of the optimizer.
