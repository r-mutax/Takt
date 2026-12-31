# Spec Exploration: ストリーミング出力 & AbortSignal キャンセル（CLI / VS Code 共通）

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: streaming-and-abort
- **Related Issues**: issues/044-streaming-abort-types-and-gemini-client.md, issues/045-agent-loop-streaming-and-abort.md, issues/046-run-command-and-web-search-abort.md, issues/047-web-fetch-abort.md, issues/048-cli-streaming-sanitizer-and-sigint.md

## 1. Research Notes (spec-researcher)

### 影響を受けるコードパス
- `src/types.ts`: `LlmGenerateParams`, `LlmResponse`, `LlmClient.generate`, `ToolContext`, `ConfirmHandler`
- `src/llm/gemini-client.ts` / `src/llm/gemini-web-search.ts`: `GeminiModelsClient` は現在 `generateContent` のみ。`@google/genai ^3.12.0` (`genai.d.ts`) は `Models.generateContentStream(params): Promise<AsyncGenerator<GenerateContentResponse>>` および `GenerateContentConfig.abortSignal?: AbortSignal`（クライアント側中断）を定義。
- `src/core/agent-loop.ts`: `AgentLoopCallbacks` (`onLlmStart`, `onLlmEnd`, `onToolCall`, `onToolResult`), `AgentTurnResult` (`stopReason`), `runTurn`, `compactHistory`, `executeFunctionCalls`
- `src/tools/run-command.ts` / `src/tools/registry.ts` / `src/tools/web-search.ts`: `runCommandTool` は現在 `timeoutMs` タイマーでのみ `child.kill()` を実行。
- `src/cli.ts` / `src/ui/spinner.ts`: `readline`, `Spinner`, `runCli`（`SIGINT` ハンドラ未登録）

### 既存の契約・制約
- Strict TS（`any` 禁止）、ESM `.js` 相対インポート、Core / UI 分離（`src/core/` は `readline`/`Spinner` 非依存）、100% オフライン DI テスト（ゼロ課金）、API キー `[REDACTED]` 置換、ツール出力上限（`8000` 字）、`model`/`user` 履歴ペア整合性。

### 確認済みのギャップ / 未確定事項
1. `LlmClient` / `GeminiModelsClient` / `AgentLoopCallbacks` にストリーミング経路がなく、完了まで一括出力。
2. `GenerateContentResponse` ストリームチャンクの非 `thought` テキスト抽出、`functionCalls` 出現形式、`usageMetadata`（最終チャンク累積）の扱い。
3. `LlmGenerateParams`, `ToolContext`, `ConfirmHandler`, `WebSearchParams`, `AgentLoop.runTurn` / `compactHistory` に `signal?: AbortSignal` が未定義。
4. `src/cli.ts` に `SIGINT` / Ctrl+C 処理（REPL 待機中 vs ターン実行中 vs 確認プロンプト待機中）がない。
5. Windows `powershell.exe` 配下の子プロセスツリー停止、および中断時の履歴ロールバック vs `stopReason: 'aborted'` 契約が未定義。

## 2. Spec Proposal (spec-ideator)

### 問題定義
現在の Takt は `LlmClient.generate` / `AgentLoop` / `src/cli.ts` が一括応答前提となっており、長文生成時の体感が遅く、実行中の LLM リクエストや `run_command` / `web_search` / `web_fetch` ツールを `AbortSignal` や Ctrl+C (`SIGINT`) で安全に中断する経路が存在しない。CLI の REPL では Ctrl+C 時にターン中断ではなくプロセス終了や `readline` 入力衝突の恐れがあり、ストリーム出力時のエスケープ制御・履歴ロールバック契約も未整備である。

### 推奨最小仕様
1. **ストリーミング・キャンセル共通契約 (`src/types.ts`)**:
   - `LlmClient.generate(params)` の単一メソッドを維持し、`LlmGenerateParams` にオプショナル `signal?: AbortSignal` と `onTextDelta?: (chunk: string) => void` を追加（既存モック 100% 後方互換）。`ToolContext.signal?` と `ConfirmHandler` 第 3 引数 `signal?` を追加。
