(module
  (memory (export "memory") 1 1)
  (global (export "game_state") i32 (i32.const 16))
  (func (export "compute")
    (param $out i32) (param $move i32) (param $score i32) (param $rounds i32) (param $best i32)
    (param $roll i32) (param $event i32) (param $age i32) (param $days i32)
    (result i32) (local $earned i32)
    ;; Only round settlement uses the host-verified score at slot 57.
    local.get $event i32.eqz if
      i32.const 244 i32.load local.set $earned
      local.get $score local.get $earned i32.add local.set $score
      local.get $rounds i32.const 1 i32.add local.set $rounds
      local.get $earned local.get $best i32.gt_u if local.get $earned local.set $best end
    else
      ;; Interval tick counts elapsed periods without inventing a round or awarding points.
      local.get $out i32.eqz if
        i32.const 16 i32.const 16 i32.load i32.const 1 i32.add i32.store
      end
    end
    local.get $out i32.eqz if
      local.get $score i32.const 1000000 local.get $score i32.const 1000000 i32.lt_u select return
    end
    local.get $out i32.const 1 i32.eq if
      local.get $rounds i32.const 1000000 local.get $rounds i32.const 1000000 i32.lt_u select return
    end
    local.get $out i32.const 2 i32.eq if local.get $best return end
    local.get $move i32.const 2 i32.eq))
