# 仕様検討: 実行モード (`readonly` / `no-exec`) と標準入力パイプ入力

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: modes-and-stdin-pipe
- **Related Issues**: issues/013-mode-types-flag-and-read-tool-metadata.md, issues/018-write-exec-metadata-and-registry-mode-enforcement.md, issues/020-required-tool-capability-and-loop-mode-guard.md, issues/024-renderer-mode-badge-and-cli-mode-wiring.md, issues/027-stdin-pipe-input-and-fail-closed-confirm.md

## 1. 調査メモ (spec-researcher)

### 対象コードパス
- `src/types.ts`: `TaktConfig`, `Tool`, `ToolDefinition`, `ConfirmHandler`, `LlmGenerateParams`, `TextPart`。
- `src/config.ts`: `loadConfig`, `assertApiKey`, `readFlagValue`, `DEFAULT_TOKEN_BUDGET` (`50000`), `DEFAULT_MAX_OUTPUT_CHARS` (`8000`)。
- `src/cli.ts`: `CliIo`, `runCli`, `formatHelpText`, `createTerminalLineReader`, `createConfirmHandler`, `handleSlashCommand`。
- `src/core/agent-loop.ts`: `AgentLoop`, `AgentLoopOptions`, `DEFAULT_SYSTEM_INSTRUCTION`, `AgentLoop.runTurn`, `AgentLoop.executeSingleCall`。
- `src/tools/index.ts`: `createDefaultTools`（`listFilesTool`, `readFileTool`, `writeFileTool`, `runCommandTool` を登録）。
- `src/tools/registry.ts`: `ToolRegistry` (`getDefinitions`, `get`, `execute`), `truncateOutput`。
- `src/tools/write-file.ts`: `writeFileTool`。
- `src/tools/run-command.ts`: `runCommandTool`。

### 既存契約と制約
- **ツール種別と `requiresConfirmation`**:
  - `Tool` (`src/types.ts`) は `definition`, `requiresConfirmation: boolean`, および `execute(args, ctx)` を定義している。カテゴリ／ケーパビリティフィールド（read vs write vs exec など）はない。
  - `createDefaultTools()` は 4 つのツールを公開している: `listFilesTool`, `readFileTool`, `writeFileTool` (`requiresConfirmation: true`), `runCommandTool` (`requiresConfirmation: true`)。
  - `AgentLoop.executeSingleCall` は `tool?.requiresConfirmation` を確認し、`this.registry.execute(...)` を呼ぶ前に `this.confirm(call.name, call.args)` を await する。
- **`ToolRegistry` の LLM への公開**:
  - `ToolRegistry.getDefinitions()` は登録済みすべてのツールの `ToolDefinition[]` を返し、`AgentLoop.runTurn` は毎ステップで `tools: this.registry.getDefinitions()` を渡す。
  - `ToolRegistry` も `AgentLoop` もモードによるツールフィルタリングを行っていない。ツールを除外すると LLM 宣言と `execute()` の双方から取り除かれる。
- **`CliIo` による DI**:
  - `CliIo` (`src/cli.ts`) は `env?`, `cwd?`, `stdout?`, `stderr?`, `confirm?`, `createLlmClient?`, `promptLine?` を注入する（注入される `stdin` ストリームや `stdinIsTTY` フラグはまだない）。
- **標準入力 / `readline` / 確認プロンプトの挙動**:
  - `src/cli.ts` は `process.stdin.isTTY` を確認していない。
  - `runCli` は `-p` モードを含め、`io?.promptLine` が省略されると無条件に `createTerminalLineReader()` をインスタンス化する。
  - stdin がパイプされて消費（EOF/クローズ）されると、`askLine` は `null` に解決されるため、対話確認はツールを拒否 (`false`) する。`-p` がなければ、パイプされた stdin が 1 行ずつ REPL ループに流し込まれてしまう。
- **`maxOutputChars` とトークン予算**:
  - `DEFAULT_TOKEN_BUDGET = 50000`, `DEFAULT_MAX_OUTPUT_CHARS = 8000`。
  - `truncateOutput(text, maxChars)`（先頭 60% + 末尾 25%）は現在ツール出力にのみ適用されており、ユーザープロンプトには適用されていない。
  - `AgentLoop.runTurn(userInput)` は `userInput` をサイズ制限なしでそのまま追加している。

