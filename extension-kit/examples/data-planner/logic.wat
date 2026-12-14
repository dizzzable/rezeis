(module
  ;; Four input slots followed by four operator parameter slots.
  (func (export "compute")
    (param $output i32) (param $minutes i32) (param $days i32) (param $devices i32) (param i32)
    (param $mbHour i32) (param $limit i32) (param i32 i32) (result i32)
    (local $gb i32)
    ;; Round up to whole decimal gigabytes.
    local.get $minutes local.get $days i32.mul local.get $devices i32.mul
    local.get $mbHour i32.mul i32.const 59999 i32.add i32.const 60000 i32.div_u
    local.set $gb
    local.get $output i32.eqz
    if (result i32)
      local.get $gb
    else
      local.get $gb local.get $limit i32.gt_u
    end))
