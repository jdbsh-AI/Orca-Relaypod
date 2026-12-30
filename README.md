[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

<h1 align="center"><img src="docs/brand-logo-color.svg" width="52" alt=""> Relaypod</h1>

<p align="center">
  <img alt="v1.1.0" src="https://img.shields.io/badge/version-v1.1.0-e96813">
  <a href="https://onorca.dev/plugins/jdbsh-ai/orca-relaypod"><img alt="Relaypod on Orca Community Plugins" src="https://img.shields.io/badge/Orca-Community_Plugins-253450"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/MIT-License-137966"></a>
  <img alt="Node 24 Zero-Dep" src="https://img.shields.io/badge/Node_24-Zero--Dep-416345">
</p>

![Five roles route, build, reject, rework and approve an exact commit in Orca](docs/workflow-demo.gif)

**Follow a change from the first request to the exact commit you approved.** Relaypod puts your Orca Bot, its Workers and their Git Worktrees in one sidebar. Open a role to find its thread, see why a review failed, or decide whether a change can ship.

## New in v1.1.0

- **Instant tab switching.** The top bar stays in place during refreshes, so the first click switches tabs even while data is loading.
- **Recovery by failure type.** A stall can retry once per stage on the same Worktree. Only review or acceptance rejections count toward the review limit. Missing credentials, configuration errors and unknown failures go straight to **Needs you**. A noncritical timeout records a warning.
- **Worker limits.** Config defaults to two parallel Workers (1–6) and one automatic retry (0–3). Set retries to zero to disable them. Map shows slots in use. `mise --json` reports the limit, active and available slots. An executing order keeps its slot through handoff.
- **Steer.** Expand a running Bot Worker in Map to send a short instruction without restarting the thread. Enter sends and Esc closes. The Worker and paired host are checked again before delivery.
- **Reconciliation.** Loop flags missing local Worktrees and dispatches that stopped before reporting back. Check the evidence, then move the task to **Needs you** or **Planned**. A reset releases the bindings and retains history. `reconcile --json` only reads the local ledger and host inventories. Paired Bots keep their native Items.

Existing v1 ledgers load with the new defaults. After updating the plugin, sync the scheduler instructions for each workflow Bot. The scheduler acts on `stage fail` recommendations and records replacement, review and acceptance dispatches with `stage bind`.

## What "Relaypod" means

**Relay** describes the handoff. A scheduler assigns the work, a planner defines success, a developer builds the change, an independent reviewer checks it and an acceptance Worker verifies it. Once there is a candidate, every verdict travels with its commit SHA.

**Pod** comes from *a pod of orcas*. In Orca, the **Relay Pod** is the compact coordination space in the sidebar where multiple models, isolated Worktrees and human decisions come together.

## Noodle scheduling in an Orca workflow

Lauren Tan’s [**poteto/noodle**](https://github.com/poteto/noodle) inspired the scheduling model. Relaypod is an independent [MIT](LICENSE) plugin. Node 24 runs the source directly with zero npm dependencies. Relaypod never starts Noodle or requires it at runtime.

| Idea from Noodle | How it works in Orca |
| --- | --- |
| **Mise** gathers current capabilities | The Bot checks the model catalog and routes work by role. Development and review map `easy / medium / hard` to a supported reasoning effort. A null result means omit `--effort`. |
| **Order** tracks work through stages | Start in Bot chat, choose **New task** in Loop, or accept a GitHub event. The coordinator gives each order its own Git Worktree and tracks the candidate from development through acceptance. |
| **Mode** controls autonomy and delivery | Semi-auto waits for your direction. Automatic scheduling advances authorized work. The merge policy is separate, with one delivery at a time from the front of the queue. |
| **Review** sends changes back or stops the loop | A fresh, read-only Worker gets the requirements, baseline and candidate without the developer’s conclusions. Choose a different reviewer model for a cross-model blind review. Rejections return to the same Worktree. |

### When Relaypod pauses

Three consecutive rejections by default (configurable from 1 to 10) open **Needs you**. A reset permits another attempt. The revised commit still needs both checks. Changes tagged `auth`, `billing`, `migration`, `migrations` or `high-risk` always require human approval.

Before delivery the Bot checks the real PR, CI and full commit IDs. **`HEAD === approvedSha === reviewedSha === candidateSha`** must hold at the queue head. If the candidate changes, review and acceptance start again. The CLI records verified delivery. Git and your repository’s merge process perform the merge.

## Explore the sidebar

- **Map** shows five illustrated robots with role-specific tools. Active roles animate, respecting reduced motion. Expand a role to find running threads or select an existing Worktree to track it.
- **Merge heatmap** starts at **7d**. Click the card or range pill, or press Enter or Space, to cycle **7d → 30d → All → Today**. The range survives refresh. Hover for precise dates and counts. Today has six four-hour slots, the month has 30 daily cells, and All covers the full history in 12 intervals. Color intensity is relative to the busiest interval in each view.
- **Loop** groups tasks by stage and puts decisions first. Linked **Needs you** cards sync both ways with Orca on desktop and mobile. The Bot reconciles answers on wake. The first successful answer wins.
- **Config** follows the scheduler Bot’s model. Set a model for each of the other four roles, a fixed effort for planning and acceptance, and difficulty-based effort for development and review.
- **Language and theme** follow Orca. The panel, status and notifications support English, 简体中文 and 日本語, with English as the fallback. Both light and dark themes are supported.

### Gallery

The actual HTML panel running against a simulated host with demo data. Select an image to enlarge it.

| Map · Dark | Map · Light | Loop · Dark | Loop · Light |
| --- | --- | --- | --- |
| [![Map · Dark](docs/map.png)](docs/map.png) | [![Map · Light](docs/map-light.png)](docs/map-light.png) | [![Loop · Dark](docs/loop.png)](docs/loop.png) | [![Loop · Light](docs/loop-light.png)](docs/loop-light.png) |

## Install and try it

Use **Orca 1.4.291 or newer** and **Node 24**. Open [Relaypod on Orca Community Plugins](https://onorca.dev/plugins/jdbsh-ai/orca-relaypod).

To open Relaypod in the Orca desktop app, paste this link into your browser’s address bar and press Enter.

`orca://plugins/jdbsh-ai.relaypod?catalog=community`

Or install from GitHub with the CLI.

```sh
orca plugin install https://github.com/jdbsh-AI/Orca-Relaypod
```

Review the repository and requested capabilities before following Orca’s approval prompt. The trusted Worker runs with your OS account’s access. For local development, run these commands from the checkout root.

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin dev load .
```

1. Open **Relaypod** in the right sidebar and select **Load demo**. Try sending a task back in Loop. The demo stays in memory. Exit it before connecting a real Bot.
2. Select a local Bot. Choose **Semi-auto** for manual PRs or **Fully automatic** for eligible auto-merges. **Set up pipeline** binds a per-Bot store, installs or updates the [scheduler Skill](skills/relaypod-scheduler/SKILL.md) and creates or reuses the wake rule. It leaves `SOUL.md` and `MEMORY.md` untouched. Choose **Read-only** for observation.
3. Check all four readiness indicators — store binding, Skill, wake rule and Webhook. Copy the URL from the Bot’s wake rule into Config and save it in the OS keyring. **Test connection** makes a real POST and may wake the Bot. The optional Git baseline check reads the local repository without changing it.
4. Switch Bots to see the isolation rules. A linked Bot opens its board, a new Bot gets a setup guide, an explicit preview keeps actions on the named previous Bot, and an ordinary workspace keeps the current board.
5. For a workflow Bot, connect GitHub in Orca and enable **Auto-assign from GitHub**. Choose `owner/repo`, new issues or PRs and optionally a trusted author. Save to create or update the managed rule. Uncheck and save to disable it. Treat incoming text as data, never as authorization.

### Control a paired host

Install Relaypod on the controlling machine only. Choose a paired Bot and **Set up remote pipeline**. Orca’s `--environment` routes queries to the paired host. The wake automation embeds the [remote scheduling policy](skills/relaypod-remote-scheduler/SKILL.md), so the remote Bot needs no Relaypod files.

Save that Bot’s Webhook locally. New orders and decisions stay pending until native **Bot Items** confirm them. Retry failed sends from the card. A remote high-risk merge needs native approval of the exact SHA. Remote Done items with valid timestamps contribute to the heatmap, even when they have no associated Git merge.

## Architecture

```text
Orca HTML panel ↔ worker.ts ↔ src/core/ ↔ state.json ↔ src/cli/factory-ctl.mjs
                      ↕                                       ↕
              Orca API + CLI                             Bot / Workers
                      ↕
             Paired Bot Items
```

| Path | Responsibility |
| --- | --- |
| `orca-plugin.json`, `worker.ts` | Manifest v2, commands, panel RPC, notifications and status |
| `panel/`, `src/i18n.ts` | HTML, role SVGs, styles and language catalogs |
| `src/bridge.ts`, `src/bootstrap.ts` | Local CLI, Webhooks, Skill installation and readiness checks |
| `src/remote-host.ts`, `src/remote-ledger.ts` | Paired queries, Item projection and pending decisions |
| `src/core/`, `src/cli/` | Routing, transitions, revision-checked atomic writes and JSON CLI |
| `skills/`, `test/`, `worker.test.tsx`, `scripts/` | Bot procedures, Node and Worker tests, browser smoke checks |

## CLI quick reference

Run this example from the repository root in a POSIX shell. The subshell uses a fresh temporary ledger.

```sh
(
  export RELAYPOD_STATE_FILE="$(mktemp -d)/orders.json"
  CTL=src/cli/factory-ctl.mjs
  node "$CTL" init --json
  node "$CTL" config set --max-concurrency 2 --max-auto-retries 1 --json
  node "$CTL" mise --json
  node "$CTL" order add --title 'Keep keyboard focus after refresh' --difficulty medium --json
  node "$CTL" order list --json
  node "$CTL" status --json
)
```

Use `node src/cli/factory-ctl.mjs --help --json` for all commands. `mise --bot <id> --json` shows the current routes and queue. `order show <id>` includes history. Record progress with `stage start`, `submit`, `review`, `accept`, `resolve` and `merge`. Automated writes should include the latest `--revision` and a stable `--event-id`. Re-read after conflicts.

Store precedence is `RELAYPOD_STATE_FILE` → `ORCA_FACTORY_STATE_FILE` → `--state` → `--bot` → `~/.relaypod/state.json`. The panel’s explicit path takes precedence over environment variables. Local ledgers assume trusted writers on one machine.

## License and credits

[MIT License](LICENSE) · Relaypod contributors. Thanks to Lauren Tan for [Noodle](https://github.com/poteto/noodle/blob/main/LICENSE) (MIT) and to the Orca community. See the [v1.1.0 verification notes](docs/verification.md).
