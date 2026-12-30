# 仕様検討: プロンプトプリセットと共有エージェントコンテキスト (`AGENTS.md` / `~/.agents/` スキル)

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: presets-and-shared-skills
- **Related Issues**: issues/014-containment-helper-and-context-discovery.md, issues/019-presets-prompt-composer-and-load-skill-tool.md, issues/029-cli-context-presets-and-skills-wiring.md

## 1. 調査メモ (spec-researcher)

### 影響を受けるコードパス
- `src/core/agent-loop.ts`:
  - `DEFAULT_SYSTEM_INSTRUCTION` (`< 250 tokens`、329 文字)。
  - `AgentLoopOptions` は任意の `systemInstruction?: string` を公開している。`AgentLoop` は `private readonly systemInstruction` を保持し、`runTurn()` 内のすべての `llm.generate()` 呼び出しでこれを送信する。
- `src/config.ts`:
  - `loadConfig(argv, env = process.env, cwd = process.cwd()): TaktConfig` は CLI フラグ > `env` > `<workspaceRoot>/.env` > デフォルトの優先順位で解決する。未知のフラグや位置引数がある場合は例外を投げる。
- `src/types.ts`:
  - `TaktConfig`、`LlmGenerateParams`、`ToolContext` (`workspaceRoot`)。
- `src/cli.ts`:
  - `runCli(argv, io?: CliIo)` は `systemInstruction` を渡さずに `AgentLoop` を構築する。`CliIo` には `homeDir` やコンテキストローダーのオーバーライドがない。`handleSlashCommand` は `/help`、`/usage`、`/clear`、`/exit`、`/quit` を処理する。
- `src/tools/workspace-path.ts`:
  - `resolveWorkspacePath(workspaceRoot, targetPath)` は `workspaceRoot` 内部への厳格な字句チェックおよび `fs.realpathSync` による閉じ込め（containment）を強制する。
  - `isProtectedEnvFile(filePath)` は `.env` および `.env.*`（`.env.example`、`.env.sample` を除く）をブロックする。
- `AGENTS.md` および `.agents/skills/`:
  - `AGENTS.md`（37 行）は、アーキテクチャマップ、コマンド、ルール、およびオンデマンドスキル一覧を含むプレーンな Markdown である。
  - `.agents/skills/` には 6 つのスキルディレクトリ（`code-reviewer`、`issue-planner`、`issue-worker`、`session-handoff`、`spec-pipeline`、`takt-architecture`）があり、それぞれ YAML frontmatter（`name:` と `description:`）で始まる `SKILL.md` を持つ。

### 既存の契約と制約
- **システムプロンプトのトークン設計方針**: `DEFAULT_SYSTEM_INSTRUCTION` は `< 250 tokens` に抑えられており、デフォルト `tokenBudget` である `50000` の範囲内で各ステップごとに送信される。常時ロードされる大きなコンテキストは、ステップあたりのプロンプトトークン数を倍増させる。
- **ワークスペースルート境界のセキュリティと `$HOME/.agents/`**: ツール実行（`read_file` など）は `resolveWorkspacePath` によって `workspaceRoot` 内に厳格に制限されている。Takt が専用の読み取り専用メカニズムを通じてスキルを明示的に読み込んで公開するか、任意のパスに対する `resolveWorkspacePath` を弱めることなく選択したスキル内容を安全に注入しない限り、LLM は `$HOME/.agents/...` に対して `read_file` を呼び出せない。
- **`.env` とシークレットの分離**: コンテキストおよびスキル検出は、決して `.env` ファイルを読み込んだり、環境変数のシークレットをプロンプトやログに漏洩させたりしてはならない。
- **Windows パスと `$HOME` の扱い**: 現在 `src/` には `os.homedir()` / `HOME` / `USERPROFILE` の解決処理がない。Windows では `HOME` が未設定である一方、`USERPROFILE` / `os.homedir()` が設定されていることが多い。
- **DI によるテスト容易性と厳格な TS/ESM**: ホームおよびワークスペースのファイルシステム参照は、ネットワーク通信ゼロで決定論的な Vitest 実行を行うため、（`env` / `homeDir` 経由で）注入可能（injectable）である必要がある。