2. **Gemini アダプタ (`src/llm/gemini-client.ts`, `src/llm/gemini-web-search.ts`)**:
   - `GeminiModelsClient` にオプショナル `generateContentStream?(params): Promise<AsyncIterable<GeminiGenerateContentResult>>` を追加し、`config.abortSignal` へ `params.signal` を伝播。
   - ストリーム反復中も `signal?.aborted` を検査（中断時は `stream.return?.()` を試行して離脱）、`extractResponseText(chunk)` で非 `thought` テキストのみ `onTextDelta` 配信、`functionCalls` 蓄積、`usageMetadata` は最終チャンク値で上書き更新。未指定／未実装時は `generateContent` へフォールバック。
   - `generateContentStream` 呼出〜`for await` 反復〜`stream.return?.()` まで単一 `try/catch` で `toSanitizedError(error, this.apiKey)` 適用（`error.name` / `DOMException` / `error.cause` の秘匿・保持に配慮）。
3. **`AgentLoop` キャンセル契約 & 出力制御 (`src/core/agent-loop.ts`, `src/ui/renderer.ts`)**:
   - `runTurn(userInput, options?: { signal?: AbortSignal })`, `compactHistory(focus?, options?)`, `AgentLoopCallbacks.onTextDelta?`, `stopReason`/`CompactResult['reason']`/`TurnFooterParams['stopReason']` に `'aborted'` 追加。
   - 統一中断判定 `isAbortError(error, signal)`（`signal?.aborted` または `Error`/`DOMException` の `name === 'AbortError'`）。
   - 多重検査: 各ステップ開始前・`llm.generate` 後・各ツール実行前・`confirm(...)` 直後（`!approved` 前に検査し偽 `'User denied'` を防止）・`executeSingleCall` 直後（偽 `onToolResult` / `TokenTracker` 反映を防止）に `signal?.aborted` を検査。
   - 中断時は `this._history.length = historyStart` へ全ロールバック（完了済みステップの `TokenTracker` 記録は保持）し、例外を投げず `{ answer: 'Turn cancelled.', steps, stopReason: 'aborted', turnUsage, cumulativeUsage }` を返却。`compactHistory` 中断時は `_history` 無変更で `reason: 'aborted'`（`onTextDelta` は渡さない）。
4. **ツール層 `AbortSignal` 伝播**:
   - `run_command`: 事前中断即返却；Windows では `typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0` を厳密検証した上でシェル経由を厳禁とし `execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })`（失敗時は `child.kill()` フォールバック＋500ms `unref()` 解決）、`finish()` で `removeEventListener`。
   - `web_search` / `GeminiWebSearchClient`: `WebSearchParams.signal?` -> `config.abortSignal`。
   - `web_fetch`: `WebFetchTransportParams.signal?` で DNS・リダイレクト・リクエスト前チェック＋`req.destroy()` 即時破棄＋リスナー解除。
5. **CLI UX・サニタイザ・`SIGINT` 配線 (`src/ui/terminal.ts`, `src/cli.ts`)**:
   - `createStreamSanitizer()`: TTY 出力時に適用（非 TTY `-p` パイプ時は透過）。7-bit `\x1b` + 8-bit C1（`\x9b`, `\x9d`, `\x90`, `\x98`, `\x9e`, `\x9f`）を捕捉して CSI/OSC/DCS/SOS/PM/APC を除去、未完結バッファ最大 64 文字（超過・`flush()` 時破棄/無害化）、`pendingCr` でチャンク跨ぎ `\r\n? -> \n` 正規化。
   - `stepStreamedText` は `onLlmStart` ごとにリセット、初回 `onTextDelta` で即 `spinner.stop()`。`streamSanitizer.flush()` を `onLlmEnd`・`onToolCall` 直前・確認プロンプト直前・中断/例外時に必ず実行。`result.answer` 省略は `stopReason === 'completed' && stepStreamedText` のみに限定（`-p` 中断時は終了コード `130`）。
   - `LineReader.ask(prompt, signal?)`・`CliIo.promptLine` に `signal` 追加し、Node 標準 `iface.question(prompt, { signal }, cb)` で内部コールバックごとキャンセル（`Promise.race` 不使用）。`createConfirmHandler` も `signal` 伝播。REPL の `'SIGINT'` はターン/`/compact` 実行中なら `activeController.abort()` して継続、待機中なら終了コード `0`（`finally` で解除）。`SlashCommandDeps` に中断連携を追加し `/compact` に `case 'aborted'` を追加。

### Non-Goals
- Markdown ライブ再描画・ハイライト、`part.thought` 表示、中断ターンからの途中再開、Ctrl+C 2回連打強制終了、サードパーティ依存追加、Gemini サーバー側ジョブ自体のキャンセル、VS Code 拡張 `TaktSessionController` 配線（将来フォローアップへ分離）。

