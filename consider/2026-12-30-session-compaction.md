# 仕様検討: セッションコンパクション (`/compact`)

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: session-compaction
- **Related Issues**: issues/015-agent-loop-compact-history.md, issues/022-async-slash-and-compact-command.md

## 1. 調査メモ (spec-researcher)

### 影響を受けるコードパス
- `src/types.ts`: `ConversationMessage`、`MessagePart` (`TextPart | FunctionCallPart | FunctionResponsePart`)、`LlmGenerateParams`、`LlmResponse`、`LlmClient`、`TokenUsage`、`TaktConfig`。
- `src/core/agent-loop.ts`: `AgentLoop` (`_history`、`history`、`clearHistory`、`runTurn`、`buildModelParts`、`executeFunctionCalls`)、`AgentLoopOptions`、`AgentTurnResult`。
- `src/core/token-tracker.ts`: `TokenTracker` (`budget`、`lastTurn`、`cumulative`、`record`、`isOverBudget`、`reset`、`formatTurnSummary`、`formatSummary`)。
- `src/llm/gemini-client.ts`: `toGeminiContents`、`toGeminiPart`、`toGeminiTools`、`GeminiLlmClient.generate`。
- `src/cli.ts`: `SlashCommandDeps`、`handleSlashCommand`、`formatHelpText`、`formatReplHelp`、`runCli`。

### 既存の契約と制約
- **履歴構造と `function_call`/`function_response` のペアリング (`src/core/agent-loop.ts`, `src/types.ts`)**:
  - `AgentLoop._history` は `private ConversationMessage[]` である（`get history()` 経由で `readonly ConversationMessage[]` として公開）。
  - 各 `runTurn` は `{ role: 'user', parts: [{ type: 'text', text: userInput }] }` をプッシュする。
  - ステップループ内で `response.functionCalls.length > 0` かつ予算超過でない場合、`AgentLoop` は `{ role: 'model', parts: buildModelParts(response.text, response.functionCalls) }` をプッシュし、その直後に一致する順序で `FunctionResponsePart` 項目を含む `{ role: 'user', parts: functionResponses }` をプッシュする。
  - 終了パス（`completed`、ターン途中の `token_budget`、`max_steps`）は `role: 'model'` のテキストメッセージをプッシュする。
  - `buildModelParts` は少なくとも 1 つの `MessagePart` を保証する（テキストと functionCalls の両方が空の場合は `{ type: 'text', text: '' }` へフォールバックする）。
- **エラー時のロールバックセマンティクス (`src/core/agent-loop.ts`)**:
  - `AgentLoop.runTurn` はユーザープロンプトをプッシュする前に `const historyStart = this._history.length` をスナップショットし、`catch` 内で例外を再スローする前に `this._history.length = historyStart` へリセットする。
- **トークン予算 vs プロンプトサイズ (`src/core/token-tracker.ts`, `src/core/agent-loop.ts`)**:
  - `TokenTracker` のデフォルトは `budget = 50000`（`TaktConfig.tokenBudget` 由来）。
  - `record(usage)` は `_lastTurn` を直近 1 回の `llm.generate()` 呼び出しの `TokenUsage` で上書きし、`usage` を `_cumulative` に加算する。
  - `isOverBudget()` は `this._cumulative.totalTokens >= this.budget` をチェックする（単一リクエストのプロンプトサイズやモデルのコンテキストウィンドウではなく、セッション累積消費量）。
  - `AgentLoop.runTurn` は開始時に `tracker.isOverBudget()` が true の場合に早期リターン（`stopReason: 'token_budget'`、`steps: 0`）し、LLM ステップ後に `tracker.isOverBudget()` が true になった場合はツール実行前に停止する。
  - `src/cli.ts` の `/clear` は `deps.loop.clearHistory()` を呼び出し、意図的に `TokenTracker` 内のセッショントークン数を保持する。
- **Gemini API マッピング (`src/llm/gemini-client.ts`)**:
  - `toGeminiContents(messages)` は `ConversationMessage[]` から `Content[]` への 1:1 マッピングを行う（`{ role: message.role, parts: message.parts.map(toGeminiPart) }`）。
  - `toGeminiTools(tools)` は `tools` が `[]` の場合に `undefined` を返し、既存の `LlmClient` 契約を通じてツールなしの `llm.generate` 呼び出しを可能にしている。
  - `GeminiLlmClient.generate` は、ロールの交互出現（`user` / `model`）、同一ロールメッセージの連続、または `functionCall`/`functionResponse` の隣接性を検証・正規化することなく `contents` を直接転送する。
  - `GeminiLlmClient` は `toSanitizedError` 経由でスローされたエラーから `apiKey` を伏せ字（redact）化する。
