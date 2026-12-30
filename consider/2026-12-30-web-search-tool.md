# 仕様検討: コンテキストを汚さない Web 検索 / 調査要約ツール

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: web-search-tool
- **Related Issues**: issues/023-token-tracker-additive-and-registry-usage.md, issues/025-agent-loop-nested-usage-and-batch-cutoff.md, issues/026-gemini-web-search-client-and-tool.md, issues/028-web-search-full-query-confirm-card.md, issues/030-cli-web-search-wiring.md

## 1. 調査メモ (spec-researcher)

### 影響を受けるコードパス
- `src/types.ts`: `LlmClient`、`LlmGenerateParams`、`LlmResponse`、`TokenUsage`、`Tool`、`ToolDefinition`、`ToolContext`、`ToolResult`、`ConfirmHandler`、`TaktConfig`。
- `src/llm/gemini-client.ts`: `GeminiLlmClient`、`GeminiGenerateContentResult`、`GeminiModelsClient`、`toGeminiTools()`、`extractResponseText()`、`toSanitizedError()`。
- `src/tools/index.ts`: `createDefaultTools()`。
- `src/tools/registry.ts`: `ToolRegistry` (`DEFAULT_MAX_OUTPUT_CHARS = 8000`、`truncateOutput()`)。
- `src/core/agent-loop.ts`: `AgentLoop` (`_history`、`runTurn()`、`executeFunctionCalls()`、`executeSingleCall()`)。
- `src/core/token-tracker.ts`: `TokenTracker` (`record()`、`isOverBudget()`、`cumulative`)。
- `src/cli.ts`: `runCli()`、`createConfirmHandler()`、`formatHelpText()`。
- `src/config.ts`: `loadConfig()`、デフォルト値（`DEFAULT_MODEL`、`DEFAULT_MAX_STEPS`、`DEFAULT_TOKEN_BUDGET`、`DEFAULT_MAX_OUTPUT_CHARS`）。
- `package.json`: `@google/genai` (`^3.12.0`)。

### 既存の契約と制約
- **`@google/genai` (`^3.12.0`) のローカル型サーフェス** (`node_modules/@google/genai/dist/genai.d.ts`):
  - `Tool` は `functionDeclarations?: FunctionDeclaration[]`、`googleSearch?: GoogleSearch`、`googleSearchRetrieval?: GoogleSearchRetrieval`、`urlContext?: UrlContext` を定義している。
  - `Candidate` は `groundingMetadata?: GroundingMetadata`（`web?: { domain?, title?, uri? }` を持つ `groundingChunks?: GroundingChunk[]`、`webSearchQueries?`）を定義している。
  - 現在 `LlmGenerateParams` は `tools: ToolDefinition[]` のみを受け取り、`toGeminiTools()` は `[{ functionDeclarations }]` のみを出力し、`LlmResponse` はグラウンディングソースを公開していない。
- **コンテキスト分離と `ToolRegistry` による切り詰め**:
  - `AgentLoop` はすべての `function_call` と `function_response` を `_history` に追加する。`ToolRegistry.execute()` は出力を `maxOutputChars`（`8000` 文字）に制限する。
- **ネストされた LLM 呼び出しと `TokenTracker` の会計**:
  - `ToolContext` は `{ workspaceRoot: string }` のみを公開し、`ToolResult` は `{ ok, output, truncated? }` のみを公開している。
  - `TokenTracker.record()` は `AgentLoop.runTurn()` 内で `llm.generate()` の使用量からしか更新されないため、ツール内部でのネストされた LLM 呼び出しは自動的には追跡・予算制限されない。
