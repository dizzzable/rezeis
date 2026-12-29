(module
  (func $total (param $days i32) (param $extra i32) (result i32)
    local.get $days local.get $extra i32.add)
  (func (export "compute")
    (param i32) (param $days i32) (param i32 i32 i32) (param $bonus i32) (param i32 i32 i32) (result i32)
    local.get $days local.get $bonus call $total))