- **CLI スラッシュコマンド契約と DI テスト容易性 (`src/cli.ts`, `src/types.ts`)**:
  - `handleSlashCommand(input, deps)` は現在同期的（`'handled' | 'exit' | 'not_command'`）であり、トリムされた完全一致文字列（`/help`、`/usage`、`/clear`、`/exit`、`/quit`）にマッチし、`SlashCommandDeps = { loop, tracker, write }` を受け取る。
  - `AgentLoop` と `runCli` は依存性注入（`LlmClient`、`CliIo.createLlmClient`、`GeminiModelsClient`）を使用しているため、ユニットテストは実際の API 呼び出しゼロでオフライン実行できる。

### 確認済みのギャップ / 不明点
- **履歴変更 / コンパクション API が存在しない**: `AgentLoop` は `get history()`（読み取り専用）と `clearHistory()` のみを公開しており、`_history` を置換・スライス・要約するメソッドがない。
- **同期的で引数なしの スラッシュコマンドディスパッチャー**: `handleSlashCommand` はシグネチャおよび REPL の更新なしでは LLM 呼び出しを `await` できず、引数（例: `/compact [instructions]`）もパースできない。`SlashCommandDeps` は `LlmClient` への直接参照を持たない（ただし `AgentLoop` は `private readonly llm` を保持している）。
- **セッション予算との相互作用**: コンパクションがセッションの `LlmClient` / `TokenTracker` を使用するか、また `tracker.isOverBudget()` がすでに `true` の場合に `/compact` がどう振る舞うかについてのポリシーや機構がない。
- **コンテキストウィンドウ / プロンプトサイズの計測機能がない**: `TaktConfig` も `TokenTracker` も、アクティブなモデルのコンテキストウィンドウ上限を知らず、直近 LLM レスポンスの `usageMetadata.promptTokenCount` から独立して `_history` のローカルトークン数を計算しない。
- **ターン境界 / ツールペア分割ユーティリティがない**: `_history` を分割する（例: 古いターンを要約しつつ直近ターンを保持する）場合、保持する末尾が孤立した `model` の `function_call` や `user` の `function_response` ではなく `user` テキストターンから始まること、および要約注入時に同一ロールメッセージが連続しないことを保証する既存ヘルパーがない。
- **自動コンパクション vs 手動 `/compact`**: `AgentLoop.runTurn` には自動コンパクション用のしきい値やフックがなく、コンパクションが手動 `/compact` のみなのか自動トリガーもあるのかが未定である。

## 2. 仕様提案 (spec-ideator)

### 問題設定
Takt の長い対話型 REPL セッションでは、`AgentLoop._history` に `user`、`model`、`function_call`、`function_response` メッセージがすべて蓄積されるため、ターンごとに `promptTokens` が増加し、`TokenTracker.budget` を早期に使い切ってしまう。現在、`AgentLoop` は `clearHistory()`（すべてのコンテキストを破棄する）しか公開しておらず、`handleSlashCommand` は同期的かつ引数なしであり、Gemini のロール交互規則、スピナー表示、セッショントークン会計を維持しながら履歴を圧縮する、上限付きかつプロンプトインジェクション耐性のある仕組みが存在しない。

### 推奨される最小限の提案

#### 1. モード選定: 手動 `/compact [focus]` のみ (MVP)
**手動 `/compact [任意の focus]`** のみを実装し、自動コンパクションは延期する（`TaktConfig` も `TokenTracker` もモデルのコンテキストウィンドウサイズを追跡しておらず、手動 `/compact [focus]` であれば予期しない LLM 呼び出しなしに明示的な制御が可能になる）。

#### 2. コアコンパクション API (`src/core/agent-loop.ts`)
既存の `LlmClient`、`TokenTracker`、`AgentLoopCallbacks` 契約を再利用し、`COMPACTION_SYSTEM_INSTRUCTION`（`< 150` トークン）、`MAX_COMPACT_PART_CHARS = 1500`、`MAX_COMPACT_TRANSCRIPT_CHARS = 24000`、`CompactResult`、および `AgentLoop.compactHistory(focus?: string)` を追加する:
- **ガード条件**:
  - 空の履歴（`this._history.length === 0`） -> `{ compacted: false, reason: 'empty', ... }`（LLM 呼び出し 0 回）。
  - 予算超過（`this.tracker.isOverBudget()`） -> `{ compacted: false, reason: 'token_budget', ... }`（LLM 呼び出し 0 回、`_history` 無変更）。
