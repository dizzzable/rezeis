# Plugin SDK 3.7 · Game Studio

[Русский](SDK-3.7.md) · [Manifest](schemas/manifest37.schema.json) · [UI](schemas/ui37.schema.json) · [Scenes](schemas/studio37.schema.json) · [Validation](src/studio37.ts) · [WASM](examples/studio-arcade/modules/arcade.wat)

## Build a game in the panel

1. On a test pair supporting SDK 3.7, open **System → Extensions → Game Studio** as DEV. Standard extensions require the preview switch. Check that the cabinet reports `web.extension-game-studio-v37`. Older cabinets hide the game. Existing packages keep their original SDK contracts.
2. Place targets and obstacles. Pick a gesture, duration, number of actions, cooldown and goal. Draw sprite frames or import a PNG up to 4 MiB and 2048 × 2048 pixels. The editor scales it proportionally to fit 32 × 32. Try the controls and trajectory in practice mode without using a turn.
3. For a tournament, pick a start date, season length, eligible scenes, scoring mode and prize numbers. Reusing the same number assigns the same reward type. Each winner receives their own code.
4. In the build tab, enter a Russian and English name, ID, publisher and version. Set points to zero to disable win awards. Set the number of extension days for each prize. Download the playable `.rzx` and separately save `studio.json` for further editing. The draft contains only scenes, artwork and tournament settings. Save it before leaving the page.
5. Import the package in Extensions. Review grants, eligible plans, attempts and budgets for each action, player and the whole game. Approve permissions separately. Players opt in. Studio exports an unsigned package with no official publisher privileges.

## Custom logic

Run the following offline commands from Extension Kit with its dependencies installed and Node 26. Beacon Arcade has four 30-second scenes. The five taps below score 50 and request one reward point. The weekly prizes are personal extension codes worth 7, 3 and 1 day. **Rewards are real when enabled on a live service.**

```sh
node src/cli.mjs create my-game studio-arcade
node src/cli.mjs validate my-game
node src/cli.mjs preview my-game
node src/cli.mjs simulate my-game '{"steps":[{"sceneId":"sky","samples":[[250,280,250,280,0,50],[250,280,250,280,500,550],[250,280,250,280,1000,1050],[250,280,250,280,1500,1550],[250,280,250,280,2000,2050]]}]}'
node src/cli.mjs build my-game
node src/cli.mjs inspect my-game/dist/org.example.studio-arcade-1.0.0.rzx
```

Run `node src/cli.mjs studio my-game studio.json` to import the editor draft. The Kit validates the resulting package before replacing `ui.json`. The sample reserves reward 1 for winning rounds. Use 2–4 for podium places. In your own game, map prize indices to `business.rewards`. WASM must never return a reserved index. Keep the ID and publisher stable, increment the version and preserve `business.schema` for compatible saves. Approve permissions again after a generation change. Let players finish tournaments and claim rewards before updating or disabling. Active rounds and rankings do not transfer to a new generation.

## Game contract

- Set `apiVersion: "3.7"`, `kind: "game"` and `type: "module"`. Supply `ui.business.studio` with two free outcome moves and omit `board` and `arena`. Required grants are `ui.cabinet.profile`, `run.module.compute`, `game.state`, `game.canvas` and `game.studio`. Request only the additional [SDK 3.5](SDK-3.5.en.md) permissions used. Tournaments require `game.leaderboard` and the specific reward grants.
- Up to eight 1000 × 1000 scenes with 40 objects each. A `target` adds points, a `hazard` subtracts points down to zero, a `wall` stops or reflects a projectile and a `decoration` ignores collisions. `x,y` specify the center. `vx,vy` are field units per second. Visibility spans `[fromMs,toMs)`. Wind, gravity and bounce apply to launches. Flight uses 10 ms steps until impact, the round deadline or two seconds of flight.
- Up to 16 sprites with 1–8 frames of up to 32 × 32 pixels at 1–24 fps. A dot is transparent. `1–5` use theme colors and `6–f` use the editor palette. Compact `studio` JSON is limited to 256 KiB. No embedded HTML, JavaScript, remote URLs or direct access to user data.
- A round lasts 5–180 seconds with 1–200 actions at intervals of 100–5000 ms. `tap` and `hold` allow up to 50 units of movement. `swipe` and `launch` require at least 40 units in 30–2000 ms. Supply `[x0,y0,x1,y1,startMs,endMs]` relative to round start. A submitted score is invalid. The cabinet accepts mouse, touch and keyboard controls.
- All scenes share state and attempts. `goal` selects move 1 or 2. WASM decides which reward to request. Before computing a round, the server writes the one-based scene number, score, hits, actions, longest streak, last release time in ms, UTC day number and daily attempts to `game_state[56..63]` respectively. Read those fields when handling a round. Use words 0–55 for private state. Events and scheduling follow the [3.5 ABI](SDK-3.5.en.md) and wait for an active round to end.
- `tournament.startsOn` sets the first boundary at midnight UTC. The default origin is 1970-01-01. Seasons last 1–90 days. Omit `sceneIds` to include all scenes. Unranked scenes still consume an attempt and can grant regular win rewards. `best` uses the highest score and `sum` adds scores. Ties are ordered by earliest last finish, then player ID. Only positive scores qualify. The table shows up to ten places. Players claim last season's prize before the next season ends. The first processed claim freezes placements, including a budget refusal.
- Rezeis reserves the attempt at start, replays inputs and checks ownership, subscription, generation, sequence, time and budgets. The transport grace period is three seconds. A round cannot start if its deadline plus grace crosses midnight UTC. If tab storage is available, a reload restores inputs after server confirmation of the same round. The clock keeps running. Valid-looking automated gestures remain possible. Keep budgets small and check the journal and refunds for valuable prizes.

For paid-only tournaments Rezeis checks the purchase supporting the score and the current payment. For `sum` the claim can verify up to 128 distinct payments contributing positive scores per player per season. Claims above this limit are blocked. A refund may revoke an unused code. Check the journal for manual review when compensation cannot be automatic. Codes are available in cabinet notifications and expire after 30 days.
