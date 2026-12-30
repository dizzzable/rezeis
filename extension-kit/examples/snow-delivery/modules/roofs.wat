(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func $cap (param $v i32) (result i32)
    local.get $v i32.const 1000000
    local.get $v i32.const 1000000 i32.lt_u select)
  (func (export "compute")
    (param $out i32) (param $move i32) (param $score i32) (param $rounds i32)
    (param $best i32) (param $roll i32) (param $hits i32) (param $age i32) (param $days i32)
    (result i32)
    local.get $out i32.eqz if local.get $score local.get $hits i32.add call $cap return end
    local.get $out i32.const 1 i32.eq if local.get $rounds i32.const 1 i32.add call $cap return end
    local.get $out i32.const 2 i32.eq if
      local.get $hits local.get $best local.get $hits local.get $best i32.gt_u select return
    end
    local.get $move i32.const 2 i32.eq))
