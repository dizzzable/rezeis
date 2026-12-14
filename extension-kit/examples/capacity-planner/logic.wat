(module
  (func (export "compute")
    (param $output i32) (param $users i32) (param $peak i32) (param i32 i32)
    (param $perNode i32) (param $spare i32) (param i32 i32) (result i32)
    (local $online i32)
    local.get $users local.get $peak i32.mul i32.const 99 i32.add i32.const 100 i32.div_u
    local.set $online
    local.get $output i32.eqz
    if (result i32)
      local.get $online
    else
      local.get $online local.get $perNode i32.add i32.const 1 i32.sub
      local.get $perNode i32.div_u local.get $spare i32.add
    end))
