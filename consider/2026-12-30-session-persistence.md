# Spec Exploration: セッション永続化・再開・エクスポート（`/save` / `--resume`）

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: session-persistence
- **Related Issues**: issues/049-session-store-and-restore-history.md, issues/050-resume-config-and-gitignore.md, issues/051-cli-save-load-and-resume.md

## 1. Research Notes (spec-researcher)

### 影響を受けるコードパス
- `src/types.ts`: `ConversationMessage`, `MessagePart`, `TokenUsage`, `TaktConfig`
- `src/core/agent-loop.ts`: `AgentLoop` (`_history`, `history`, `clearHistory`, `compactHistory`, `runTurn`, `AgentLoopOptions`)
- `src/core/token-tracker.ts`: `TokenTracker` (`budget`, `lastTurn`, `cumulative`, `remaining`, `record`, `addUsage`, `isOverBudget`, `reset`)
- `src/cli.ts`: `SLASH_COMMANDS`, `slashCompleter`, `handleSlashCommand`, `SlashCommandDeps`, `CliIo`, `runCli`
- `src/tools/workspace-path.ts`: `resolveWorkspacePath`, `resolveContainedPath`, `isProtectedEnvFile`
- `.gitignore`: セッション保存ファイル／ディレクトリ用エントリは未登録

### 既存の契約・制約
- `ConversationMessage` は JSON シリアライズ可能だが、`FunctionCallPart.args` / `FunctionResponsePart.response` には生ファイル内容やコマンド出力が含まれる。
- `resolveWorkspacePath` / `resolveContainedPath` + `isProtectedEnvFile` による境界・`.env` 保護、`CliIo` による 100% オフライン DI テスト、Strict TS（`any` 禁止）を維持する必要がある。
- `SLASH_COMMANDS` は Tab 補完・未知コマンドガード・先頭スペースエスケープを統一管理している。

### 確認済みのギャップ / 未確定事項
1. `AgentLoop` / `TokenTracker` に履歴・トークン状態の復元／シリアライズ API が存在しない。
2. `TaktConfig` / `SlashCommandDeps` に `--resume` やセッション保存先情報が未定義。
3. 保存先スコープ（ワークスペース内 `.takt/sessions/` vs `$HOME/.agents/sessions/`）、復元スコープ（履歴のみ vs `TokenTracker`/メタ情報）、上書き確認・JSON スキーマ検証・ロールバック、および保存データ内の機密情報・プロンプトインジェクション対策が未定義。

## 2. Spec Proposal (spec-ideator)

### 問題定義
現在 `AgentLoop` / `TokenTracker` には会話履歴のシリアライズ・復元 API がなく、`TaktConfig`・`SLASH_COMMANDS`・`SlashCommandDeps` にもセッション保存／再開の導線がないため、REPL 終了後に作業コンテキストを引き継げない。履歴の `FunctionCallPart` / `FunctionResponsePart` にはファイル内容やコマンド出力が含まれるため、親ディレクトリを含む厳格なパス境界・原子的ファイル操作・構造 DoS 制限を含むスキーマ検証・トークン予算整合性・秘密情報隔離を前提とした最小限のオプトイン永続化仕様が必要である。

### 設計選択肢と推奨方針
1. **保存先スコープ**: **Option A（推奨） `<workspaceRoot>/.takt/sessions/<name>.json` + `.takt/.gitignore` 自動保護＆ `.gitignore` へ `.takt/` 追加**（`resolveWorkspacePath` / `resolveContainedPath` と整合・リポ単位分離・他リポ含め誤コミット防止）vs Option B（`$HOME/.agents/sessions/`）。
2. **復元時の `TokenTracker` 扱い**: **Option A（推奨） 現プロセスの実消費のみを保持し、保存済み `usage` は参照メタ情報として表示するのみ**（`budget` / `cumulative` を改変せず会計整合性を維持）vs Option B（加算／上書き復元）。
3. **Markdown エクスポート**: **Option A（推奨） v1 は JSON スナップショット（`/save`, `/load`, `--resume`）に絞り、Markdown エクスポートは v2 へ延期**。