### 確認されたギャップ／未確定事項
- **実行モードフラグ、設定フィールド、REPL `/mode` コマンドがない**: `TaktConfig`, `loadConfig`, `handleSlashCommand` のいずれも `readonly` / `no-exec` / `default` モードに対応していない。
- **粗いツール分類**: `Tool` に read / write / exec のケーパビリティを区別するメタデータがない（今後 `edit_file`, `grep` などが追加される上で重要）。
- **標準入力パイプの取り込みおよび TTY ハンドリングがない**: `runCli` は `!process.stdin.isTTY` の検出やパイプされた stdin のプロンプトコンテキストへの読み込みを行っておらず、`CliIo` にも `stdin` / `stdinIsTTY` テストフックがない。
- **パイプ入力のサイズ／トークンガードがない**: パイプされた標準入力コンテンツに対する文字数上限／トランケーション方針が存在しない。
- **フラグと起動エッジケース**: `git diff | takt`（`-p` なしのパイプ入力）vs `git diff | takt -p "..."` の挙動や、`-y` なしで stdin がパイプされた場合の変更系ツール確認の挙動が未規定である。

## 2. 仕様提案 (spec-ideator)

### 課題定義
現在 Takt は登録済みの全ツールを read/write/exec の区別なく無条件に公開しているため、ユーザーが安全な読み取り専用インスペクションを行ったり、セッション中のシェル実行をブロックしたりすることができない。さらに、`runCli` は対話型 TTY を前提としている（`promptLine` が省略されると無条件に `createTerminalLineReader()` がインスタンス化される）ため、`git diff | takt -p "要約して"` のようなパイプ入力が無視され、巨大または信頼できないペイロードに対する防御がなく、非 TTY の標準入力で確認プロンプトが発火するとハングしたりパイプ先の `stdout` を破損させたりするリスクがある。

### 推奨する最小提案

#### 1. 実行モードとツールケーパビリティの強制
- **契約 (`src/types.ts`)**: `ExecutionMode = 'default' | 'no-exec' | 'readonly'`, `ToolCapability = 'read' | 'write' | 'exec'`, `Tool.capability`（Issue 1 でオプショナルとして段階導入し、Issue 3 で必須に引き締める）, `TaktConfig.mode`（デフォルト `'default'`）。組み込みツール: `list_files`/`read_file` -> `'read'`, `write_file` -> `'write'`, `run_command` -> `'exec'`。
- **二重強制 (`src/tools/registry.ts`, `src/core/agent-loop.ts`)**:
  - `isCapabilityAllowed(capability, mode)`: `'default'` はすべて許可、`'no-exec'` は `'read' | 'write'` を許可、`'readonly'` は `'read'` のみ許可。
  - `ToolRegistry` にオプショナルな `mode: ExecutionMode = 'default'`, `getMode()`, `setMode()`, `isAllowed(tool)` を追加する。`getDefinitions()` は許可されたツール**のみ**を返し、`execute()` は不許可ツールを `{ ok: false, output: 'Error: Tool "<name>" ... is disabled in "<mode>" mode.' }` で拒否する。
  - `AgentLoop.executeSingleCall` は `confirm(...)` を呼ぶ前に `tool && this.registry.isAllowed(tool) && tool.requiresConfirmation` を確認する。
- **CLI フラグ (`src/config.ts`)**: `--mode <default|no-exec|readonly>` (`--mode=<value>`) を追加し、不正値時は明確なエラーで検証する。

#### 2. Issue 011 / 012 UI および REPL 統合 (`src/ui/renderer.ts`, `src/cli.ts`)
- **レンダラー**: `StartupBannerParams` に `mode?: ExecutionMode` を追加し（バナーと `/mode` ヒントに表示）、`formatPrompt(caps, mode)`（`'default'` では `takt> `、`'readonly'`/`'no-exec'` では `takt[<mode>]> ` を TTY で `styles.warn` 付き表示）を追加する。
- **CLI 配線**: `SLASH_COMMANDS` に `'/mode'` を登録する（Tab は `/mode` のみを補完し、サブ引数は補完しない）。`!input.startsWith(' ')` による先頭スペースリテラルエスケープと未知 `/...` ガードを保ったまま `handleSlashCommand` でコマンドと引数を分割する。`/mode` は現在のモードを表示し、`/mode <valid>` は `registry.setMode()` を呼び、不正な引数や余分な引数は LLM を呼ばずローカルエラーを出力する。

