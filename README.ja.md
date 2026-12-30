[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

<h1 align="center"><img src="docs/brand-logo-color.svg" width="52" alt=""> Relaypod</h1>

<p align="center">
  <img alt="v1.1.0" src="https://img.shields.io/badge/version-v1.1.0-e96813">
  <a href="https://onorca.dev/plugins/jdbsh-ai/orca-relaypod"><img alt="Orca コミュニティプラグインで Relaypod を見る" src="https://img.shields.io/badge/Orca-Community_Plugins-253450"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/MIT-License-137966"></a>
  <img alt="Node 24 Zero-Dep" src="https://img.shields.io/badge/Node_24-Zero--Dep-416345">
</p>

![5 つの役割で計画から実装、差し戻し、同じ作業ツリーでの修正、同一 SHA の検収までを進める流れ](docs/workflow-demo.gif)

**最初の依頼から、承認したコミットのマージまで。** Relaypod は、Orca の Bot、作業を担当する Worker、各タスクの Git Worktree をサイドバーにまとめます。担当ごとのカードを開くと、該当するスレッドに移動したり、差し戻しの理由を確認したりできます。

## v1.1.0 の新機能

- **タブをすぐに切り替え。** 更新中も上部のタブバーが残るため、データの読み込み中でも最初のクリックでタブが切り替わります。
- **障害に応じた復旧。** 一時的な停止は、既定で各段階に 1 回、同じ Worktree で再試行します。差し戻し回数に含めるのはレビューと検収の結果だけです。認証情報の不足、設定エラー、原因不明の障害は「要確認」に移し、重要度の低いタイムアウトは警告として記録します。
- **並列数の上限。** 設定で並列ワーカー数（1～6、既定 2）と自動再試行回数（0～3、既定 1、0 で無効）を変更できます。Map に使用状況を表示し、`mise --json` で上限、使用数、空き数を確認できます。実行中のタスクは引き継ぎ中も 1 枠を確保します。
- **実行中の指示。** Map で稼働中の Bot ワーカーを開き、指示を入力します。Enter で送信、Esc で閉じます。送信前に割り当て先とペアリング済みホストを再確認し、元のスレッドを維持します。
- **台帳の照合。** ローカルの Worktree が見つからない場合や、ワーカーが結果を返さずに停止した場合は Loop に表示します。状況を確認して「要確認」に移すか「計画待ち」に戻します。リセットしても履歴は残ります。`reconcile --json` はローカルの台帳とホストの一覧を読み取るだけです。リモート Bot は引き続きネイティブの Item を使用します。

v1 の台帳には新しい既定値を適用します。更新後は各ワークフロー Bot のスケジューラ手順を同期してください。スケジューラは `stage fail` の提案に従って復旧し、代替、レビュー、検収の割り当てを `stage bind` で記録します。

## 名前の由来

**Relay** は、5 つの役割の間でタスクを引き継ぐことを表します。スケジューラが作業を割り当て、プランナーが検収条件を定め、開発担当が実装します。独立したレビュアーが変更を調べ、検収担当が要件を満たしたか確認します。候補ができた時点から、各判定をそのコミットの SHA にひも付けます。

**Pod** は、シャチの群れを指す英語 *a pod of orcas* に由来します。Orca のサイドバーにある **Relay Pod** は、複数のモデルで動くエージェント、分離した作業ツリー、人による承認を一か所にまとめた小さな作業スペースです。

## Noodle の設計を Orca のワークフローに取り入れる

スケジューリングの設計は、Lauren Tan 氏の [**poteto/noodle**](https://github.com/poteto/noodle) に着想を得ています。Relaypod は [MIT ライセンス](LICENSE) で公開する独立したプラグインです。Node 24 でソースを直接実行するため、ビルドも npm パッケージも不要です。Noodle をインストールしたり起動したりする必要もありません。

| Noodle の考え方 | Orca での使い方 |
| --- | --- |
| **Mise** で利用可能な機能を把握 | Bot がモデル一覧を確認し、担当ごとにモデルを使い分けます。開発とレビューでは難易度 `easy / medium / hard` をモデルが対応する推論強度に変換します。結果が null なら `--effort` を省略します。 |
| **Order** で工程を管理 | Bot のチャット、サイドバーのタスク作成、GitHub イベントから依頼を受け付けます。Bot はタスクごとに専用の Git Worktree を 1 つ割り当て、候補コミットを追跡します。 |
| **Mode** で自動化の範囲を選択 | 半自動では指示を待ち、全自動では許可された範囲で作業を進めます。マージ方針は個別に設定し、キューの先頭から 1 件ずつ処理します。 |
| **Review** で差し戻しと再試行を管理 | 読み取り専用の別の Worker に、要件、基準となるコミット、候補だけを渡します。開発担当の結論を伝えず、別のモデルでブラインドレビューができます。修正は元の Worktree で行います。 |

### 人の判断が必要なとき

既定では、差し戻しが 3 回続くと自動処理が止まり、**要確認（Needs you）** に移ります。上限は 1〜10 回で設定できます。回数をリセットしても、修正後のコミットには再度レビューと検収が必要です。`auth`、`billing`、`migration`、`migrations`、`high-risk` のタグが付いた変更には必ず人の承認が必要です。

マージの直前に Bot が実際の PR、CI、コミット ID 全体を照合します。キューの先頭で **`HEAD === approvedSha === reviewedSha === candidateSha`** が成立することが条件です。候補が変わればレビューと検収をやり直します。マージはリポジトリの手順に従って行い、CLI には確認済みの結果を記録します。

## サイドバーでできること

- **マップ（Map）** には、役割に応じた道具を持つ 5 体のロボットが並びます。作業中のロボットはアニメーションで状態を示し、OS の視差効果を減らす設定にも対応します。カードを開いてスレッドに移動したり、既存の Worktree を追跡対象にしたりできます。
- **マージのヒートマップ** は直近 7 日間から始まります。カードや右上の期間表示をクリックするか、Enter キーまたはスペースキーで **7 日 → 30 日 → 全期間 → 今日** と切り替えます。更新後も選択は維持されます。今日は 4 時間ずつの 6 区分、30 日は 1 日 1 マス、全期間は 12 区分です。表示期間内の最大件数に合わせて色が変わります。マスにポインターを合わせると期間と件数がわかります。
- **ループ（Loop）** は工程別にタスクを整理し、判断待ちの項目を先頭に表示します。連携済みの **Needs you** カードはデスクトップとスマートフォンの Orca で双方向に同期します。Bot は起動時に回答を照合し、最初に記録された回答を採用します。
- **設定（Config）** では、スケジューラは接続先 Bot のモデルを使い、ほかの 4 役には個別にモデルを指定できます。推論強度は計画と検収では固定し、開発とレビューでは難易度別に設定します。
- **言語とテーマ** は Orca に合わせて切り替わります。パネル、ステータスバー、通知は English、简体中文、日本語に対応し、その他の言語では英語を表示します。ライトとダークの両方に対応しています。

### 画面例

模擬ホストで実際の HTML パネルにデモデータを表示したものです。画像をクリックすると拡大できます。

| Map · ダーク | Map · ライト | Loop · ダーク | Loop · ライト |
| --- | --- | --- | --- |
| [![Map · ダーク](docs/map.png)](docs/map.png) | [![Map · ライト](docs/map-light.png)](docs/map-light.png) | [![Loop · ダーク](docs/loop.png)](docs/loop.png) | [![Loop · ライト](docs/loop-light.png)](docs/loop-light.png) |

## インストールと最初のタスク

**Orca 1.4.291 以降** と **Node 24** を用意し、[Orca コミュニティプラグインの Relaypod ページ](https://onorca.dev/plugins/jdbsh-ai/orca-relaypod)を開きます。

次のリンクをブラウザのアドレスバーに貼り付けて Enter キーを押すと、Orca デスクトップアプリで Relaypod が開きます。

`orca://plugins/jdbsh-ai.relaypod?catalog=community`

CLI で GitHub からインストールすることもできます。

```sh
orca plugin install https://github.com/jdbsh-AI/Orca-Relaypod
```

信頼済み Worker は OS のユーザー権限で動作します。配布元と要求される権限を確認し、Orca の案内に従って承認してください。ローカルで開発する場合は、リポジトリのルートで次のコマンドを実行します。

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin dev load .
```

1. 右サイドバーで **Relaypod** を開き、「デモを読み込む」を選びます。ループでタスクの差し戻しを試してみてください。デモはメモリ内で完結します。実際の Bot を接続する前にデモを終了します。
2. ローカルの Bot を選びます。初めて使う場合は、PR を手動でマージする「半自動で開始」がおすすめです。「全自動で運用」では条件を満たす変更を自動でマージできます。「パイプラインを適用」を選ぶと、Bot 専用の台帳を接続し、[スケジューラ Skill](skills/relaypod-scheduler/SKILL.md) を導入または更新して、起動ルールを作成または再利用します。`SOUL.md` と `MEMORY.md` は変更しません。状況の確認だけなら「閲覧のみ」を選べます。
3. 台帳、Skill、起動ルール、Webhook の 4 項目を確認します。Bot の起動ルールから URL をコピーし、設定画面で OS のキーリングに保存します。「接続テスト」は実際に POST を送信し、Bot が起動することがあります。Git の初期状態のチェックでは、ローカルリポジトリを読み取るだけです。
4. Bot を切り替えると、接続済みなら専用のボード、未接続なら設定案内が開きます。プレビュー中の操作は案内に表示された元の Bot が対象です。通常のワークスペースでは現在のボードを維持します。
5. ワークフローモードの Bot に Orca で GitHub を接続し、「GitHub 自動割り当て」を有効にします。`owner/repo` と新規 Issue または PR を選び、必要に応じて作成者を限定します。保存すると専用ルールを作成または更新します。無効にするにはチェックを外して保存します。外部から届く本文はデータとして扱い、操作の許可には使いません。

### ペアリング済みのリモートホストを操作する

Relaypod のインストールは操作側のマシンだけで済みます。ペアリング済みの Bot を選び、「リモート設定を適用」をクリックします。Orca の `--environment` で問い合わせ先を指定し、起動ルールに[リモート用の手順](skills/relaypod-remote-scheduler/SKILL.md)を組み込みます。リモート側にプラグインや CLI ファイルをコピーする必要はありません。

リモート Bot の Webhook は手元に保存します。タスク作成や回答は、Orca の **Bot Items** で確認できるまで同期待ちになります。送信に失敗したらカードから再試行できます。高リスクのマージには、該当する SHA を指定したネイティブ Item での承認が必要です。リモート側の集計には、完了日時が有効な Done 項目も含まれるため、Git のマージ件数と異なる場合があります。

## アーキテクチャとディレクトリ

```text
Orca HTML panel ↔ worker.ts ↔ src/core/ ↔ state.json ↔ src/cli/factory-ctl.mjs
                      ↕                                       ↕
              Orca API + CLI                             Bot / Workers
                      ↕
             Paired Bot Items
```

| パス | 役割 |
| --- | --- |
| `orca-plugin.json`、`worker.ts` | マニフェスト v2、コマンド、パネル RPC、通知、ステータス表示 |
| `panel/`、`src/i18n.ts` | HTML、ロボットの SVG、スタイル、翻訳辞書 |
| `src/bridge.ts`、`src/bootstrap.ts` | ローカル CLI、Webhook、Skill の導入と準備状況の確認 |
| `src/remote-host.ts`、`src/remote-ledger.ts` | ペアリング先への照会、Item の表示、同期待ちの回答 |
| `src/core/`、`src/cli/` | モデル選択、状態遷移、リビジョンを照合するアトミックな書き込み、JSON CLI |
| `skills/`、`test/`、`worker.test.tsx`、`scripts/` | Bot の手順、Node と Worker のテスト、ブラウザでの動作確認 |

## CLI クイックリファレンス

リポジトリのルートで POSIX シェルを使って実行します。次の例ではサブシェル内で一時的な台帳を作成します。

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

コマンド一覧は `node src/cli/factory-ctl.mjs --help --json` で確認できます。`mise --bot <id> --json` で振り分けとキューを、`order show <id>` で履歴を確認します。進捗の記録には `stage start`、`submit`、`review`、`accept`、`resolve`、`merge` を使います。自動更新時には最新の `--revision` と再試行時も変わらない `--event-id` を渡し、競合時は台帳を読み直します。

CLI が台帳を選ぶ優先順位は `RELAYPOD_STATE_FILE` → `ORCA_FACTORY_STATE_FILE` → `--state` → `--bot` → `~/.relaypod/state.json` です。パネルでは明示したパスが環境変数より優先されます。ローカル台帳は同一マシンの信頼できるプロセス間で使用してください。

## ライセンスと謝辞

[MIT ライセンス](LICENSE) · Relaypod コントリビューター。Lauren Tan 氏の [Noodle](https://github.com/poteto/noodle/blob/main/LICENSE)（MIT）と Orca コミュニティに感謝します。[v1.1.0 の検証結果](docs/verification.md)もご覧ください。
