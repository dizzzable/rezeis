# Plugin SDK 3.5 · Games and rewards

[Русский](SDK-3.5.md) · [Manifest](schemas/manifest35.schema.json) · [Game form](schemas/ui35.schema.json) · [Rules and permissions](src/business35.ts) · [Example WASM](examples/treasure-island/modules/island.wat)

## Try a game offline

From the Kit directory with Node 26, run the commands below. The simulation requires no panel or payment account.

```sh
npm ci
node src/cli.mjs create my-game treasure-island
node src/cli.mjs validate my-game
node src/cli.mjs preview my-game
node src/cli.mjs simulate my-game 1 77
node src/cli.mjs simulate my-game '{"steps":[{"move":1,"roll":500},{"move":2}]}'
node src/cli.mjs build my-game
node src/cli.mjs inspect my-game/dist/org.example.treasure-island-1.0.0.rzx
```

In [Treasure Island](examples/treasure-island/ui.json), move 1 adds a key and one point to the score. A roll of 0–499 out of 10,000 also requests three subscription days. The test roll of 77 yields state `[1, 1, 0]` and reward 1. In the second scenario roll 500 gives no reward, then a key opens a chest worth ten points. The resulting state is `[6, 0, 1]` with reward 2. Opening without a key yields no points. Any accepted move can consume a turn.

**The simulator runs offline.** It shows reward requests and never credits real points or days. Installation requires compatible Rezeis and Reiwa builds with SDK 3.5 support. Standard game packages are unsigned. Confirm the publisher and checksum independently. Replace the ID, publisher, version, name and messages before distributing your own extension.

## Package format

- Set `manifestVersion: 1`, `apiVersion: "3.5"`, `kind: "game"` and `type: "module"` in `manifest.json`. The only slot is `cabinet.profile`. Use [3.4](SDK-3.4.en.md) for ordinary calculations.
- The allowed `ui.json` fields are `component: "compute"`, `slots`, `defaults` with tone and message, `compute` and `business`. Supply Russian and English text. In `compute.inputs` use one field numbered from 1 to the number of moves with an initial value in that range. Set `parameters: []`. Declare exactly four outputs with a `label` each and no `labels` arrays.
- `business.schema` is the state schema version, from 1 to 1,000,000. Keep it stable for compatible updates. A new value starts separate state. Changing the schema or rejoining does not reset budgets.
- `moves` lists 1–8 choices with a localized `label` and integer `cost` from 0 to 1,000,000 points. A nonzero cost requires `points.debit` and separate player confirmation. The `rewards` array contains 0–16 entries of the form `{kind, amount, label}`. Move and reward labels allow 120 UTF-16 units per language. Tell the player the actual price, odds and effect.
- `compute.modules` gives execution order. Use `.wat` or `.wasm` files under `modules/`, up to 16 modules of 10 MiB each within a 50 MiB package. [Compute-v2 limits and isolation](SDK-3.4.en.md) apply. The guest has no imports or direct access to networking, databases or host secrets.

## WASM interface

Export `compute(i32, i32, i32, i32, i32, i32, i32, i32, i32) -> i32`. The first argument is the output index from zero to three. The other eight arguments follow this fixed order.

| Position | Meaning |
| --- | --- |
| 1 | Move number starting at 1, or zero for an event |
| 2–4 | Three state counters, initially zero |
| 5 | Server roll from 0 to 9999 |
| 6 | Event code, or zero for a move |
| 7 | Account age in days if `readUser` is set, otherwise −1 |
| 8 | Days left on the selected subscription if `readSubscription` is set, otherwise −1. An unknown expiry also yields −1 |

Outputs 0–2 are the new state, with each integer in the range 0–1,000,000. The first counter determines rank when `leaderboard: true`. Output 3 selects a declared reward by its one-based index. Zero means no reward. The guest cannot supply a recipient, custom amount or payment status. In a chain, subsequent modules receive the previous four outputs as arguments 1–4. Arguments 5–8 are preserved. Only the last result reaches the host.

## Inventory and saves

In addition to the three public counters, the game has 64 private signed `i32` slots per player and state schema version. These 256 bytes can hold items, flags, levels or counters. Slots start at zero. The cabinet never receives the raw private array. Avoid secrets and personal data because guest logic can still copy values into public outputs.