### 確認済みのギャップ / 不明点
- **プリセットおよびコンテキスト配線が未実装**: `TaktConfig`、`loadConfig`、`runCli` には、プロンプトプリセットを選択したり、`AGENTS.md` や `SKILL.md` ファイルを検出・注入したりする仕組みがない。
- **`AgentLoop` 内の `systemInstruction` が不変**: `AgentLoop.systemInstruction` は `private readonly` であるため、セッション途中でのプリセットやスキルの有効化は現在サポートされていない。
- **frontmatter / スキルパーサーが未実装**: `src/` には YAML frontmatter パーサー（`name`、`description`）や `.agents/skills/` スキャナーが存在しない。
- **未決定の設計課題**:
  1. オンデマンドのスキル読み込み vs 本文全体の注入 — および `read_file` のワークスペースルート閉じ込めを緩和せずに、エージェントがグローバルな `$HOME/.agents/skills/<name>/SKILL.md` を安全に読み込む方法。
  2. 組み込みプリセット、ワークスペース `AGENTS.md`、グローバル `$HOME/.agents/AGENTS.md`（またはルール）、およびスキル `name` 衝突時（ワークスペースがグローバルを上書き）の優先順位・マージ規則。
  3. クロスプラットフォームな `$HOME` 解決（`HOME` / `USERPROFILE` / `os.homedir()`）とテスト容易性。
  4. Takt の低トークン予算を維持するため、注入される `AGENTS.md` およびスキルカタログに対する厳格な文字数 / トークン数上限。

## 2. 仕様提案 (spec-ideator)

### 2.1 問題設定
Takt は現在、すべてのターンで単一のハードコードされた `DEFAULT_SYSTEM_INSTRUCTION` を送信しており、タスク特化型のプロンプトプリセットを選択したり、ワークスペースや `$HOME/.agents/` から共有の `AGENTS.md` / `.agents/skills/` コンテキストを検出・利用したりする仕組みがない。プリセットや共有コンテキストを安易に追加すると（例: `SKILL.md` 本文のインライン展開、信頼できないリポジトリによる組み込みプロンプトの上書き許可、`read_file` のワークスペースルート境界の緩和など）、ステップあたりのトークンコストが増大し、ワークスペースのセキュリティ境界が弱体化する。

### 2.2 推奨される最小限の提案
新規のランタイム依存関係ゼロ、かつ `AgentLoop` への変更ゼロで、厳格な上限付きのオンデマンド設計を採用する:

#### 1. 共通の閉じ込めヘルパーと検出 (`src/tools/workspace-path.ts`, `src/context/discovery.ts`)
- `src/tools/workspace-path.ts` に `resolveContainedPath(rootDir, targetPath)` を抽出・エクスポートする（`resolveWorkspacePath` で再利用する）。
- 注入可能な `resolveHomeDir(env, explicitHomeDir?)`（テストの完全分離のため `explicitHomeDir === ''` の場合は `undefined`、それ以外は `env.HOME || env.USERPROFILE || safeOsHomedir()`）。
- シンボリックリンク、`.env`、およびバイトサイズポリシー（`MAX_CONTEXT_FILE_BYTES = 64 KiB`、`stat.isFile()`、`!isProtectedEnvFile`）:
  - ワークスペースファイル（`<workspaceRoot>/AGENTS.md`、`<workspaceRoot>/.agents/skills/<dir>/SKILL.md`）: 厳格な `resolveContainedPath(workspaceRoot, filePath)`。
  - グローバルファイル（`<homeDir>/.agents/AGENTS.md`、`<homeDir>/.agents/presets/<name>.md`、`<homeDir>/.agents/skills/<dir>/SKILL.md`）: `resolveContainedPath(homeDir, filePath)`（`<homeDir>` 外への脱出をブロックしつつ、`<homeDir>` 内部のユーザー dotfiles シンボリックリンクを許可する）。
- 依存関係ゼロの frontmatter パーサーにより、単一行の `key: value`（クォート除去）**および** インデントされた継続行による YAML ブロックスカラー（`>`、`>-`、`|`、`|-`）をサポートし（約 15 LOC）、Takt 自身の `.agents/skills/*/SKILL.md` 全 6 件（`description: >-`）をすべてクリーンにパースできるようにする。スキル `name` の衝突時はワークスペース側がグローバル側を上書きする。`AGENTS.md` は `fs.realpathSync` により重複排除する。

