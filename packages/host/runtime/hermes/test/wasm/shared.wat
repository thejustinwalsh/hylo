;; Its memory and its table are JavaScript's.
(module
  (import "env" "memory" (memory 1 4))
  (import "env" "table" (table 2 funcref))
  (func $ten (result i32) (i32.const 10))
  (func (export "read") (param i32) (result i32) (i32.load8_u (local.get 0)))
  (func (export "write") (param i32 i32) (i32.store8 (local.get 0) (local.get 1)))
  (func (export "grow") (result i32) (memory.grow (i32.const 1)))
  (func (export "call") (param i32) (result i32) (call_indirect (result i32) (local.get 0)))
  (elem (i32.const 0) $ten)
  (export "memory" (memory 0)))