To access the block, export bounded `memory` and an immutable `i32` global named `game_state`. Its value is a byte offset. Reserve 256 consecutive bytes separate from static data, the stack and heap. Runtime checks occur before calling `compute`. Negative pointers, invalid types and regions extending beyond the initial memory abort the calculation.

```wat
(memory (export "memory") 1 1)
(global (export "game_state") i32 (i32.const 16))
```

This example reserves addresses 16–271. Slot `n` starts at `16 + 4 × n`. Values are signed little-endian integers. The host writes the block before each stage and reads it after all four outputs. The example increments its bay search counter only at output index zero to avoid counting the same move four times. Stages without `game_state` preserve the block unchanged. SDK 3.4 runs without this storage.

For offline testing, pass `storage` in the fixture JSON as exactly 64 signed 32-bit integers. Run `node src/cli.mjs simulate my-game 1 77` to start with zeroes and see `simulation.storage[0]` become 1. A failed batch in the simulator preserves both the preceding public counters and private state.

## Permissions

Always include `ui.cabinet.profile`, `run.module.compute` and `game.state`. Request exactly the additional permissions required by your rules. Missing or extra permissions fail validation. The function `businessGrants35` returns the game permissions, including `game.state`. Add slot and compute permissions separately.

| Feature | Permission | Package limit |
| --- | --- | --- |
| `leaderboard` | `game.leaderboard` | Anonymous ranks |
| `readUser` | `user.read.self` | Account age in days |
| `readSubscription` | `subscription.read.self` | Days left |
| Paid turn | `points.debit` | Up to 1,000,000 points |
| Points | `points.credit` | 1–1,000,000 |
| Extension | `subscription.extend` | 1–365 days |
| Traffic | `subscription.traffic.add` | 1–10,000 GB |
| Devices | `subscription.devices.add` | 1–100 |
| Discount | `discount.grant` | 1–90% |
| Promo code | `promocode.issue` | 1–365 days |
| Cabinet notice | `notification.send.self` | `amount: 1`, text in `label` |
| Events except schedule | `events.subscribe` | Declared events only |
| `schedule` | `scheduler.run` | Operator sets interval |

Use names in `events` and these stable numeric codes in WASM.

1. `registration` — registration with the service after the game is enabled.
2. `firstPurchase` — first purchase.
3. `renewal` — subscription renewal.
4. `addon` — add-on purchase.
5. `referral` — referral.
6. `login` — a cabinet visit once a day.
7. `birthday` — only the date the operator specified for this player.
8. `refund` — payment refund.
9. `chargeback` — disputed payment.
10. `expiry` — subscription expiry.
11. `schedule` — scheduled run.

Player events are limited to the current enrollment period. On a refund or chargeback output 3 must be zero or the whole result is rejected. Rezeis handles reward reversals. Check the journal and request operator review when a safe reversal is impossible.

## Testing and activation

The offline CLI accepts a move and optional roll (default 5000) or JSON containing optional starting `state` and 1–12 `steps`. Supply either `move` or a declared `event` per step. Optional inputs are `roll`, `ageDays`, `daysLeft` and `confirmCost`. The last field simulates consent to an exact price. Each CLI invocation starts a new game. A single `Preview` instance retains state per schema version. Live players cannot submit these test fields.

For example, declare `renewal`, add its permission and implement the event handler in your module before running `node src/cli.mjs simulate my-game '{"state":[2,1,0],"steps":[{"event":"renewal","daysLeft":30}]}'`.

Install the package disabled in Rezeis. Review required permissions, eligible plans, account age, turn limits and budgets per action, per user per day and month, and per game per month. Try a virtual user in Playground. Save the policy and explicitly grant permissions. Each player joins in the Reiwa profile and selects a subscription when required. To change it, leave the game and rejoin. Disable before updating or rolling back and recheck permissions. The host retains control of account facts and refund handling.

## Canvas

Declare `game.canvas` and `business.arena`. Install on a pair supporting `web.extension-canvas-v1`. Existing turn-based games keep their contract. Canvas games have exactly two free outcomes and no background event subscriptions. Move 1 is below threshold and move 2 reaches it. The browser cannot submit a direct move. Try these commands in the Kit.