### Trade-Offs
- クライアント側中断のためストリーム途中キャンセル時はサーバー課金分が `usageMetadata` 未着で過小表示される場合がある。
- ターン全ロールバックは履歴整合性を 100% 保証するが、中断前に実行完了したファイル編集やコマンド副作用自体は自動巻き戻しされない。
- Windows 孫プロセス停止は `execFile('taskkill', ...)`＋`child.kill()` フォールバックで外部依存なし・DI テスト性を保つ。

### Rough Issue Split (`<= 5` files / issue)
1. **Issue 1 — Core 型契約 & `GeminiLlmClient` ストリーミング / `AbortSignal`** (3 files: `src/types.ts`, `src/llm/gemini-client.ts`, `tests/gemini-client.test.ts`)
2. **Issue 2 — `AgentLoop` キャンセル契約 & `onTextDelta` 配線** (4 files: `src/core/agent-loop.ts`, `src/ui/renderer.ts`, `tests/agent-loop.test.ts`, `tests/ui.test.ts`)
3. **Issue 3 — ツール層 `AbortSignal` 伝播（`run_command`, `web_search`）** (5 files: `src/tools/run-command.ts`, `src/tools/web-search.ts`, `src/llm/gemini-web-search.ts`, `tests/tools.test.ts`, `tests/web-search.test.ts`)
4. **Issue 4 — `web_fetch` `AbortSignal` 伝播** (4 files: `src/tools/web-fetch-transport.ts`, `src/tools/web-fetch.ts`, `tests/web-fetch-transport.test.ts`, `tests/web-fetch.test.ts`)
5. **Issue 5 — CLI ストリーミング・サニタイザ・`Spinner` 協調・`SIGINT` & `/compact` 中断配線** (4 files: `src/ui/terminal.ts`, `src/cli.ts`, `tests/terminal.test.ts`, `tests/cli.test.ts`)

## 3. Spec Review (spec-reviewer)

### Pass 1 — Verdict: REVISE
Option A（`LlmGenerateParams` にオプショナル `onTextDelta` / `signal` 追加）は最小・後方互換で妥当だが、`readline` 確認プロンプト中断レース、`taskkill` 安全性、ストリームサニタイザの C1/`\r\n` 跨ぎ・`flush()` 呼び出し点、`AbortError` / `ToolRegistry` 境界検知を明確化する必要がある。

- **必要性・スコープ確認**:
  - VS Code 拡張 `TaktSessionController` 配線は本仕様の Issue 分割から外し Non-Goals（将来フォローアップ）へ移動する。
  - `src/cli.ts` の `/compact` 中断（`SlashCommandDeps` への `signal` 接続と `case 'aborted'`）を CLI Issue に明記する。
- **セキュリティ・トークン経済性への影響**:
  - **`taskkill` インジェクション防止**: シェル経由を厳禁とし、`typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0` を検証の上で `execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })`（失敗時は `child.kill()` フォールバック）を必須化。
  - **ストリームエラー経路の API キー秘匿**: `generateContentStream` 呼出〜`for await` 反復〜中断時 `stream.return?.()` までを `try/catch` で包み `toSanitizedError` 適用（`error.cause` や非 `Error` `AbortError` 保持に配慮）。
  - **端末エスケープ／`\r` 偽装防止**: `createStreamSanitizer()` は 7-bit `\x1b` に加え 8-bit C1 開始バイト（`\x9b`, `\x9d`, `\x90`, `\x98`, `\x9e`, `\x9f`）も対象とし、64 文字超過・`flush()` 時に未完結シーケンスを破棄／無害化、`pendingCr` でチャンク跨ぎ `\r\n? -> \n` を正規化。
- **簡素化・修正要件**:
  - `streamSanitizer.flush()` を `onLlmEnd`・`onToolCall` 直前・確認プロンプト直前・中断/例外時に必ず実行。
  - `onLlmStart` ごとに `stepStreamedText` をリセットし、`result.answer` 省略は `stopReason === 'completed' && stepStreamedText` に限定。
  - `LineReader.ask(prompt, signal?)` と `CliIo.promptLine` に `signal` を追加し、Node 標準 `iface.question(prompt, { signal }, cb)` で内部コールバックごとキャンセル（`Promise.race` による `readline` 衝突を根絶）。
  - `isAbortError(error, signal)` で `DOMException` も含め統一し、`AgentLoop` はツール実行前・`confirm` 後・`executeSingleCall` 後にも `signal?.aborted` を検査して偽の `User denied` / `onToolResult` を発火せず即ロールバック＋`stopReason: 'aborted'` を返却。