### 推奨最小仕様
1. **ストレージ配置とセキュリティ境界 (`src/core/session-store.ts`)**:
   - **保存先と誤コミット防止**: `<workspaceRoot>/.takt/sessions/<name>.json`（完全オプトイン、自動保存・自動復元なし）。`.takt/` 初回作成時に `.takt/.gitignore`（内容 `*\n`）を `flag: 'wx'`（`mode: 0o600`）で安全作成する（既存ファイルが symlink の場合は拒否）。あわせて Takt リポジトリの `.gitignore` にも `.takt/` を追加する。
   - **`validateSessionName`**: `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/` に一致し、Windows 予約デバイス名（`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`9`, `LPT1`–`9`、大文字小文字非区別・拡張子付きベース名を含む）を拒否する（`.` / `..` や任意パス不可）。
   - **多層境界と親ディレクトリ検証**: `resolveWorkspacePath(workspaceRoot, '.takt/sessions')` + `resolveContainedPath(sessionsDir, '<name>.json')` + `!isProtectedEnvFile` に加え、`.takt` および `.takt/sessions` の各ディレクトリセグメントを `lstatSync` で検証し、symlink または非ディレクトリであれば拒否する（新規ディレクトリ作成時は `mode: 0o700`）。
   - **安全な読込（TOCTOU / symlink / サイズ上限対策）**: `openSync`（`fs.constants.O_NOFOLLOW` が利用可能な環境では指定）と `fstatSync` により通常ファイル（`isFile()`）および `size <= MAX_SESSION_BYTES`（`256 * 1024` = `256 KiB`）を検証したうえで、fd からバイト上限付きで直接読み込む。
   - **原子的書込と `--force` 制御**: 非 `--force` 時は `flag: 'wx'`（`mode: 0o600`）で排他作成し既存ファイル上書きを拒否する。`--force` 時は対象パスに `lstatSync` を実行して symlink を拒否したうえで、同一ディレクトリ内に一時ファイルを `flag: 'wx'`（`mode: 0o600`）で作成して書き込み、`renameSync` で置換する（失敗時は一時ファイルを削除し、Windows のファイルロック等による `EPERM` / `EBUSY` 発生時は明示的なエラーを返す）。
2. **バージョン付き JSON スキーマと厳格検証**:
   - **定数上限**: `MAX_SESSION_BYTES = 256 * 1024`（`256 KiB`）、`MAX_JSON_DEPTH = 32`、`MAX_HISTORY_MESSAGES = 200`、`MAX_PARTS_PER_MESSAGE = 64`。
   - `SessionSnapshot`: `{ version: 1, savedAt, model, workspaceName: path.basename(workspaceRoot), history: ConversationMessage[], usage: TokenUsage }`。`apiKey` / `.env` / 環境変数 / `systemInstruction` は一切非保存。
   - **構造・DoS・汚染対策**: JSON 深さ `<= MAX_JSON_DEPTH`、メッセージ数 `1..MAX_HISTORY_MESSAGES`、各パート数 `1..MAX_PARTS_PER_MESSAGE`、プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）拒否、およびディープクローンを行う。`usage` の各数値フィールドは非負安全整数（`Number.isSafeInteger(v) && v >= 0`）であることを検証する。
   - **Gemini ターン不変条件 (`validateConversationHistory`)**: `history.length >= 1`、先頭 `user`・末尾 `model`・厳密交互反復、各 `parts` は `1..MAX_PARTS_PER_MESSAGE`、末尾 `model` ターンへの `function_call` 禁止、`function_call` は `model` のみ、`function_response` は `user` のみ（`text` 混在不可）、`function_call` と直後 `function_response` の件数・順序・名前完全一致を強制する。
3. **コア API (`src/core/agent-loop.ts`, `src/core/session-store.ts`)**:
   - `AgentLoop.restoreHistory(messages)` は `validateConversationHistory` 成功時のみディープクローンで原子置換（失敗時は既存 `_history` ロールバック保証）。
   - `session-store.ts`: `validateSessionName`, `resolveSessionPath`, `validateSessionSnapshot`, `saveSession`, `loadSession`, `listSessionNames`。
4. **CLI / REPL 統合 (`src/types.ts`, `src/config.ts`, `src/cli.ts`)**:
   - `--resume <name>` / `--resume=<name>`（`TaktConfig.resumeSession?`）: 空文字（`--resume ""` / `--resume=`）は CLI 引数パース時に即エラー化する。初回 LLM 呼出前に復元し失敗時は exit `1`（0 API 呼出）。REPL・`-p`・パイプ入力すべてで動作。
   - `SLASH_COMMANDS` に `'/save'`, `'/load'` 追加:
     - `/save [name] [--force]`（省略時 `latest`）: 空履歴（`history.length === 0`）の保存は拒否し、シリアライズ結果が `MAX_SESSION_BYTES`（`256 KiB`）超過時は保存を拒否して `/compact` を案内する。「`> 64 KiB` または生ツールパート（`function_call` / `function_response`）含有」の場合は単一の非ブロッキング警告を表示する。
     - `/load [name]`（省略時は `listSessionNames` 一覧表示、失敗時は現履歴維持、`TokenTracker` 非改変）。
   - **復元時表示と安全性警告（`/load`・`--resume` 共通）**: 復元元メタ情報（`savedAt`, `model`, `workspaceName` に `sanitizeTerminalText` を適用）と `workspaceName` / `model` 差異の注意、概算トークン数（`Math.ceil(bytes / 4)`）を表示し、概算トークン数が `tracker.budget` の 50% を超える場合は `/compact` 推奨警告を出す。さらにツール履歴を含むセッションの復元時（特に `-y` 併用時）には注意喚起を表示する。

### Non-Goals
- 起動時自動復元・終了時自動保存、Markdown エクスポート（v2 候補）、`$HOME` 横断管理、ローテーション／暗号化／同期、ツール出力の自動シークレットスキャン、および `systemInstruction`/`--mode`/`--preset`/`--token-budget` の自動復元。

### Trade-Offs
- 生ツール出力はローカル平文 JSON に残るため `.takt/.gitignore`・`.gitignore`・`0o600`・単一の `/save` 警告で軽減する。
- `MAX_SESSION_BYTES = 256 KiB` / `MAX_HISTORY_MESSAGES = 200` のハードリミットにより超長大セッションの無圧縮保存は不可となるが、`/compact` 併用で DoS 耐性とトークン予算安全性を確保できる。
- `TokenTracker` 非復元により複数セッション通算集計は行わないが `--token-budget` の厳格性を 100% 維持する。
- 非対話 `--force` 上書き制で `SlashCommandDeps` とオフラインテストの単純さを維持する（Windows で他プロセスがファイルロック中の上書きは明示エラー）。

### Rough Issue Split (`<= 5` files / issue)
1. **Issue 1 — 履歴検証、`AgentLoop.restoreHistory` ＆ `session-store` コア** (4 files: `src/core/agent-loop.ts`, `src/core/session-store.ts`, `tests/agent-loop.test.ts`, `tests/session-store.test.ts`)
2. **Issue 2 — `--resume` CLI 設定パース ＆ `.gitignore` 保護** (4 files: `src/types.ts`, `src/config.ts`, `.gitignore`, `tests/config.test.ts`)
3. **Issue 3 — REPL `/save`・`/load` ＆ 起動時 `--resume` 統合** (3 files: `src/cli.ts`, `tests/cli-session.test.ts`, `README.md`)

## 3. Spec Review (spec-reviewer)

### Pass 1 — Verdict: REVISE
`/save`・`/load`・`--resume` の必要性と 3 Issue 分割は妥当だが、親ディレクトリ symlink・Windows 予約名/原子的書込・深ネスト JSON DoS・他リポ誤コミット・`1 MiB` 復元によるトークン予算超過リスクを修正する必要がある。

- **必要性・スコープ確認**: `/save` の警告条件を「`> 64 KiB` または生ツールパート含有」の 1 系統へ単純化し、空履歴 `/save` 拒否・`--resume ""` 即エラー化を明記。
- **セキュリティ・トークン経済性への影響**:
  - **親ディレクトリ symlink / TOCTOU / Windows 書込**: `.takt` と `.takt/sessions` 自体を `lstatSync` で非 symlink ディレクトリ検証。読込は `openSync` (`O_NOFOLLOW` 可用時) + `fstatSync` + バイト上限読込。書込は非 `--force` を `flag: 'wx'` (`0o600`)、`--force` を一時ファイル (`wx`, `0o600`) -> `renameSync`（失敗時一時ファイル削除、Windows `EPERM`/`EBUSY` 明示エラー）。ディレクトリは `0o700`。
  - **セッション名厳格化**: `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/` ＋ Windows 予約デバイス名（`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`9`, `LPT1`–`9`）拒否。
  - **JSON 構造 DoS & 予算上限**: `MAX_SESSION_BYTES = 256 * 1024`（`256 KiB`）、`MAX_JSON_DEPTH = 32`、`MAX_HISTORY_MESSAGES = 200`、`MAX_PARTS_PER_MESSAGE = 64`、末尾 `model` の `function_call` 禁止、`usage` 非負安全整数チェック。
  - **他リポ誤コミット防止**: `.takt/` 初回作成時に `.takt/.gitignore`（`*\n`）を `wx` で安全作成（symlink 拒否）。
  - **復元時トークン・信頼性ガード**: `/load`・`--resume` 時に概算トークン数（`Math.ceil(bytes / 4)`）表示＋`tracker.budget` の 50% 超で `/compact` 推奨警告、ツール履歴含有 × `-y` 併用時の注意喚起。