#### 3. ストリーム上限付き標準入力パイプ入力と非 TTY ハンドリング (`src/cli.ts`)
- **`CliIo` DI フック**: `StdinReadResult { text: string; bytesTruncated: boolean }`, `MAX_STDIN_READ_BYTES = 128 * 1024`, `DEFAULT_MAX_STDIN_CHARS = 16000`, `CliIo.stdinIsTTY?`, `CliIo.readStdin?(maxBytes)`。`!io?.promptLine && stdinIsTTY` の場合**のみ** `createTerminalLineReader()` をインスタンス化する。
- **ストリーム上限と Windows PowerShell BOM**: `readProcessStdin(maxBytes)` は `128 KiB` に達した時点で即座に読み込み／蓄積を停止する（巨大なパイプで OOM を起こさないようストリームを pause/destroy する）。空チェック・切り詰めの前に単一の先頭 UTF-8 BOM (`\uFEFF`) を除去し、`truncateOutput(text, 16000)` を適用してプライバシーに配慮した通知を `stderr` に出す（生の stdin は決してエコーしない）。
- **v1 ではパイプ入力に `-p` を必須とし、境界区切りを堅牢化**:
  - `!stdinIsTTY && (!config.prompt || config.prompt.trim() === '')` -> 即座に `stderr` へエラー (`Error: Piped stdin requires -p/--prompt ...`) を出して終了コード `1` で終了する。
  - 空でないパイプ入力 + `-p` -> 切り詰め済み stdin を呼び出しごとの `<stdin_data_<12-hex>>...</stdin_data_<12-hex>>` で囲み（埋め込まれた閉じタグをエスケープ）、明示的な信頼できないデータとしてのフレーミングを付与する。空または BOM のみの stdin では `config.prompt` をそのまま渡す。

#### 4. 明示的なセキュリティ不変条件
1. `--mode readonly` / `--mode no-exec` は**常に** `-y`/`--yes` (`autoApprove`) より優先される。不許可のツールは `confirm` を呼び出さずに拒否される。
2. 非 TTY のフェイルクローズ確認では、`stdout` 上の Issue 011/012 `formatConfirmCard` を抑止し（`-p` の `stdout` パイプ出力をクリーンに保つ）、対処可能な拒否メッセージのみを `stderr` に出力する。
3. 通知やエラーは決して生の stdin 内容をエコーしない。ワークスペースルート保護および `.env` ガードは一切変更しない。

### Non-Goals（スコープ外）
- v1 では `-p` なしの裸のパイプ入力 (`cat file | takt`) はサポートしない。
- `/mode` サブ引数のタブ補完、短縮フラグ `--readonly`/`--no-exec`、`TAKT_MODE` 環境変数は追加しない。
- `--max-stdin-chars`/`--max-stdin-bytes` フラグ、ツール単位の許可リスト、OS サンドボックス化、`/dev/tty` フォールバック、モード別のシステムプロンプト書き換えは行わない。

### トレードオフ
- `Tool.capability` の二段階ロールアウト（Issue 1 でオプショナル -> Issue 3 で必須）により、すべての Issue を `<= 5` ファイルかつ独立してコンパイル可能な状態に保てる。
- パイプされた標準入力で `-p` を必須とすることで、信頼できないログがトップレベル指示へ昇格してしまうのを防げる。
- `128 KiB` のストリーム上限と `16000` 文字の `truncateOutput` により、RAM と LLM トークン（最大約 4k トークン）の両方に上限を設けられる。

### 大まかな Issue 分割（独立してコンパイル可能な 5 Issues、各 Issue <= 5 ファイル）
1. **Issue 1 — モード型、`--mode` フラグ、および読み取りツールメタデータ**（5 ファイル: `src/types.ts`, `src/config.ts`, `src/tools/list-files.ts`, `src/tools/read-file.ts`, `tests/config.test.ts`）。
2. **Issue 2 — 書き込み／実行メタデータおよび `ToolRegistry` 二重モード強制**（4 ファイル: `src/tools/write-file.ts`, `src/tools/run-command.ts`, `src/tools/registry.ts`, `tests/tools.test.ts`）。
3. **Issue 3 — `Tool.capability` の必須化および `AgentLoop` モード優先ガード**（3 ファイル: `src/types.ts`, `src/core/agent-loop.ts`, `tests/agent-loop.test.ts`）。
4. **Issue 4 — レンダラーのモードバッジおよび CLI `--mode` / REPL `/mode` 配線**（4 ファイル、Issues 1–3 & 012 に依存: `src/ui/renderer.ts`, `src/cli.ts`, `tests/ui.test.ts`, `tests/cli.test.ts`）。
5. **Issue 5 — ストリーム上限付き標準入力パイプ入力、堅牢化フレーミング、および非 TTY フェイルクローズ確認**（3 ファイル、Issue 4 に依存: `src/cli.ts`, `tests/cli.test.ts`, `README.md`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
実行モードとパイプ標準入力の両方とも妥当だが、Section 2 にはストリーム DoS、プロンプトインジェクション、Issue 011/012 統合、および Issue サイズ (`> 5` ファイル) のギャップがある。