#### 2. プロンプトプリセットと上限付きプロンプト構成器 (`src/context/prompt.ts`)
- **プリセット（v1 — 信頼されたユーザースコープのみ）**: 組み込みの予約済みプリセット（`default`、`review`、`explain`）＋ グローバル `<homeDir>/.agents/presets/<name>.md`（組み込み名はシャドウイング不可。v1 ではワークスペースプリセットなし）。
- **厳格な文字数上限**: プリセット `<= 1,500`、グローバル `AGENTS.md` `<= 1,500`、ワークスペース `AGENTS.md` `<= 2,500`、コンパクトなスキルカタログ `<= 1,000`（`- <name>: <description <= 120 chars>` ＋ 1 行の `load_skill(name)` ヒント）、**合計のハード上限 `<= 6,000` 文字**（最大約 1,500 トークン）。切り詰め時は `\n[truncated]` 通知を付与する。
- **明示的な信頼境界**: 注入する `AGENTS.md` セクションを `<global_context>` / `<workspace_context>` デリミタで囲み、プロジェクトやスキルのコンテキストがコア安全性やワークスペースルールを上書きできない旨を明記する。

#### 3. 読み取り専用・単一引数の `load_skill` ツール (`src/tools/load-skill.ts`)
- `read_file` は引き続き 100% `workspaceRoot` にロックされたままとする。
- `createLoadSkillTool(skills)`（`requiresConfirmation: false`、`skills.size > 0 && !config.noContext` の場合のみ登録）: 単一の必須引数 `name: string` を受け取り、検出済み `skills` マップから厳密に検索する。閉じ込め、`!isProtectedEnvFile`、`isFile()`、`<= 64 KiB` を再検証し、出力を `<skill name="...">...</skill>` でラップする。`ToolRegistry` の `maxOutputChars` によって上限が強制される。

#### 4. 設定・CLI・REPL の配線 (`src/types.ts`, `src/config.ts`, `src/cli.ts`)
- `AgentLoop` は変更せず維持する（構成された `systemInstruction` を `AgentLoopOptions.systemInstruction` 経由で渡す）。
- `TaktConfig`: `preset: string`（`--preset`、`TAKT_PRESET`、デフォルト `'default'`）および `noContext: boolean`（`--no-context`、デフォルト `false`）。未知のプリセットが指定された場合は LLM 呼び出し前に終了コード `1` で終了する。
- `CliIo.homeDir?`。有効なプリセットと読み込まれたコンテキストソースを表示する 1 行の起動通知（`--no-context` を尊重）。読み取り専用の `/skills` REPL コマンド（Issue 012 と合わせて `SLASH_COMMANDS` に登録）。

### 2.3 Non-Goals
- v1 では完全な YAML パーサーや外部依存関係を導入しない。ワークスペースのカスタムプリセットや組み込みプリセットのシャドウイングもサポートしない。
- v1 ではセッション途中の `/preset` 切り替えや `AgentLoop` の可変性を導入しない。
- v1 では `load_skill` の `reference` ファイル引数や、`/skill <name>` によるシステムプロンプトへの常駐注入を行わない。
- 再帰的なモノレポ `AGENTS.md` スキャン、プリセットのテンプレート展開 / モデル上書き、ファイル監視、`$HOME/.agents/` への書き込み / 実行アクセスは行わない。

### 2.4 トレードオフ
- オンデマンドの `load_skill(name)` は使用時に 1 ツールステップを消費するが、静的なシステム指示を `<= 6,000` 文字に抑えられる。
- 起動時限定の `--preset` により v1 での `AgentLoop` 変更を回避でき、ワークスペースプリセットを無効化することでリポジトリによるプロンプトハイジャックを防げる。
- `homeDir` 閉じ込めにより、`<homeDir>` 外への脱出や `.env*` をブロックしつつ、`<homeDir>` 内部の dotfiles シンボリックリンクを許容できる。

### 2.5 大まかな Issue 分割 (3 Issues、各 Issue <= 5 対象ファイル)
1. **Issue 1 — 共通の閉じ込めヘルパーとエージェントコンテキスト検出**（4 ファイル: `src/tools/workspace-path.ts`, `src/context/discovery.ts`, `tests/workspace-path.test.ts`, `tests/context-discovery.test.ts`）。
2. **Issue 2 — プロンプトプリセット、上限付きプロンプト構成器、および `load_skill` ツール**（5 ファイル: `src/context/prompt.ts`, `src/tools/load-skill.ts`, `src/tools/index.ts`, `tests/context-prompt.test.ts`, `tests/load-skill.test.ts`）。
3. **Issue 3 — CLI と REPL の統合 (`--preset`, `--no-context`, `/skills`, 起動通知)**（5 ファイル: `src/types.ts`, `src/config.ts`, `src/cli.ts`, `tests/config.test.ts`, `tests/cli.test.ts`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
中核となるニーズは妥当だが、Section 2 には Takt 自身の `SKILL.md` frontmatter に関するブロッカー、過大な静的プロンプト上限、信頼できないワークスペースによるプロンプトハイジャックのリスク、および不要なスコープが含まれている。