- **簡素化の提案**: 上記 5 点を反映しつつ 3 Issue（4 / 4 / 3 files）の軽量分割を維持。

### Pass 2 — Verdict: APPROVE
Pass 1 で指摘した 5 系統のセキュリティ・DoS・トークン予算・スコープ要件が漏れなく反映され、3 Issue（4 / 4 / 3 files）の最小構成で Go / No-Go 判断に進める状態。
- 実装時留意点: `listSessionNames` でも `Dirent.isFile()` かつ `validateSessionName` 通過エントリのみ列挙し、`sanitizeTerminalText` を通して表示する。

## 4. Final Specification (最終決定仕様)

- **最終スコープ・概要**:
  - オプトインのセッション永続化・再開機能（REPL `/save [name] [--force]`, `/load [name]`、CLI `--resume <name>`）を追加する。自動保存・自動復元および Markdown エクスポートは v1 対象外。
- **確定コントラクト・挙動**:
  - **保存先**: `<workspaceRoot>/.takt/sessions/<name>.json`（`name` 省略時 `latest`）。初回作成時に `.takt/.gitignore`（`*\n`, `flag: 'wx'`, `0o600`, symlink 拒否）を自動配置し、Takt ルート `.gitignore` にも `.takt/` を追記。
  - **スキーマ (`SessionSnapshot`, `version: 1`)**: `{ version: 1, savedAt, model, workspaceName, history, usage }`。`apiKey` / `.env` / 環境変数 / `systemInstruction` は非保存。
  - **コア API**: `AgentLoop.restoreHistory(messages)`（`validateConversationHistory` 通過時のみディープクローン置換、失敗時ロールバック保証）、`src/core/session-store.ts`（`validateSessionName`, `resolveSessionPath`, `validateSessionSnapshot`, `saveSession`, `loadSession`, `listSessionNames`）。
  - **CLI / REPL**: `--resume <name>`（空文字・値欠落はパース時即エラー、失敗時 0 API 呼出で exit `1`）、`SLASH_COMMANDS` に `'/save'`, `'/load'` 追加。空履歴 `/save` は拒否。`/load` 引数なし時は `Dirent.isFile()` かつ `validateSessionName` 通過済みセッション一覧を `sanitizeTerminalText` 経由で表示。
  - **`TokenTracker` 会計**: 復元時も `TokenTracker.budget` / `cumulative` は一切改変せず、保存済み `usage` は参照メタ情報として表示するのみ。