- **必要性・スコープの確認**:
  - 任意のパイプデータをトップレベル指示へ昇格させてしまうのを防ぐため、v1 では `-p` なしの裸のパイプ入力を削除すること（stdin がパイプされた場合は `-p` を必須にする）を検討すること。
  - Issues 011 & 012 と明示的に統合すること: `SLASH_COMMANDS` に `'/mode'` を登録し、未知 `/...` ガードや先頭スペースエスケープを壊さずにコマンド＋引数をパースし、`src/ui/renderer.ts` でバナー／プロンプトの `mode` バッジを描画し、非 TTY フェイルクローズモードでは `stdout` の確認カードを抑止すること。
  - すべての Issue が `<= 5` 対象ファイルかつ独立してコンパイル可能になるよう Issue を再分割すること（分割途中で `tests/*.test.ts` のモック `Tool` リテラルが壊れないようにする）。
- **セキュリティ・トークン経済性への影響**:
  - **Blocker — `readStdin` におけるストリームメモリ DoS**: ハードなストリーミングバイト上限（例: `MAX_STDIN_READ_BYTES = 128 * 1024`）を強制し、到達時点で読み込みを停止し、Windows PowerShell 5.1 向けに単一の先頭 UTF-8 BOM (`\uFEFF`) を除去した上で `truncateOutput(..., 16000)` を適用し、`stderr` に通知を出すこと（生の stdin は決してエコーしない）。
  - **Blocker — デリミタブレイクアウト／プロンプトインジェクション**: 静的な `<stdin>...</stdin>` をナンス区切りタグ（またはタグエスケープ）+ 信頼できないデータフレーミングに置き換えること。stdin がパイプされた場合は `-p` を必須とすること。
  - **必須の不変条件**: `--mode readonly` / `--mode no-exec` は**必ず** `-y`/`--yes` (`autoApprove`) より優先されなければならない (MUST)。
- **簡素化の提案**:
  - stdin がパイプされた場合は `-p` を必須とする、`readStdin` の上限を `128 KiB` にする、ナンス／エスケープ付きで信頼できないデータフレーミングを追加する、`<= 5` ファイルの Issue に再分割する。

### Pass 2 — Verdict: APPROVE
Pass 1 のすべてのブロッカーおよび統合ギャップがクリーンかつ最小限に解消されている。人間の Go/No-Go 判断に進める状態である。
- v1 で `-p` なしの裸のパイプ入力を削除したことで、`git diff | takt -p "..."` を維持しつつスコープと信頼境界の曖昧さを排除できている。
- Issue 011 / 012 との統合が明確であり（`StartupBannerParams.mode?`, `formatPrompt(caps, mode)`, `SLASH_COMMANDS` 内の `'/mode'`, 先頭スペースエスケープ, `stdout` を汚さない非 TTY フェイルクローズ確認）、5-Issue 分割によってすべての Issue が `<= 5` ファイルかつ独立してコンパイル可能になっている。
- `128 KiB` のストリーミング読み込み上限 + 単一先頭 UTF-8 BOM (`\uFEFF`) 除去 + `16000` 文字の `truncateOutput`、閉じタグエスケープ付きナンス `<stdin_data_...>` デリミタ、および `-y`/`--yes` に対する `--mode` 優先のすべてが明確に規定されている。

## 4. 人間による判断 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` Pass 2 の `APPROVE` 後、ユーザーが全 5 件の仕様を承認 (`Go`) したため。
- **昇格された成果物**:
  - `issues/013-mode-types-flag-and-read-tool-metadata.md`
  - `issues/018-write-exec-metadata-and-registry-mode-enforcement.md`
  - `issues/020-required-tool-capability-and-loop-mode-guard.md`
  - `issues/024-renderer-mode-badge-and-cli-mode-wiring.md`
  - `issues/027-stdin-pipe-input-and-fail-closed-confirm.md`
