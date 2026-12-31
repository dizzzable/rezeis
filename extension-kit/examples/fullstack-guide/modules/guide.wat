(module
  ;; Optional, player-only review counter. Device preference cannot affect the ledger.
  (func (export "compute")
    (param $out i32) (param $move i32) (param $reviews i32) (param i32)
    (param i32) (param i32) (param i32) (param i32) (param i32)
    (result i32)
    local.get $out i32.eqz if
      local.get $reviews i32.const 1000000 i32.lt_u local.get $move i32.const 1 i32.eq i32.and
      if local.get $reviews i32.const 1 i32.add return end
      local.get $reviews return
    end
    i32.const 0))