- **セキュリティ・トークン効率の不変条件**:
  - `validateSessionName`: `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/` ＋ Windows 予約デバイス名（`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`9`, `LPT1`–`9`、拡張子付きベース名含む）拒否。
  - 親ディレクトリ `.takt` / `.takt/sessions` 各セグメントを `lstatSync` で非 symlink ディレクトリ検証（作成時 `0o700`）＋ `resolveWorkspacePath` / `resolveContainedPath` / `!isProtectedEnvFile`。
  - 読込は `openSync`（`O_NOFOLLOW` 可用時）＋ `fstatSync` による上限付き読込；書込は非 `--force` を `flag: 'wx'`（`0o600`）、`--force` を symlink 拒否＋一時ファイル `wx` → `renameSync`（失敗時一時ファイル削除、Windows `EPERM`/`EBUSY` 明示エラー）。
  - 構造上限: `MAX_SESSION_BYTES = 256 KiB`、`MAX_JSON_DEPTH = 32`、`MAX_HISTORY_MESSAGES = 200`、`MAX_PARTS_PER_MESSAGE = 64`、`__proto__`/`constructor`/`prototype` 拒否、末尾 `model` への `function_call` 禁止、`function_call`/`function_response` 厳密ペア検証、`usage` 非負安全整数検証。
  - `/save` は `> 64 KiB` または生ツールパート含有時に `/compact` 推奨警告（`> 256 KiB` は拒否）。`/load`・`--resume` 時は `sanitizeTerminalText` 済みメタ情報・概算トークン数（`Math.ceil(bytes / 4)`）・`tracker.budget` 50% 超での `/compact` 推奨警告・ツール履歴含有×`-y` 併用注意を表示。
- **Non-Goals（対象外）**:
  - 自動保存／自動復元、Markdown エクスポート（v2 候補）、`$HOME` 横断管理、ローテーション／暗号化／同期、ツール出力の自動シークレットスキャン、`systemInstruction`/`--mode`/`--preset`/`--token-budget` の自動復元。
- **Issue 分割案**（3本、各 `<= 4` files）:
  1. **Issue 1** — 履歴検証、`AgentLoop.restoreHistory` ＆ `session-store` コア（4 files: `src/core/agent-loop.ts`, `src/core/session-store.ts`, `tests/agent-loop.test.ts`, `tests/session-store.test.ts`）
  2. **Issue 2** — `--resume` CLI 設定パース ＆ `.gitignore` 保護（4 files: `src/types.ts`, `src/config.ts`, `.gitignore`, `tests/config.test.ts`）
  3. **Issue 3** — REPL `/save`・`/load` ＆ 起動時 `--resume` 統合（3 files: `src/cli.ts`, `tests/cli-session.test.ts`, `README.md`）

## 5. Human Decision (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - ユーザーより Go 承認（2026-12-31）。
- **Promoted Artifacts**:
  - `issues/049-session-store-and-restore-history.md`
  - `issues/050-resume-config-and-gitignore.md`
  - `issues/051-cli-save-load-and-resume.md`
