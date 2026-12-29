(module
  (func (export "compute")
    (param i32) (param $weeks i32) (param i32 i32 i32 i32 i32 i32 i32) (result i32)
    local.get $weeks i32.const 7 i32.mul))