- **必要性・スコープの確認**:
  - **ブロッカー**: フラットな frontmatter パーサーが YAML ブロックスカラー（`>-` / `|`）を拒否するため、Takt 自身の `.agents/skills/*/SKILL.md` 全 6 ファイル（`description: >-`）が壊れる。
  - `src/context/presets.ts` と `src/context/prompt-builder.ts` を `src/context/prompt.ts` に統合する。セッション途中の `/preset` 切り替えを延期し（`AgentLoop` を無変更に保つ）、**4 Issues -> 3 Issues**（各 Issue `<= 5` ファイル）に集約する。
  - `load_skill(..., reference?)` は延期するか、`<skillDir>/references` ＋ `.md` ＋ 通常ファイル ＋ サイズ上限に厳格にスコープ制限する。
- **セキュリティ・トークン経済への影響**:
  - **High — トークン予算の超過リスク**: 最悪ケース `16,000` 文字（約 4,000 トークン × 10 ステップ ＝ 50,000 予算のうち約 40,000）は大きすぎる。合計 `<= 6,000` 文字に引き締める（例: プリセット `1,500`、グローバル `AGENTS.md` `1,500`、ワークスペース `AGENTS.md` `2,500`、スキルカタログ `1,000`）。
  - **High — 信頼できないワークスペースからのプロンプトインジェクション**: ワークスペースプリセットによる組み込みプリセット（`default`/`review`/`explain`）のシャドウイングを禁止する — あるいは v1 ではカスタムプリセットを `<homeDir>/.agents/presets/` のみに制限する。ワークスペース `AGENTS.md` および `load_skill` の内容を明示的な低信頼境界デリミタで囲む。有効なプリセットと読み込まれたコンテキストソースを示す 1 行の起動通知を表示する。
  - **Medium — `$HOME/.agents/` シンボリックリンクポリシー**: ワークスペースファイルに対して厳格な `workspaceRoot` 閉じ込めを維持し、すべての箇所で `isProtectedEnvFile` ＋ 通常ファイルチェックを強制した上で、グローバルについては `<homeDir>` 内のシンボリックリンクを許可する（dotfiles リポジトリ対応）、またはスキップ時に明示的に警告する。
- **簡素化の提案**:
  - YAML ブロックスカラー（`>`、`>-`、`|`、`|-`）向けの約 15 LOC のインデント継続行パースを追加する。総プロンプト上限を `<= 6,000` 文字に絞る。ワークスペースの信頼境界と可視性を強化する。3 Issues（各 `<= 5` ファイル）に統合する。

### Pass 2 — Verdict: APPROVE
Pass 1 のブロッカーおよびスコープの懸念はすべてクリーンに解消された。本仕様は最小限かつ安全であり、トークン上限も適切に抑えられており、人間の Go/No-Go 判断に進める状態である。
- frontmatter パーサーは単一行（クォート除去）および YAML ブロックスカラー（`>`、`>-`、`|`、`|-`）の両方をサポートし、外部依存関係ゼロで `.agents/skills/*/SKILL.md` 全 6 ファイルをカバーしている。
- スコープは `src/context/` 配下の 2 モジュール（`discovery.ts`、`prompt.ts`）、`AgentLoop` 変更ゼロ、単一引数の `load_skill(name)`、および 3 Issues（各 `<= 5` ファイル）にクリーンに縮小された。
- 静的プロンプトは合計 `<= 6,000` 文字（約 1,500 トークン）に制限され、組み込みプリセットは予約され、v1 ではワークスペースプリセットが除外され、低信頼境界デリミタ ＋ 1 行起動通知が備わり、一貫した閉じ込め（`workspaceRoot` vs `homeDir`、`stat.isFile()`、`!isProtectedEnvFile`）が適用されている。
- **Issues への引き継ぎ事項**: パス解決前にカスタムプリセット名およびパースされたスキル `name` 値を `/^[a-zA-Z0-9._-]+$/` で検証し、`load_skill` での読み込み前に `stat.size <= 64 KiB` をチェックすること。

## 4. 人間による決定 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` の Pass 2 `APPROVE` 後、ユーザーが全 5 件の仕様を承認（`Go`）した。
- **Promoted Artifacts**:
  - `issues/014-containment-helper-and-context-discovery.md`
  - `issues/019-presets-prompt-composer-and-load-skill-tool.md`
  - `issues/029-cli-context-presets-and-skills-wiring.md`