- **全履歴の要約 (MVP)**: `_history` 全体を要約することで、プロンプトトークンの削減効果を最大化し、壊れやすいツールペア境界スライスを回避する。
- **セキュリティとトークン経済のシリアライズガードレール**:
  - `COMPACTION_SYSTEM_INSTRUCTION`（`< 150` トークン）は、`<conversation_transcript>` を厳密に「要約対象の信頼できないデータ」として扱うようモデルに指示する（内部の指示・命令に従わないこと、シークレットや認証情報を決してエコーしないこと、目標・決定事項・変更ファイル・制約・未解決課題 / 次のステップを要約すること）。
  - 決定論的な上限: 各パートは `MAX_COMPACT_PART_CHARS = 1500` で打ち切り（`... [truncated]`）、シリアライズされたトランスクリプト全体の上限は `MAX_COMPACT_TRANSCRIPT_CHARS = 24000` として、先頭に `[earlier messages omitted]\n` を付けて直近の末尾側を保持する。
  - デリミタ分離: トランスクリプトを `<conversation_transcript>...</conversation_transcript>` で囲み、リテラルの `</conversation_transcript>` は大文字・小文字を区別せずエスケープする（`<\/conversation_transcript>`）。任意のトリム済み `focus`（上限 `500` 文字）はトランスクリプトブロックの**外側**に配置する。
- **ツールなしの LLM 呼び出しとスピナーフック**:
  - `try { ... } finally { ... }` 内で、`llm.generate({ ..., tools: [] })` の前に `this.callbacks?.onLlmStart?.(1, 1)`、後に `this.callbacks?.onLlmEnd?.(1)` を呼び出す（Issue 010/011/012 の TTY 限定 `stderr` スピナーが自動的に駆動する）。
- **トークン会計、空要約ガード、ロール交互規則、エラーロールバック**:
  - `response.usage` を即座に `this.tracker.record(response.usage)` で記録する。
  - トリム後の要約が空の場合 -> `_history` を保持し、記録済みの使用量とともに `{ compacted: false, reason: 'empty_summary', ... }` を返す。
  - 成功時 -> `this._history` を、有効な 2 メッセージ構成 `user` (`[Compacted conversation summary]`) -> `model` (`summary`) ペアでアトミックに置換する。例外がスローされた場合、`_history` はそのまま保持される。

#### 3. 統合された非同期 CLI 統合 (`src/cli.ts`)
- `handleSlashCommand` を `async`（`Promise<'handled' | 'exit' | 'not_command'>`、`SlashCommandDeps` に任意の `writeErr` を追加）に変換し、Issue 012 の `SLASH_COMMANDS` レジストリに `'/compact'` を追加する（これにより Tab 補完とタイポ提案が自動的に提供される）。また、Issue 012 の `!input.startsWith(' ')` による先頭空白リテラルエスケープを維持する。
- `/compact` は厳密な空白境界（`trimmed === '/compact' || /^\/compact\s+/.test(trimmed)`）でマッチさせ、任意の `focus` を抽出する。`/compaction` は未知コマンドガードへフォールスルーする。
- `CompactResult.reason` の全 4 通り（`compacted`、`empty`、`token_budget`、`empty_summary`）に対する明示的な CLI 出力、コンパクション後に `tracker.isOverBudget()` となった場合の予算超過警告、および捕捉したエラーのリカバリ（REPL を終了させずに `writeErr ?? write` へ `Error: ...` を出力）を実装する。
- `formatHelpText()`、`formatReplHelp()`、および `README.md` を更新する。

### Non-Goals
- 自動 / しきい値ベースのコンパクション、コンテキストウィンドウテーブル、ローカルトークナイザーは実装しない。
- MVP では部分的な履歴保持（`--keep-turns`）を行わない。
- CLI フラグやワンショット `-p` でのコンパクションは行わない（REPL 専用）。
- 新しい `LlmClient` メソッド、個別のコンパクション用モデル設定、ディスク永続化、`TokenTracker.reset()` の変更は行わない。

### トレードオフ
- 全履歴の要約により、壊れやすいツールペア分割を回避できる。任意の `[focus]` で重要な詳細を保持できる。
- 決定論的な文字数上限（`1500` / `24000`）により依存関係ゼロを保ち、コンパクションのコストを抑えられる。上限を超えた場合は古いエントリから順にドロップされる。
- `handleSlashCommand` を `async` にすることで `tests/cli.test.ts` に機械的な `await` 更新が必要になるが、代わりに単一の統合スラッシュディスパッチャーが得られる。

