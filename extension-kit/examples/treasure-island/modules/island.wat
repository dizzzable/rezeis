(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func $cap (param $value i32) (result i32)
    local.get $value i32.const 1000000
    local.get $value i32.const 1000000 i32.lt_u select)
  (func (export "compute")
    (param $output i32) (param $move i32)
    (param $score i32) (param $keys i32) (param $opened i32)
    (param $roll i32) (param $event i32) (param $age i32) (param $daysLeft i32)
    (result i32)
    (local $prize i32)
    ;; The first private slot counts bay searches. Write once per turn.
    local.get $output i32.eqz local.get $move i32.const 1 i32.eq i32.and
    if
      i32.const 16
      i32.const 16 i32.load i32.const 1 i32.add call $cap
      i32.store
    end
    ;; Each output is computed independently from the same authoritative state.
    local.get $move i32.const 1 i32.eq
    if
      local.get $score i32.const 1 i32.add call $cap local.set $score
      local.get $keys i32.const 1 i32.add call $cap local.set $keys
      local.get $roll i32.const 500 i32.lt_u local.set $prize
    end
    local.get $move i32.const 2 i32.eq
    local.get $keys i32.const 0 i32.gt_u i32.and
    if
      local.get $score i32.const 5 i32.add call $cap local.set $score
      local.get $keys i32.const 1 i32.sub local.set $keys
      local.get $opened i32.const 1 i32.add call $cap local.set $opened
      i32.const 2 local.set $prize
    end
    local.get $output i32.eqz if local.get $score return end
    local.get $output i32.const 1 i32.eq if local.get $keys return end
    local.get $output i32.const 2 i32.eq if local.get $opened return end
    local.get $prize))
