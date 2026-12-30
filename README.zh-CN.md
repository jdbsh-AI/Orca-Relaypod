[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

<h1 align="center"><img src="docs/brand-logo-color.svg" width="52" alt=""> Relaypod</h1>

<p align="center">
  <img alt="v1.1.0" src="https://img.shields.io/badge/version-v1.1.0-e96813">
  <a href="https://onorca.dev/plugins/jdbsh-ai/orca-relaypod"><img alt="在 Orca 社区插件市场查看 Relaypod" src="https://img.shields.io/badge/Orca-Community_Plugins-253450"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/MIT-License-137966"></a>
  <img alt="Node 24 Zero-Dep" src="https://img.shields.io/badge/Node_24-Zero--Dep-416345">
</p>

![五个角色依次完成调度、规划、开发、盲审打回、原树重修与精确 SHA 验收](docs/workflow-demo.gif)

**从第一条需求，到你批准的那一次提交。** Relaypod 把 Orca Bot、执行任务的 Worker 和各自的 Git Worktree 放进同一个侧栏。展开角色就能找到对应线程，查看审查为何打回，决定下一步是否交付。

## v1.1.0 新功能

- **顶栏瞬切。** 刷新时顶栏始终保留，数据还在加载时，第一次点击就能切换标签页。
- **按故障类型恢复。** 临时卡死默认每阶段原树重试一次。只有审查或验收打回才计入熔断轮次。缺凭证、配置错误及未知异常直接转入「待你确认」，非关键超时仅记录警告。
- **并行配额。** 在配置页设置最大并行 Worker 数（1–6，默认 2）和自动重试次数（0–3，默认 1，0 表示关闭）。总览显示占用，`mise --json` 列出上限、已用和可用名额。执行中的工单在阶段交接时保留一个名额。
- **在线纠偏。** 在总览展开正在运行的 Bot Worker，输入指令后按 Enter 发送，Esc 收起。发送前重新核对派单和配对主机，保留原线程上下文。
- **工单对账。** 本机工作树消失或 Worker 停止后未回执时，流水线顶部显示提醒。核对后可转入「待你确认」或重置回「待规划」。重置解除绑定并保留历史。`reconcile --json` 仅读取本机账本与宿主清单，远端 Bot 沿用原生 Item。

旧版 v1 账本自动使用新默认值。升级插件后，为各工作流 Bot 同步调度规程。调度者按 `stage fail` 的建议执行恢复，并用 `stage bind` 登记替补、审查和验收派单。

## 命名含义

**Relay（接力）** 指五个角色各管一棒。调度负责派单，规划明确验收条件，开发实现改动，独立审查找出问题，验收复核结果。候选提交产生后，每次审查、验收和放行都绑定精确的 Commit SHA。

**Pod（虎鲸群与接力核心舱）** 来自 *a pod of orcas*，呼应宿主 Orca 的群体协作方式。侧栏里的 **Relay Pod** 就是这个接力核心舱，把多模型 Agent、隔离的 Worktree 和人工审批收在一个协作单元里。

## 设计渊源：把 Noodle 调度理念带进 Orca

调度设计借鉴了 Lauren Tan 的 [**poteto/noodle**](https://github.com/poteto/noodle)。Relaypod 是独立的 [MIT](LICENSE) 开源插件。Node 24 直接运行源码，无需构建，零 npm 依赖，运行时无需安装或启动 Noodle。

| Noodle 调度理念 | 在 Orca 里如何落地 |
| --- | --- |
| **Mise** 按当前能力分配任务 | Bot 核对模型目录，按角色选用模型。开发和审查根据 `easy / medium / hard` 映射到模型支持的推理深度。解析结果为 null 时省略 `--effort`。 |
| **Order** 用状态机记录阶段 | 从 Bot 聊天、侧栏「新建任务」或 GitHub 事件接单。协调者为每张工单分配独立 Git Worktree，一单一树，持续跟踪候选提交。 |
| **Mode** 分开控制调度和交付 | 半自动等待你确认下一步，全自动在已授权范围内继续。合并策略独立设置，按队列顺序一次只交付一单。 |
| **Review** 支持打回与熔断 | 独立只读 Worker 只接收需求、基线和候选提交，不接收开发者的结论。为审查选用不同模型即可跨模型盲审。打回后回到原 Worktree 重修。 |

### 哪些情况会停下来

默认连续打回 3 轮就熔断，转入「待你确认」（Needs you），上限可设为 1 至 10 轮。重置只允许重新尝试，新提交仍要重新审查和验收。带有 `auth`、`billing`、`migration`、`migrations` 或 `high-risk` 标签的改动始终需要人工审批。

交付前，Bot 核对真实 PR、CI 和完整提交号。只有队首满足 **`HEAD === approvedSha === reviewedSha === candidateSha`** 才能交付。候选变更后必须重新审验。实际合并由项目的 Git 或 PR 流程完成，CLI 只登记已经核实的交付结果。

## 侧栏能做什么

- **总览（Map）** 用五个带职业装备的机器人贴纸表示角色。工作时有多帧动效，遵循系统的「减少动态效果」设置。展开角色可跳转线程，也可直接纳管已有 Worktree。
- **合并热力格** 默认显示近 7 天。点击卡片、右上角胶囊，或按 Enter / 空格，依次切换 **7 天 → 30 天 → 全部 → 今天**，刷新后保留选择。今天分六个 4 小时时段，30 天逐日显示，全部历史分为 12 个区间。颜色深浅反映当前范围内的相对合并量，悬停可看日期和数量。
- **流水线（Loop）** 按阶段归类，优先展示待决事项。已关联的原生 **Needs you** 决策卡支持侧栏、桌面和手机双向同步。Bot 唤醒后对账，以首次成功写入的答复为准。
- **配置（Config）** 中调度角色跟随当前 Bot。其余四个角色可分别选模型，规划和验收各设一个固定推理深度，开发和审查按难度分档。
- **语言与外观** 跟随 Orca。面板、状态栏和通知支持 English、简体中文和日本語，其他语言回退到英语。深浅主题随宿主切换。

### 界面预览

下图由真实 HTML 面板在模拟宿主中使用演示数据渲染。点击图片可查看大图。

| Map · 深色 | Map · 浅色 | Loop · 深色 | Loop · 浅色 |
| --- | --- | --- | --- |
| [![Map · 深色](docs/map.png)](docs/map.png) | [![Map · 浅色](docs/map-light.png)](docs/map-light.png) | [![Loop · 深色](docs/loop.png)](docs/loop.png) | [![Loop · 浅色](docs/loop-light.png)](docs/loop-light.png) |

## 安装与上手

准备好 **Orca 1.4.291 或更高版本**和 **Node 24**，打开 [Orca 社区插件市场中的 Relaypod 页面](https://onorca.dev/plugins/jdbsh-ai/orca-relaypod)。

将以下链接粘贴到浏览器地址栏并按回车，即可在 Orca 桌面端打开 Relaypod。

`orca://plugins/jdbsh-ai.relaypod?catalog=community`

也可以用 CLI 从 GitHub 安装。

```sh
orca plugin install https://github.com/jdbsh-AI/Orca-Relaypod
```

可信 Worker 以当前系统用户的权限运行。请先核对来源和所需权限，再按 Orca 提示批准。本地开发时，在仓库根目录执行以下命令。

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin dev load .
```

1. 从右侧栏打开 **Relaypod**，点击「载入演示数据」，试着在流水线打回一张工单。演示只保存在内存里，退出演示再接入真实 Bot。
2. 选择本机 Bot。第一次建议选「半自动起步」，手动合并 PR。「全自动流转」允许符合条件的任务自动合并。点击「一键套用流水线」会绑定独立工单库、安装或更新[调度 Skill](skills/relaypod-scheduler/SKILL.md)，并创建或复用唤醒规则，保留 `SOUL.md` 和 `MEMORY.md` 原样。只想查看时可选「只读观测」。
3. 核对工单库、Skill、唤醒规则和 Webhook 四项就绪状态。从该 Bot 的唤醒规则复制 URL，在配置页通过系统密钥环保存。「测试连接」会发送真实 POST，可能唤醒 Bot。可选的 Git 基线体检只读检查本机仓库。
4. 跨 Bot 切换时有四种状态。已接入的 Bot 自动打开自己的看板，未接入的 Bot 先显示引导页，主动预览时操作仍指向提示条标明的旧 Bot，普通项目工作区沿用当前看板。
5. 完整工作流 Bot 在 Orca 连接 GitHub 后，勾选「启用 GitHub 自动调度」。指定 `owner/repo`、新 Issue 或新 PR，可限定可信作者。保存后创建或更新专属托管规则，取消勾选并保存即可停用。外部文本只作为数据处理，不能作为操作授权。

### 配对远端主机免装插件

只在控制端安装 Relaypod。选中已配对的远端 Bot，点击「一键套用远端流水线」。Orca 通过 `--environment` 定向查询配对主机，唤醒规则内嵌[远端调度规程](skills/relaypod-remote-scheduler/SKILL.md)，远端无需复制插件、CLI 或工单库。

在本机保存远端 Bot 的 Webhook。建单和裁决在原生 **Bot Items** 确认前显示为待同步，失败后可在卡片重试。远端高风险合并仍须在原生事项中明确批准精确 SHA。带有效完成时间的远端 Done 事项也计入热力格，其中可能包含没有 Git 合并记录的任务。

## 系统架构与目录

```text
Orca HTML panel ↔ worker.ts ↔ src/core/ ↔ state.json ↔ src/cli/factory-ctl.mjs
                      ↕                                       ↕
              Orca API + CLI                             Bot / Workers
                      ↕
             Paired Bot Items
```

| 路径 | 职责 |
| --- | --- |
| `orca-plugin.json`、`worker.ts` | v2 清单、命令、面板 RPC、通知与状态栏 |
| `panel/`、`src/i18n.ts` | HTML、角色 SVG、样式和三语词典 |
| `src/bridge.ts`、`src/bootstrap.ts` | 本机 CLI、Webhook、Skill 安装和就绪体检 |
| `src/remote-host.ts`、`src/remote-ledger.ts` | 配对查询、原生事项映射和待同步裁决 |
| `src/core/`、`src/cli/` | 模型路由、状态机、带版本检查的原子写入与 JSON CLI |
| `skills/`、`test/`、`worker.test.tsx`、`scripts/` | Bot 规程、Node 与 Worker 测试、浏览器烟测 |

## CLI 快速参考

在仓库根目录用 POSIX shell 运行。示例在子 shell 中新建临时工单库。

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

执行 `node src/cli/factory-ctl.mjs --help --json` 查看命令。`mise --bot <id> --json` 查看路由和队列，`order show <id>` 查看历史。用 `stage start`、`submit`、`review`、`accept`、`resolve` 和 `merge` 登记进度。自动写入带上最新 `--revision` 和可重试的稳定 `--event-id`，遇到版本冲突先重读对账。

CLI 工单库优先级为 `RELAYPOD_STATE_FILE` → `ORCA_FACTORY_STATE_FILE` → `--state` → `--bot` → `~/.relaypod/state.json`。面板显式配置的路径优先于环境变量。本机文件库只适合单机可信进程协作。

## 许可与致谢

[MIT 许可](LICENSE) · Relaypod 贡献者。感谢 Lauren Tan 的 [Noodle](https://github.com/poteto/noodle/blob/main/LICENSE)（MIT）与 Orca 社区。详见 [v1.1.0 验收记录](docs/verification.md)。