### Pass 2 — Verdict: APPROVE
Pass 1 で指摘したすべての安全性・競合・スコープ要件（VS Code 拡張配線の Non-Goals 化、`/compact` 中断配線、`taskkill` の厳格 PID 検証＋`execFile` 実行、`generateContentStream`〜`stream.return?.()` の単一 `try/catch`＋`toSanitizedError` 適用、7-bit/8-bit C1＋`pendingCr` 対応の `createStreamSanitizer()` と全境界での `flush()`、`stepStreamedText` の `onLlmStart` リセット、`iface.question(prompt, { signal }, cb)` による `readline` 衝突回避、`isAbortError` 統一と `AgentLoop` 多重検査）が Section 2 に反映されたことを確認。

- **非ブロッキングの実装メモ（Issue 化・実装時に反映）**:
  - ストリーム出力直後に `onToolCall` または未省略の `result.answer` を表示する際、`streamSanitizer.flush()` の直後に「直前のストリーム出力が `\n` で終わっていない場合のみ `\n` を 1 文字出力」して行結合を防ぐ。
  - `iface.question(prompt, { signal }, cb)` ラッパーのユニットテストで、事前 `aborted` 時の即終了および完了後のリスナー解除を検証する。

## 4. Final Specification (最終決定仕様)

- **最終スコープ・概要**:
  - CLI および `AgentLoop` に共通のリアルタイム・テキストストリーミング（`onTextDelta`）と `AbortSignal` キャンセル経路を導入する。
  - REPL の Ctrl+C（`SIGINT`）はターン／`/compact` 実行中なら安全に現在ターンを中断してプロンプトへ復帰し、待機中なら終了コード `0` で終了する（`-p` ワンショット中断時は終了コード `130`）。
- **確定コントラクト・挙動**:
  1. **共通型 (`src/types.ts`)**: `LlmClient.generate(params)` の単一メソッドを維持し、`LlmGenerateParams` にオプショナル `signal?: AbortSignal` / `onTextDelta?: (chunk: string) => void` を追加（既存モック 100% 後方互換）。`ToolContext.signal?` および `ConfirmHandler` 第 3 引数 `signal?` を追加。
  2. **Gemini アダプタ (`src/llm/gemini-client.ts`, `src/llm/gemini-web-search.ts`)**: `GeminiModelsClient` にオプショナル `generateContentStream?(params)` を追加し、`config.abortSignal` へ `signal` 伝播。反復中も `signal?.aborted` を検査（中断時は `stream.return?.()` を試行して離脱）、非 `thought` テキストのみ `onTextDelta` 配信、`functionCalls` 蓄積、`usageMetadata` は最終チャンクで更新。未指定／未実装時は `generateContent` へフォールバック。
  3. **`AgentLoop` (`src/core/agent-loop.ts`, `src/ui/renderer.ts`)**: `runTurn(userInput, options?: { signal?: AbortSignal })`、`compactHistory(focus?, options?)`、`AgentLoopCallbacks.onTextDelta?` を追加し、`stopReason` / `CompactResult['reason']` / `TurnFooterParams['stopReason']` に `'aborted'` を追加。統一判定 `isAbortError(error, signal)`（`DOMException` 含む）を用い、ステップ開始前・`llm.generate` 後・各ツール実行前・`confirm(...)` 直後（`!approved` 判定前）・`executeSingleCall` 直後に中断検査。中断時は `this._history.length = historyStart` へ全ロールバック（完了済みステップの `TokenTracker` 記録は保持）し、例外を投げず `{ answer: 'Turn cancelled.', steps, stopReason: 'aborted', turnUsage, cumulativeUsage }` を返す（`compactHistory` 中断時は `_history` 無変更・`reason: 'aborted'`・`onTextDelta` 不使用）。
  4. **ツール層 `AbortSignal` 伝播**:
     - `run_command`: 事前中断即返却。Windows では `typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0` を検証の上、シェル非経由で `execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })`（失敗時は `child.kill()` フォールバック＋500ms `unref()` 解決）、`finish()` でリスナー解除。
     - `web_search` / `GeminiWebSearchClient`: `WebSearchParams.signal?` を `config.abortSignal` へ伝播。
     - `web_fetch` / `web-fetch-transport`: DNS・リダイレクト・リクエスト前チェック＋`req.destroy()` 即時破棄＋リスナー解除。
  5. **CLI ストリーミング・サニタイザ・`SIGINT` (`src/ui/terminal.ts`, `src/cli.ts`)**:
     - `createStreamSanitizer()`: TTY 出力時に 7-bit `\x1b` および 8-bit C1（`\x9b`, `\x9d`, `\x90`, `\x98`, `\x9e`, `\x9f`）の CSI/OSC/DCS/SOS/PM/APC を除去、未完結バッファ上限 64 文字（超過・`flush()` 時破棄/無害化）、`pendingCr` でチャンク跨ぎ `\r\n? -> \n` を正規化（非 TTY パイプ時は透過）。
     - `stepStreamedText` は `onLlmStart` ごとにリセット、初回 `onTextDelta` で即 `spinner.stop()`。`streamSanitizer.flush()` を `onLlmEnd`・`onToolCall` 直前・確認プロンプト直前・中断/例外時に必ず実行し、`onToolCall` や未省略の `result.answer` 出力前には直前のストリーム出力が `\n` 終端でない場合のみ `\n` を 1 文字補完。`result.answer` 省略は `stopReason === 'completed' && stepStreamedText` のみ。
     - `LineReader.ask(prompt, signal?)` / `CliIo.promptLine` は Node 標準 `iface.question(prompt, { signal }, cb)` を用いて内部コールバックごとキャンセル（事前 `aborted` 検査・リスナー解除をユニットテスト検証）。`createConfirmHandler` および `SlashCommandDeps`（`/compact` の `case 'aborted'`）へ `signal` を伝播し、`SIGINT` ハンドラは `finally` で確実に解除。