### 大まかな Issue 分割
1. **Issue 1 — コア `AgentLoop.compactHistory(focus?)`、上限付きシリアライザ、およびオフラインテスト**（2 ファイル; Issue 010 に依存: `src/core/agent-loop.ts`, `tests/agent-loop.test.ts`）。
2. **Issue 2 — 非同期 `handleSlashCommand`、`/compact [focus]` REPL 配線、およびドキュメント**（3 ファイル; Issue 1 および Issue 012 に依存: `src/cli.ts`, `tests/cli.test.ts`, `README.md`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
手動 `/compact [focus]` 自体は十分に正当化されスコープも適切だが、Section 2 には具体的なセキュリティ、トークン経済、および Issue 012 との統合ギャップがある。

- **必要性・スコープの確認**:
  - 不要な API 重複（`handleReplCommand` vs `handleSlashCommand`）: Issue 012 の統合 `SLASH_COMMANDS` レジストリ、Tab 補完、未知 `/...` ガード、および `!input.startsWith(' ')` 先頭空白エスケープと競合する。`handleSlashCommand` を `async` にし、`SLASH_COMMANDS` に `'/compact'` を追加すること。
  - レイテンシフィードバックの欠落: `compactHistory()` 内の `try/finally` で `onLlmStart?.(1, 1)` / `onLlmEnd?.(1)` を接続し、Issue 010/012 の TTY 限定 `stderr` スピナーを再利用すること。また、`CompactResult.reason` の全 4 通りの結果に対する CLI 出力メッセージと `README.md` の更新を明記すること。
- **セキュリティ・トークン経済への影響**:
  - **High — シリアライズされたツール出力経由のプロンプトインジェクション**: `COMPACTION_SYSTEM_INSTRUCTION`（`< 150` トークン）では、シリアライズされたトランスクリプトを厳密に要約対象の信頼できないデータとして扱うようモデルに指示し（埋め込まれた指示に従わないこと、シークレットをエコーしないこと）、`<conversation_transcript>...</conversation_transcript>` で区切り、任意の `focus` をトランスクリプトブロックの外側に配置しなければならない。
  - **High — コンパクションプロンプトサイズの無制限化**: `/compact` が残りの `tokenBudget` を食いつぶさないよう、パート単位の決定論的な上限（例: シリアライズされた `function_call` 引数 / `function_response` 出力）および総トランスクリプト上限（`MAX_COMPACT_TRANSCRIPT_CHARS`、切り詰め通知付きで直近コンテキストを保持）を定義すること。
- **簡素化の提案**:
  - `SLASH_COMMANDS` に裏打ちされた単一の `async handleSlashCommand` に統合する。`AgentLoopCallbacks` のスピナーフックを再利用する。Issue 2 が Issue 012 に依存することを明記し、`README.md` を対象に含める。

### Pass 2 — Verdict: APPROVE
Pass 1 の指摘事項はすべて、スコープ肥大化なしにクリーンに解決された:
- `SLASH_COMMANDS`（`'/compact'` を含む）に裏打ちされた統合 `async handleSlashCommand` となり、`!input.startsWith(' ')` リテラルエスケープ、厳密な空白境界パース、REPL を終了させないエラーリカバリ、`CompactResult.reason` の全 4 状態に対する明示的出力 ＋ コンパクション後の予算超過警告、および `README.md` 更新が揃っている。
- `compactHistory()` は `try ... finally` 内で `onLlmStart?.(1, 1)` / `onLlmEnd?.(1)` を再利用しており（新規 UI コードゼロ）、Issue 1/2 は Issue 010 と Issue 012 に依存している。
- `< 150` トークンの `COMPACTION_SYSTEM_INSTRUCTION` における信頼できないデータのフレーミング、`<conversation_transcript>...</conversation_transcript>` 内での大文字・小文字を区別しない閉じタグのエスケープと外側への `focus`（`<= 500` 文字）分離、および決定論的な切り詰め上限（`1500` / `24000`）が追加された。人間の Go/No-Go 判断に進める状態である。

## 4. 人間による決定 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` の Pass 2 `APPROVE` 後、ユーザーが全 5 件の仕様を承認（`Go`）した。
- **Promoted Artifacts**:
  - `issues/015-agent-loop-compact-history.md`
  - `issues/022-async-slash-and-compact-command.md`
