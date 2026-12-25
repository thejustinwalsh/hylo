;; The integer loop of wasm.ts.
(module
  (func (export "sum") (param $n i32) (result i32)
    (local $i i32) (local $total i32)
    (loop $again
      (local.set $total
        (i32.add
          (i32.xor (i32.mul (local.get $total) (i32.const 31)) (local.get $i))
          (i32.shr_u (local.get $i) (i32.const 3))))
      (br_if $again
        (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n))))
    (local.get $total)))
