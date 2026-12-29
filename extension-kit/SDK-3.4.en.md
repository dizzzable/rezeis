# Plugin SDK 3.4 · WebAssembly pipelines

[Русский](SDK-3.4.md) · [Manifest](schemas/manifest34.schema.json) · [Example form](examples/compute-chain/ui.json) · [SDK 3.3](SDK-3.3.en.md)

## First calculation

From the Kit directory with Node 26, run the following commands.

```sh
npm ci
node src/cli.mjs create my-chain compute-chain
node src/cli.mjs validate my-chain
node src/cli.mjs simulate my-chain 5
node src/cli.mjs build my-chain
node src/cli.mjs inspect my-chain/dist/org.example.compute-chain-1.0.0.rzx
```

The first stage converts five weeks to 35 days. The second adds two bonus days. The result is **37**. The operator sets the bonus parameter in the extension settings. Before distributing your own example, change the ID, publisher, version, name and messages. Keep the ID and publisher stable and increase the package version for each update.

## Package layout

- Set `manifestVersion: 1`, `apiVersion: "3.4"`, `kind: "module"` and `type: "module"` in `manifest.json`. Request `run.module.compute` and the exact grants for the selected surfaces — `ui.admin.dashboard`, `ui.cabinet.profile` or both.
- In `ui.json`, specify `component: "compute"`, RU and EN labels, one to four numeric inputs, zero to four parameters and one to four outputs. The server validates integers and declared ranges within ±1,000,000. Output values are signed 32-bit integers or valid indices into a list of labels.
- List 1–16 distinct paths in execution order in `compute.modules`, e.g. `["modules/weeks.wasm","modules/bonus.wasm"]`. Use a basename up to 48 characters starting with an ASCII letter or digit. Later characters can also include underscores and hyphens.
- For each stage place one `.wat` source or precompiled `.wasm` file in `modules/`. The Kit compiles WAT and puts binary modules into the ZIP STORE archive. Unused modules, imports, root-level `logic.wat`, inline `compute.wasm`, Studio and skins are rejected.
- This is an unsigned extension. Verify SHA-256 through an independent channel. The checksum alone cannot authenticate a publisher.

## compute-v2 ABI

Export `compute(i32, i32, i32, i32, i32, i32, i32, i32, i32) -> i32`. Arguments are the zero-based output index, four input fields and four operator parameters. Missing fields are zero. Within each stage, the same instance is called for each output in index order. The next stage receives the previous outputs as its four zero-padded inputs and preserves the operator parameters. Only the last stage's outputs reach the user.

Memory and globals do not persist across requests. The host supplies no session, account identifier, subscription data or credentials. Keep secrets out of parameters, which can affect visible results. Computations cannot charge an account or award a bonus.

The worker accepts numeric function types, helper functions, globals, data segments, one bounded `funcref` table up to 4096 elements and optional wasm32 memory with an explicit maximum exported as `memory`. Limits include 8192 types and 16,384 functions per module. Imports, WASI, start sections, shared or 64-bit memory, exception tags and GC types are rejected.

## Precompiled C++ example

In `my-chain`, move `modules/bonus.wat` outside `modules/` and save the following as `bonus.cpp`. Use Clang with a wasm32 target and wasm-ld.

```cpp
extern "C" int compute(int output, int days, int, int, int, int bonus, int, int, int) {
    return output == 0 ? days + bonus : 0;
}
```

```sh
clang++ --target=wasm32 -O2 -nostdlib -fno-exceptions -fno-rtti "-Wl,--no-entry,--export=compute,--export-memory,--max-memory=2097152" -o modules/bonus.wasm bonus.cpp
```

Run `node src/cli.mjs simulate my-chain 5` from the Kit again. The result is still 37. Rust and AssemblyScript builds must meet the same ABI and omit runtime imports.

## Limits and diagnostics

Open **Extensions → Resources**. An active DEV administrator with settings edit permission can adjust the policy for all 3.4 packages. Concurrency applies separately to each plugin on each API process.

| Resource | Default | Range |
| --- | ---: | ---: |
| Binary size per module | 10 MiB | 1 KiB – 10 MiB |
| Pipeline length | 16 | 1–16 |
| Combined declared linear memory maxima | 32 MiB | 16–128 MiB |
| Execution budget per pipeline | 1500 ms | 100–5000 ms |
| Concurrent calls | 1 | 1–3 |
| Violations in the last ten minutes | 3 | 2–20 |

The archive including headers and JSON must fit within 50 MiB. Lower archive caps apply to future uploads. WASM limits also apply to installed revisions. Offline Kit checks use the upper bounds. `inspect` reports combined declared maxima in 64 KiB pages.

Every call starts a separate process with an empty environment. Validation has a five-second deadline. Execution time includes process startup, input transfer and compilation. Reading the archive from the database occurs before this deadline starts. Linear memory excludes Node, compiler and transport buffers. Each API process admits up to three compute-v2 children and 20 launches per second including validation. Concurrent module reads reserve at most 50 MiB in total. Overload is rejected without queuing.

Install the verified file disabled, try the calculation, then explicitly grant permissions. Resources shows calls, errors, aggregate CPU time of successful calls and peak linear memory. PostgreSQL stores counters by revision without inputs or outputs. Repeated timeouts, WASM traps, ABI or memory violations disable the extension and revoke its grants. Policy refusals, invalid user input, busy workers, infrastructure failures and previews of disabled versions do not accrue violations. Review the reason, fix the module or roll back, test it and grant permissions again. Automatic reactivation is disabled.

## Upgrading

Back up the database and preserve the index authentication key. Apply `20261230020000_extension_wasm_policy` and update the API, worker and Reiwa to compatible builds. Existing packages retain their original format. The `compute-v1` ceiling remains 4096 bytes. To migrate a calculation, move `logic.wat` to `modules/main.wat`, set `compute.modules: ["modules/main.wasm"]`, update the manifest and rebuild. Disable the extension before updating or rolling it back. Restore compatible packages before downgrading the host. Signed profiles retain their independent permissions.