- **セキュリティ・トークン効率の不変条件**:
  - `generateContentStream` 呼出〜`for await` 反復〜`stream.return?.()` まで単一 `try/catch` で `toSanitizedError(error, this.apiKey)` を適用し、API キー漏洩を防止。
  - `taskkill` は必ず `execFile`＋厳格 PID 検証（シェルインジェクション禁止）。
  - TTY ストリーム出力の端末エスケープ／`\r` 偽装をサニタイザで遮断。
  - 中断時の履歴全ロールバックにより `model`/`user` ペア破損と無駄な再送トークンを防止し、完了済みステップのトークン消費は正確に集計。
  - 全テストは DI による 100% オフライン実行（ゼロ API 課金）。
- **Non-Goals（対象外）**:
  - Markdown ライブ再描画・シンタックスハイライト、`part.thought` 表示、中断ターンからの途中再開、Ctrl+C 2回連打強制終了、サードパーティ依存追加、Gemini サーバー側ジョブ自体の強制停止、VS Code 拡張 `TaktSessionController` 配線（別仕様・将来フォローアップ）。
- **Issue 分割案**（1 Issue <= 5 ファイル目安）:
  1. `Issue 1`: Core 型契約 & `GeminiLlmClient` ストリーミング / `AbortSignal`（`src/types.ts`, `src/llm/gemini-client.ts`, `tests/gemini-client.test.ts`）
  2. `Issue 2`: `AgentLoop` キャンセル契約 & `onTextDelta` 配線（`src/core/agent-loop.ts`, `src/ui/renderer.ts`, `tests/agent-loop.test.ts`, `tests/ui.test.ts`）
  3. `Issue 3`: ツール層 `AbortSignal` 伝播（`run_command`, `web_search`）（`src/tools/run-command.ts`, `src/tools/web-search.ts`, `src/llm/gemini-web-search.ts`, `tests/tools.test.ts`, `tests/web-search.test.ts`）
  4. `Issue 4`: `web_fetch` `AbortSignal` 伝播（`src/tools/web-fetch-transport.ts`, `src/tools/web-fetch.ts`, `tests/web-fetch-transport.test.ts`, `tests/web-fetch.test.ts`）
  5. `Issue 5`: CLI ストリーミング・サニタイザ・`Spinner` 協調・`SIGINT` & `/compact` 中断配線（`src/ui/terminal.ts`, `src/cli.ts`, `tests/terminal.test.ts`, `tests/cli.test.ts`）

## 5. Human Decision (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - ユーザーより Go 承認（2026-12-31）。
- **Promoted Artifacts**:
  - `issues/044-streaming-abort-types-and-gemini-client.md`
  - `issues/045-agent-loop-streaming-and-abort.md`
  - `issues/046-run-command-and-web-search-abort.md`
  - `issues/047-web-fetch-abort.md`
  - `issues/048-cli-streaming-sanitizer-and-sigint.md`