```sh
node src/cli.mjs create my-roofs snow-delivery
node src/cli.mjs validate my-roofs
node src/cli.mjs simulate my-roofs '{"steps":[{"move":2,"hits":17,"elapsed":23000,"streak":12}]}'
node src/cli.mjs build my-roofs
node src/cli.mjs create my-star tap-star
node src/cli.mjs build my-star
```

[The rooftops sample](examples/snow-delivery/ui.json) uses ten targets. Set three turns per day and approve points and code budgets. [The star sample](examples/tap-star/ui.json) uses custom graphics and 200 taps with a game-only score. Both packages are unsigned local examples.

### Board and artwork

- Choose `rooftops`, `garden`, `arcade`, `orbit` or `custom` as `scene`. Set 1–32 circular `targets`. The square is 1000 units wide. Centres `x` and `y` range from 40 to 960, `radius` from 30 to 350.
- Set `shots` from 1 to 240, `threshold` in hits, `seconds` from 5 to 180 and `intervalMs` from 80 to 3000. The number of shots multiplied by the interval must fit the round.
- `artwork` supports up to 16 polygons. Each `points` array has 3–24 integer pairs in −100 to 100. For `on: board`, the origin is the centre of the board and 100 is half its width. For `target`, `active` and `idle`, the origin is the target centre and 100 is its radius. A `custom` scene needs a `target` layer.
- `tone` selects `accent`, `ink`, `text` or `surface` from the theme. `opacity` ranges from 1 to 100. Available `motion` values are `none`, `float`, `pulse` and `spin`. Reduced motion is respected. Raw HTML, scripts and external resources cannot run.

### Play and settlement

The server selects targets, consumes an attempt at start and records the deadline. The browser submits exactly `shots` samples of `[x, y, milliseconds]`. Upload may take another three seconds. Shot timestamps must fall inside the round. The round must fit before midnight UTC. A page refresh retains the deadline but may lose unsent local samples.

The sixth WASM argument after the output index carries verified hits instead of the event number. Slots 60–63 hold the longest consecutive hit streak, last shot time in milliseconds, Unix day in UTC and attempts consumed. The CLI accepts `hits`, `elapsed` and `streak`. Admin preview uses the hit count as one streak and assumes the full duration.

The WASM leaderboard accumulates the first output. `dailyCodes` reserves up to ten one-based `promocode.issue` reward indexes for the host, in rank order. Yesterday's places use total hits from completed rounds in the current generation. Ties use earliest final completion time and then player ID. Zero hits cannot win. Claim during the following UTC day. Finish distribution before upgrading or disabling the game.

The server checks sequence, positions and time and prevents duplicate awards. Players can see the target sequence and may automate input. Always limit eligibility and budgets.

## Interactive moves with existing WASM logic

Add `game.canvas` and a `board` object inside `business`. Existing moves and events keep their semantics, including `schedule`, individual debit confirmations and server-side ranking. Choose either `board` or `arena`. The following example is for a two-move game.

```json
{
  "columns": 2,
  "actions": [
    { "glyph": "orb", "meter": { "counter": 1, "goal": 1000 }, "blocked": [] },
    { "glyph": "roofs", "blocked": [{ "counter": 2, "value": 1 }] }
  ]
}
```

Each `moves` entry maps to the corresponding `actions` entry. Choose 1–5 columns, 1–8 moves and a `glyph` from `orb`, `roofs`, `gift`, `star`, `target`, `coin`, `bolt` or `heart`. An optional `meter` spans the row. Supply short bilingual captions using `moves[i].label`.

`counter` selects public counter 0, 1 or 2. Reaching the goal or matching any of up to eight `blocked` conditions disables that move on both client and server. Guest memory remains private.

Operators can explicitly allow up to 1,500 board moves per UTC day. For 1,000 taps plus 60 throws choose at least 1,060. Existing limits never change automatically. Each accepted action involves a request and WASM evaluation. The `scheduleHours` interval is independent of midnight UTC. To update an existing game retain its ID, publisher and compatible state schema. Publish a new package version and approve its grants again.
