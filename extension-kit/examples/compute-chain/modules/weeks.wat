(module
  (memory (export "memory") 1 4)
  (data (i32.const 0) "\07")
  (func (export "compute")
    (param i32) (param $weeks i32) (param i32 i32 i32 i32 i32 i32 i32) (result i32)
    local.get $weeks i32.const 0 i32.load8_u i32.mul))
