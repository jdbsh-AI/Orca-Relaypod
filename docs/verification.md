# Relaypod v1.4.0 verification

The release candidate is a self-contained Orca plugin. The repository root contains the v2 manifest, MIT license, Worker, HTML panel, scheduler instructions and CLI. No build or npm install is required to run it.

## Release checks

| Check | Result |
| --- | --- |
| Node 24.24.0 tests | 203 passed, no failures or skips |
| Orca test runner | 271 passed, including the 203 Node tests and 68 Worker tests. No failures or skips. |
| Orca types, validation, inspection and checks | Types generated. All three checks returned `valid: true` with no errors or reported warnings. |
| TypeScript | TypeScript 5.9.3 passed `--strict --noEmit` with zero errors |
| Release entry | Root-level version `1.4.0` from committed HEAD. The entry omits `sourcePath` and includes a 64-digit hexadecimal `contentHash` |
| Packaging | Privacy keyword scan across all 42 tracked text files found no real host or Bot names, private project identifiers, personal paths or credentials. Git whitespace checks passed. |

Tests with simulated services verified that update checks wait for a visible panel, dismissals apply to one version, and only a verified newer release can be installed. They also checked that the retired sample controls and handlers are absent.

Run `orca plugin release-entry . --json` on the release commit to reproduce the full hash. Editing this document changes the hashed content.

## Previous checks retained for reference

This run excluded live Bot sessions, external Webhook delivery, installation, marketplace indexing and publication. No browser smoke scripts were rerun. The browser matrix, interactive heatmap checks, documentation walkthrough and visual review below are historical results.

| Check | Result |
| --- | --- |
| Browser | Chrome at 1× and 2×, light and dark, English, Simplified Chinese and Japanese, 300/320/380 CSS pixels. No horizontal overflow in the 36 combinations. The expanded Steer input, reconciliation actions and unsupported locale fallback also passed. |
| Merge heatmap | 6 four-hour slots, 7 weekdays, 30 daily cells in 3 rows and 12 historical intervals. Click, Enter, Space, focus retention and refresh checks passed. |
| Documentation | Local links and temporary-ledger examples checked in all three languages |

The browser smoke test exercises the real panel and Worker with simulated Orca services. Tests cover local and paired Bot selection, store isolation, Webhook handling, GitHub intake, decision reconciliation, exact-SHA admission, retry limits and timestamp handling. Panel tests verify that refreshes preserve all three tabs and that the first click switches views while requests are pending. The navigation tests simulate both development and installed plugin keys. Live installation, marketplace indexing, external delivery and remote Bot execution are outside these checks.

### Recovery and Worker controls

- A temporary schema-v1 ledger retains its original bytes on read. The CLI and Worker validate both integer limits and allow zero automatic retries. Mise counts execution slots and additional live Bot Workers without counting the same dispatch twice.
- Tests exercise all four failure kinds, duplicate event IDs, independent per-stage budgets, manual takeover, hard stops and the existing rejection circuit breaker. Resuming a failure cannot grant delivery approval.
- Steering tests use simulated local and paired Bot directories. They check the exact argument vector, control-character removal, stale and inactive dispatches, environment mismatch, demo isolation and the filtered receipt. Chrome exercises Enter, Escape and focus navigation.
- Reconciliation distinguishes missing evidence from an empty inventory. Tests cover both anomaly types, previous-stage receipts, truncated lists, optimistic locking, owner decisions, reset history and removal of invalidated delivery approvals. Recovery operates on the local ledger. Paired Items retain their native version checks.

### Visual assets (reference)

| Asset | Dimensions | Bytes |
| --- | ---: | ---: |
| [Icon](../assets/icon.png) | 512 × 512 | 32,022 |
| [Cover](../assets/cover.png) | 1600 × 1000 | 659,868 |
| [Map, dark](../assets/screenshot-map-dark.png) | 1280 × 800 | 435,160 |
| [Map, light](../assets/screenshot-map-light.png) | 1280 × 800 | 406,557 |
| [Loop](../assets/screenshot-loop.png) | 1280 × 800 | 410,443 |
| [Workflow](workflow-demo.gif) | 1200 × 480 | 586,056 |

The five manifest PNGs total 1,944,050 bytes. The earlier review checked file sizes and cover dimensions. The workflow loops for eight seconds at 15 fps. Three decoded frames were checked for legibility and clipping. The screenshots predate the removal of the sample board.

## Reproduce from the repository root

```sh
node --test test/*.test.mjs
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin check . --json
orca plugin test . --json
orca plugin release-entry . --json
git diff --check
```

The release entry reads committed HEAD. To reproduce the type check and optional browser checks, keep TypeScript, `@types/node` and Playwright in an external tools directory. Set `TOOLS` to its `node_modules` directory and install Chrome separately.

```sh
"$TOOLS/.bin/tsc" --strict --noEmit --typeRoots "$PWD/.orca/types,$TOOLS/@types"
for scale in 1 2; do
  PLAYWRIGHT_MODULE="$TOOLS/playwright" RELAYPOD_DPR="$scale" node scripts/panel-smoke.mjs
done
```

The smoke script prints its temporary screenshot directory. Use `RELAYPOD_SHOTS` to choose another destination. Keep development screenshots separate from release assets.
