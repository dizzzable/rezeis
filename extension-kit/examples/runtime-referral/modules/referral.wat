(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func $inc (param $v i32) (result i32)
    local.get $v i32.const 1000000 i32.lt_u
    if (result i32) local.get $v i32.const 1 i32.add else i32.const 1000000 end)
  (func (export "compute")
    (param $out i32) (param $move i32) (param $stars i32) (param $style i32)
    (param $changes i32) (param $roll i32) (param $event i32) (param $age i32) (param $days i32)
    (result i32)
    ;; Only host events have move=0, event=5 and a confirmed referral fact
    ;; at slot 63 (offset 16 + 4*63). A user move changes presentation only.
    local.get $move i32.eqz
    local.get $event i32.const 5 i32.eq i32.and
    i32.const 268 i32.load i32.const 1 i32.eq i32.and
    if
      local.get $out i32.eqz if
        i32.const 16 local.get $stars call $inc i32.store
        local.get $stars call $inc return
      end
      local.get $out i32.const 3 i32.eq if i32.const 1 return end
    end
    local.get $out i32.eqz if local.get $stars return end
    local.get $out i32.const 1 i32.eq if
      local.get $move i32.const 1 i32.eq if
        local.get $style i32.const 1 i32.xor return
      end
      local.get $style return
    end
    local.get $out i32.const 2 i32.eq if
      local.get $move i32.const 1 i32.eq if local.get $changes call $inc return end
      local.get $changes return
    end
    i32.const 0))
