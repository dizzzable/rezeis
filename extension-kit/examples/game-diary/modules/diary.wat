(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func $inc (param $v i32) (result i32)
    local.get $v i32.const 1000000 i32.lt_u
    if (result i32) local.get $v i32.const 1 i32.add else i32.const 1000000 end)
  (func (export "compute")
    (param $out i32) (param $move i32) (param $days i32) (param $checks i32)
    (param $visits i32) (param $roll i32) (param $event i32) (param $age i32) (param $left i32)
    (result i32) (local $day i32)
    local.get $out i32.eqz if
      ;; Count at most once per UTC day, even for multiple accepted moves.
      i32.const 240 i32.load i32.const 1 i32.add local.set $day
      local.get $move i32.const 1 i32.eq
      i32.const 16 i32.load local.get $day i32.lt_u i32.and if
        i32.const 16 local.get $day i32.store
        local.get $days call $inc return
      end
      local.get $days return
    end
    local.get $out i32.const 1 i32.eq if
      local.get $move if local.get $checks call $inc return end
      local.get $checks return
    end
    local.get $out i32.const 2 i32.eq if
      local.get $event i32.const 6 i32.eq if local.get $visits call $inc return end
      local.get $visits return
    end
    i32.const 0))