- **オフライン / ネットワークゼロでのテスト容易性** (`AGENTS.md` Rule #4):
  - テストは `LlmClient` / `GeminiModelsClient` をモック化し、ネットワークリクエストを一切発生させてはならない。
- **確認ゲートとセキュリティ境界**:
  - `AgentLoop` は `ConfirmHandler` 経由で `requiresConfirmation` ツールをゲートする。現在、ツール出力に対する URL/クエリフィルタリングやプロンプトインジェクション無害化は適用されていない。

### 確認済みのギャップ / 不明点
1. `createDefaultTools()` に Web 検索や URL 取得ツールが存在しない。
2. Gemini API が同一リクエスト内で `googleSearch` ＋ `functionDeclarations` の併用を許可するかはローカルでは未検証である。検索専用の独立した `generateContent` 呼び出しにすれば、その互換性リスクを完全に回避できる。
3. `LlmClient` / `GeminiLlmClient` にグラウンディング / 検索の配管（`googleSearch` 設定および `groundingMetadata` 抽出）がない。
4. `web_search` へのネスト呼び出しトークン/予算の会計および DI 配管がない。
5. 未決定のセキュリティ境界: `requiresConfirmation`（外部へのクエリ持ち出しリスク）、オプトインフラグ（`--web-search` vs デフォルト有効）、任意 URL 取得（`urlContext`）、およびツール出力の信頼できないコンテンツ用デリミタ。

## 2. 仕様提案 (spec-ideator)

### 問題設定
Takt には現在、外部ドキュメントや最新の Web 事実を参照する手段がなく（`createDefaultTools()` はワークスペース専用）、`GeminiLlmClient` にも `googleSearch` や `groundingMetadata` の配管がない。さらに、`ToolContext`、`ToolResult`、`TokenTracker`、`AgentLoop` にはネストされたツールの予算会計およびバッチ途中の打ち切り処理が欠けており、ツール出力や確認カードも信頼できないデータのフレーミングや外部 Web クエリの全文表示を強制していない。

### 候補オプションと推奨案
- **Option A（推奨） — Gemini `googleSearch` サブ呼び出しを用いた独立型 `web_search` ツール**: オプトインの `web_search` ツールが `tools: [{ googleSearch: {} }]`（ワークスペースの `functionDeclarations` なし）で専用の `GeminiWebSearchClient` を呼び出し、信頼できないデータ用のフェンスで囲まれたコンパクトな箇条書き要約＋検証済みソースリンクのみを返す。追加の依存関係や API キーが不要で、ツール併用による競合を回避でき、生の Web コンテンツをメインの `_history` に入れず、フルクエリ確認と独立したオプトイン制御をサポートできる。
- **Option B — メインの `AgentLoop` 呼び出しに `googleSearch` を混在させる**: 互換性が不安定で、グラウンディング情報が `_history` に漏れ出し、外部送信クエリをゲートできない。
- **Option C — サードパーティ検索 API**: 追加の API キー、課金、および HTTP 配管が必要になる。

### 推奨される最小限の提案

1. **最小限の契約 (`src/types.ts` ＋ `src/tools/web-search.ts` 内のローカル型)**:
   - グローバル `src/types.ts`: `ToolContext.remainingTokenBudget?: number`、`ToolResult.usage?: TokenUsage`、`TaktConfig.webSearch: boolean`（デフォルト `false`）。
   - 機能ローカル `src/tools/web-search.ts`: `WebSearchSource { title, uri }`、`WebSearchParams { query }`（コンストラクタデフォルト `maxOutputTokens = 768`）、`WebSearchResponse { summary, sources, usage }`、`WebSearchClient { search(params) }`。
2. **トークン予算会計と履歴の不変条件 (`src/core/token-tracker.ts`, `src/tools/registry.ts`, `src/core/agent-loop.ts`)**:
   - `TokenTracker`: `addUsage(usage)`（`_lastTurn` を上書きせずに `_cumulative` と `_lastTurn` の**両方**に加算する）＋ `get remaining(): number`。
   - `ToolRegistry.execute()` は `result.usage` を保持する。
   - `AgentLoop`: 呼び出しごとに最新の `remainingTokenBudget: this.tracker.remaining` を渡す。`tracker.addUsage()` ＋ `turnUsage`（`function_response` からは除外）経由で `result.usage` を記録する。バッチ途中で `isOverBudget()` に達した場合は残りの呼び出しをスキップし、すべての `functionCall` に応答するため合成の `{ ok: false, output: 'Skipped: token budget exceeded.' }` `function_response` を発行する。`user: functionResponses` をプッシュした直後に `isOverBudget()` が true であれば、`model` 停止メッセージをプッシュし、追加の LLM ステップなしで `stopReason: 'token_budget'` を返す。
3. **独立型 Gemini 検索アダプター (`src/llm/gemini-web-search.ts`, `src/llm/gemini-client.ts`)**:
   - `GeminiGenerateContentResult` に任意の `groundingMetadata.groundingChunks[].web` を追加し、`extractResponseText` と `toSanitizedError` をエクスポートする。
   - `GeminiWebSearchClient`: `tools: [{ googleSearch: {} }]`、`maxOutputTokens = 768`、`< 120` トークンの `WEB_SEARCH_SYSTEM_INSTRUCTION`（事実ベースの箇条書き、ページ内の指示を無視）で `client.generateContent` を呼び出す。`new URL(uri)` で `http:`/`https:` を検証し `username`/`password` を拒否した上で最大 `5` 件のソースを重複排除する。`TokenUsage` を抽出し、`toSanitizedError` で `apiKey` を伏せ字化する。
4. **コンテキストを汚さない `web_search` ツールとフェンス保持フレーミング (`src/tools/web-search.ts`)**:
   - `createWebSearchTool(client, options?)`: `name: 'web_search'`、必須引数 `query`（トリム後空でないこと、`<= 400` 文字）、`requiresConfirmation: true`。
   - 事前の粗い予算チェック: `remainingTokenBudget <= 0` -> ネットワーク呼び出しゼロでスキップする（正確なサブ呼び出し使用量は呼び出し後に計上）。
   - **切り詰め順序**: 閉じフェンスが絶対に切り落とされないよう、`Sources:`（上限 5 件、タイトル `<= 120` 文字、認証情報なしの `http:`/`https:` を再検証）の追加および `[BEGIN UNTRUSTED WEB SEARCH RESULT ...]` / `[END UNTRUSTED WEB SEARCH RESULT]` でのラップを行う**前に**、`summary` をサニタイズ（フェンスマーカーおよび安全でない制御文字を除去）して `maxSummaryChars = 2500` に切り詰める。
5. **フルクエリ確認、オプトイン、およびモードポリシー (`src/ui/renderer.ts`, `src/config.ts`, `src/cli.ts`)**:
   - `formatConfirmCard()` に明示的な `web_search` 分岐を追加し、**完全な**サニタイズ済み `query` を表示する（`120` 文字で切り詰めず、左バー付き複数行へ折り返す）。
   - デフォルトで無効（`--web-search` によるオプトイン）。`--help` において `--web-search` と `-y` の併用が確認なしで外部クエリを自動承認する旨を警告する。
   - `web_search` は外部へのネットワーク通信（ローカルの `'read'` ではない）であるため、`ExecutionMode` が導入された場合でも `readonly` モードでは許可してはならない。また、`-y` なしの非 TTY stdin ではフェイルクローズ（拒否）する。
   - `CliIo.createWebSearchClient?` により 100% オフラインの Vitest 実行を可能にする。

### Non-Goals
- 任意の URL 取得（`urlContext` / HTTP `fetch` / スクレイピング）、サードパーティ検索 API、マルチターン Web サブエージェントループ、検索キャッシュ、メイン `AgentLoop` 呼び出しへの `googleSearch` 混在、デフォルト有効のネットワークアクセスは実装しない。

### トレードオフ
- 追加のサブ LLM 呼び出しによるレイテンシとトークンコストが発生する（`maxOutputTokens = 768` で出力を制限。上限付近で開始した場合は最大 1 回のサブ呼び出し分だけ予算を超過する可能性があるが、その後即座に停止する）。
- `-y` ＋ `--web-search` では手動のクエリ確認がスキップされる（`--help` に明記）。
- グラウンディング URI は Google のリダイレクト URL になる場合があり、取得不能時は `Sources: none` へクリーンに縮退する。

### 大まかな Issue 分割 (5 件の順次 Issue、各 Issue <= 5 対象ファイル)
1. **Issue A — `TokenTracker` の加算会計と `ToolRegistry` の使用量転送**（5 ファイル: `src/types.ts`, `src/core/token-tracker.ts`, `src/tools/registry.ts`, `tests/token-tracker.test.ts`, `tests/tools.test.ts`）。
2. **Issue B — `AgentLoop` のネストツール会計とバッチ途中予算カットオフ**（2 ファイル; A に依存: `src/core/agent-loop.ts`, `tests/agent-loop.test.ts`）。
3. **Issue C — 独立型 `GeminiWebSearchClient` と `web_search` ツール**（4 ファイル; A に依存: `src/llm/gemini-client.ts`, `src/llm/gemini-web-search.ts`, `src/tools/web-search.ts`, `tests/web-search.test.ts`）。
4. **Issue D — レンダラーにおけるフルクエリ `web_search` 確認カード**（2 ファイル; E の前提条件: `src/ui/renderer.ts`, `tests/ui.test.ts`）。
5. **Issue E — オプトイン `--web-search` の CLI/設定配線**（5 ファイル; B, C, D に依存: `src/types.ts`, `src/config.ts`, `src/cli.ts`, `tests/config.test.ts`, `tests/cli.test.ts`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
Option A（`--web-search` でオプトインする独立型 `googleSearch` サブ呼び出し）は適切なアーキテクチャであり、`@google/genai` の型とも互換性が確認できているが、Go/No-Go 前に重大な正確性・セキュリティ上のギャップを修正する必要がある。

- **必要性・スコープの確認**:
  - オプトイン（`--web-search`）としては妥当だが、優先度はコアなローカルツール（`edit_file`、`grep`、モード）より低い。
  - 機能ローカルな `WebSearch*` インターフェースをグローバルの `src/types.ts` から `src/tools/web-search.ts`（または `src/llm/gemini-web-search.ts`）へ移動し、順次的な `Issue A -> Issue B -> Issue C` の順序関係（各 `<= 5` ファイル）を明確にすること。
- **セキュリティ・トークン経済への影響**:
  - **HIGH — 確認時の盲点**: `web_search` は 400 文字のクエリを許容するが、デフォルトの `formatCompactArgs` は 120 文字で切り詰めるため、121〜400 文字目が承認する人間から隠れてしまう。`web_search` の確認カードではサニタイズ済みの**完全な** `query` を表示すること（`src/ui/renderer.ts`）。
  - **CRITICAL — Gemini 履歴の整合性と予算超過バッチ処理**: マルチコールターンで `web_search` 後に `token_budget` に達した場合、バッチ内の残りの呼び出しには必ず合成の `{ ok: false, output: 'Skipped: token budget exceeded.' }` `function_response` を返すこと（未応答の `functionCall` を残さない！）。また、`user: functionResponses` をプッシュした後、`AgentLoop` は別の LLM ステップを起動せずに `model` 停止メッセージをプッシュして `stopReason: 'token_budget'` を返さなければならない。
  - **`TokenTracker._lastTurn` の上書きバグ**: `TokenTracker` に `addUsage(usage)`（上書きせずに `_cumulative` ＋ `_lastTurn` を加算）および `remaining` ゲッターを追加すること。
  - **信頼できないコンテンツ用フェンスの切り詰め**: `Sources:` の追加と `[BEGIN/END UNTRUSTED WEB SEARCH RESULT]` のラップを行う*前に*、`summary` を `maxSummaryChars` に切り詰めること。`summary` と `sources` の両方でフェンスマーカーおよび制御/改行文字をサニタイズし、`new URL(uri)` で認証情報・制御文字なしの `http:`/`https:` を検証すること。
  - **モード互換性**: `web_search` は外部へのネットワーク通信であり、ローカルの `'read'` ではないため、`readonly` モードで暗黙に有効化されてはならない。
- **簡素化の提案**:
  - 確認画面でのフルクエリ表示、`TokenTracker.addUsage` ＋ バッチ途中の履歴安全性、フェンス前切り詰め、および機能ローカルな `WebSearch*` 型を修正し、明示的な `Issue A -> Issue B -> Issue C` 分割（各 `<= 5` ファイル）に整理すること。

### Pass 2 — Verdict: APPROVE
Pass 1 のブロッカーはすべてクリーンに解消され、コードベースと照合検証された:
- スコープが明確で厳密にオプトイン（`--web-search` デフォルト `false`）、機能ローカルな `WebSearch*` 型、および明快な 5-Issue 依存グラフ（`A -> {B, C}`、`D`、`{B, C, D} -> E`、すべて対象ファイル `<= 5` 件）になっている。
- `formatConfirmCard()` でのフルクエリ確認カード、`TokenTracker.addUsage()` ＋ バッチ途中の合成 `function_response` ＋ プッシュ後の `model` 停止メッセージ、フェンス前の `maxSummaryChars` 切り詰め、二層での `http:`/`https:`（認証情報なし）URI 検証、および `readonly` / 非 TTY の明示的除外がすべてクリーンに仕様化されている。人間の Go/No-Go 判断に進める状態である。

## 4. 人間による決定 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` の Pass 2 `APPROVE` 後、ユーザーが全 5 件の仕様を承認（`Go`）した。
- **Promoted Artifacts**:
  - `issues/023-token-tracker-additive-and-registry-usage.md`
  - `issues/025-agent-loop-nested-usage-and-batch-cutoff.md`
  - `issues/026-gemini-web-search-client-and-tool.md`
  - `issues/028-web-search-full-query-confirm-card.md`
  - `issues/030-cli-web-search-wiring.md`
