(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func $inc (param $v i32) (result i32)
    local.get $v i32.const 1000000 i32.lt_u
    if (result i32) local.get $v i32.const 1 i32.add else i32.const 1000000 end)
  (func (export "compute")
    (param $out i32) (param $move i32) (param $score i32) (param $attempts i32)
    (param $streak i32) (param $roll i32) (param $event i32) (param $age i32) (param $days i32)
    (result i32)
    ;; Offsets are 16 + 4 * register. Calculate once on output 0. Keep
    ;; the answer only until output 3. Never accept a score or time from JS.
    local.get $out i32.eqz if
      i32.const 24 i32.const 0 i32.store
      local.get $move i32.const 1 i32.eq if
        ;; A fresh server roll chooses one of five lanes. Slot 0 marks the active round.
        i32.const 16 i32.const 1 i32.store
        i32.const 20 local.get $roll i32.const 5 i32.rem_u i32.store
      else
        local.get $move i32.const 2 i32.eq i32.const 16 i32.load i32.const 1 i32.eq i32.and if
          i32.const 16 i32.const 0 i32.store
          i32.const 24 i32.const 1 i32.store
          ;; Register 58 is elapsed server time since the previous move.
          ;; Strictly reject -1, too-early, expired and off-target throws.
          i32.const 248 i32.load i32.const 250 i32.ge_s
          i32.const 248 i32.load i32.const 30000 i32.le_s i32.and
          i32.const 208 i32.load i32.const 200 i32.div_u i32.const 20 i32.load i32.eq i32.and
          if
            i32.const 24 i32.const 2 i32.store
            i32.const 176 i32.const 176 i32.load call $inc i32.store
            local.get $score call $inc return
          end
        end
      end
      local.get $score return
    end
    local.get $out i32.const 1 i32.eq if
      i32.const 24 i32.load if local.get $attempts call $inc return end
      local.get $attempts return
    end
    local.get $out i32.const 2 i32.eq if
      i32.const 24 i32.load i32.eqz if local.get $streak return end
      local.get $streak call $inc i32.const 0 i32.const 24 i32.load i32.const 2 i32.eq select return
    end
    i32.const 24 i32.load i32.const 2 i32.eq))
