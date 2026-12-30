# 仕様検討: Takt VS Code 拡張機能（Core/UI 分離と拡張機能アーキテクチャ）

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: vscode-extension
- **Related Issues**: issues/036-vscode-core-ui-split-adr-and-barrel.md, issues/037-vscode-extension-scaffold-and-build.md, issues/038-vscode-session-controller-and-protocol.md, issues/039-vscode-extension-host-and-webview-provider.md, issues/040-vscode-sidebar-webview-ui-and-confirm-cards.md

## 1. 調査メモ (spec-researcher)

### 影響を受けるコードパス
- **パッケージおよびビルド設定**: `package.json`（`"type": "module"`、`"bin": { "takt": "./dist/cli.js" }`、ランタイム依存は `@google/genai ^3.12.0` のみ、バンドラー / workspaces / exports なし）、`tsconfig.json`（`ES2023`、`NodeNext`、`strict: true`）、`vitest.config.ts`。
- **Core / プロバイダー非依存モジュール（ターミナル / UI 依存なし）**: `src/types.ts`、`src/core/agent-loop.ts`、`src/core/token-tracker.ts`、`src/llm/gemini-client.ts`、`src/tools/*`（今後追加される `014–030` を含む: `edit_file`、`grep`、`load_skill`、`web_search`、`src/context/*`、`ExecutionMode`、`compactHistory`、ネストされた `TokenUsage`）。
- **CLI 固有モジュール**: `src/config.ts`（`.env` および `../package.json` を読み込む）、`src/cli.ts`（`readline`、`process.stdin/stdout/stderr`）、`src/ui/*`。
- **ドキュメント**: `docs/architecture.md`（Section 5 拡張性メモ）、`docs/roadmap.md`（Step 5）。

### 既存の契約・制約
- **モジュール形式とバンドル**: Strict TS、相対インポートに `.js` 拡張子を付与する `NodeNext` ESM。CJS ターゲットやバンドラー（`esbuild`）はまだ存在しない。VS Code Extension Host は通常、バンドル済みの CommonJS エントリ（`esbuild --format=cjs --platform=node --external:vscode`）を読み込む。
- **Core の DI 境界**: `AgentLoop` は `LlmClient`、`ConfirmHandler`、`AgentLoopCallbacks`（`onLlmStart`、`onLlmEnd`、`onToolCall`、`onToolResult`）、`ToolRegistry`、`TokenTracker` をターミナル前提なしで受け取る。`GeminiLlmClient` は注入された `apiKey` を受け取る（`vscode.SecretStorage` と互換）。
- **オフラインテスト可能性**: Vitest はネットワーク呼び出しゼロで `LlmClient` / `GeminiModelsClient` をモックする（`AGENTS.md` ルール #4）。
- **セキュリティ**: `resolveWorkspacePath` は単一ルートのローカル `fs.realpathSync` による封じ込めを強制する。`isProtectedEnvFile` は `.env*` をブロックする。`requiresConfirmation` は変更 / 実行 / ネットワーク系ツールをゲートする。`run_command` は `GEMINI_API_KEY`/`GOOGLE_API_KEY` を除去する。`GeminiLlmClient` はエラーメッセージから `apiKey` をマスク（redact）する。

### 確認済みのギャップ / 未確定事項
1. **パッケージングと Core/UI 分離**: モノレポ構成（`packages/{core,cli,vscode}`）か、単一リポジトリ内の Core バレル（`src/core-api.ts`）+ `esbuild` でバンドルする独立した `extensions/vscode/` 構成か。
2. **ランタイムとワークスペースモデル**: VS Code 同梱の Node（例: モダンな VS Code の Node 20/22）と Node 24 開発環境との差異。`workspaceRoot` は単一のローカル `file:` ファイルシステムフォルダを前提としており、マルチルートや仮想 `vscode.workspace.fs` URI には未対応。
3. **UX とライフサイクルのギャップ**: `AgentLoop`/`LlmClient` に `AbortSignal` によるキャンセルやストリーミングテキストデルタがない。`ConfirmHandler` は `Promise<boolean>` のみを返す。
4. **SecretStorage vs `.env`**: VS Code 拡張機能が `GEMINI_API_KEY` を `context.secrets` に保存し（`settings.json` には決して保存しない）、意図しないシークレット漏洩を回避するための明確なポリシーが必要。
5. **テスト**: `@types/vscode` やモック `vscode` アダプター層がまだ存在しない。拡張機能アダプター内のビジネスロジックは、Electron ホストを起動せずに Vitest 上でオフラインテスト可能であるべき。

## 2. 仕様提案 (spec-ideator)

### 問題提起
Takt のコアのループ（`AgentLoop`、`ToolRegistry`、`TokenTracker`、`GeminiLlmClient`）は DI によりターミナル非依存となっているが、以下の理由から現時点では VS Code 内で実行できない: (1) VS Code Extension Host をターゲットとする独立したパブリック Core バレルや CommonJS バンドラー（`esbuild`）が存在しない、(2) ユニットテストで Electron ホストを必要とせずに `ConfirmHandler` と `AgentLoopCallbacks` を VS Code UI へマッピングする純粋 DI セッションコントローラーが存在しない、(3) VS Code には、ワークスペース信頼状態（Workspace Trust）、単一ルート `file:` URI、Webview CSP/resource-root、および `SecretStorage` といった CLI では扱われない固有の境界がある。

### アーキテクチャ上の意思決定
- **論点 1 — リポジトリおよびパッケージ構成**: **Option A（推奨）— 追加型の `extensions/vscode/` + `src/core-api.ts` バレル + `esbuild` CJS バンドル**（`engines.vscode: "^1.93.0"`、`--format=cjs --platform=node --target=node20 --external:vscode`、ルート CLI の `package.json`・`tsconfig.json`・`vitest` への影響ゼロ、`docs/adr/0001-vscode-core-ui-split.md` に記録）。時期尚早なモノレポ化リファクタ（Option B）および壊れやすい CLI サブプロセスラップ（Option C）は却下する。
- **論点 2 — VS Code UI サーフェス**: **Option 1（推奨）— 専用のサイドバー `WebviewView`（`takt.chatView`）+ ステータスバー項目**（`Takt: 12% · readonly`）。トークン予算バー、モードおよびプロンプトプリセット選択 UI、インラインの危険操作確認カード、ワンクリックの `/compact` + `/clear` を完全に制御でき、Copilot Chat への依存もゼロ。

### 推奨する最小提案
1. **シーケンスゲート、Core パブリックバレル（`src/core-api.ts`）および ADR（`docs/adr/0001-vscode-core-ui-split.md`）**:
   - **Issues 013–030 の完了を前提ゲートとし**、`src/core-api.ts` が確定済みの公開サーフェス（`AgentLoop`、`TokenTracker`、`ToolRegistry`、`GeminiLlmClient`、`GeminiWebSearchClient`、`createDefaultTools`、`createLoadSkillTool`、`createWebSearchTool`、`discoverAgentContext`、`listPresets`、`resolvePreset`、`composeSystemInstruction`、共有型）をエクスポートするようにする。
   - `src/config.ts`、`src/cli.ts`、`src/ui/*`、`node:readline` は**明示的に除外する**（`tests/core-api.test.ts` でアサートする）。
2. **純粋 DI セッションコントローラー（`extensions/vscode/src/session-controller.ts`、`vscode` インポートなし）**:
   - `SecretStorePort`、`HostUiPort`、`explicitHomeDir?`（テストでは 100% 密閉性を保つためデフォルト `''`）、`createLlmClient?`、`createWebSearchClient?`、および `SessionConfig`（`workspaceRoot`、`model`、`mode`、`preset`、`tokenBudget`、`maxSteps`、`maxOutputChars`、`noContext`、`enableWebSearch`）を受け取る。
   - CLI の条件付きツール登録を忠実に再現する: `createLoadSkillTool(context.skills)` は `!noContext && context.skills.size > 0` のとき**のみ**登録し、`createWebSearchTool(...)` は `enableWebSearch === true`（デフォルト `false`）のとき**のみ**登録する。
   - **プロンプト専用のプリセット**（`'default' | 'review' | 'explain'` + `listPresets()` からの `~/.agents/presets/*.md`、v1 では読み取り専用セレクター）。`idle` 中に `mode` を変更した場合はその場で `registry.setMode(mode)` を呼び出す。`preset`/`noContext`/`enableWebSearch` の変更はビジー中は拒否し、`idle` 中は新しい `AgentLoop` で再構築する。
   - **単一フライト（Single-flight）ステートマシン（`'idle' | 'turn' | 'compact' | 'cancelling'`）+ 単調増加する `sessionEpoch`**:
     - `cancel()`: `sessionEpoch` をインクリメントし、保留中の確認を拒否し、実行中の Promise が完了するまで `'cancelling'` 状態（入力ロック）を維持して古いコールバックを無視し、完了後に `'idle'` へ戻る。
     - `clear()` / ワークスペースリセット: `sessionEpoch` をインクリメントし、保留中の確認を拒否し、古い `AgentLoop` を**切り離して破棄（detach/discard）**した上で完全に新しい `AgentLoop` をインスタンス化することで、未完了のバックグラウンド Promise が新しいセッションの `_history` を決して改変できないようにする。
   - **Webview 非表示ライフサイクル**: `retainContextWhenHidden: false` を維持し、保留中の確認は非表示をまたいで**生存させ**（ユーザーが承認前に Explorer や SCM で確認できるようにするため）、再表示時に `state_snapshot` 内でアクティブな確認を再送出する。保留中の確認の拒否は `cancel()`、`clear()`、ワークスペース／信頼状態の変更、または `dispose()` のとき**のみ**行う。
3. **セキュリティ、`SecretStorage` および厳密なランタイム検証**:
   - `GEMINI_API_KEY` は `vscode.SecretStorage`（`takt.geminiApiKey`）に**のみ**保存する。`settings.json` には決して保存せず、Webview へ決して送信せず、ワークスペースの `.env` から自動読み込みもしない。
   - `localResourceRoots` は `[dist, media]` に制限する。描画ごとに暗号学的ノンスを用いた CSP（`default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src 'nonce-${nonce}';`）を設定する。DOM 構築は `document.createElement` + `textContent` のみとする（**`innerHTML` はゼロ**）。
   - すべての受信 `WebviewToHostMessage`（`type`、`mode`、`preset`、アクティブな `requestId`、厳密な `boolean` の `approved`、上限付きの非空 `text`）を検証する厳密なランタイム型ガード（`protocol.ts`、`any` 禁止）を設ける。
   - 未信頼（`!isTrusted`）、空、および非 `file:` ワークスペースを拒否する。`onDidGrantWorkspaceTrust` および `onDidChangeWorkspaceFolders`（`workspaceFolders[0]` が変化した場合はセッションをリセットし確認を拒否する）を購読する。
   - 確認プレビューには、**完全な**サニタイズ済み `web_search` クエリ（120 文字で切り詰めない）、**完全な** `run_command` 文字列、上限付きの `edit_file` diff プレビュー、および `write_file` の行数 / バイト数サマリーを表示する。

### Non-Goals
- モノレポ化リファクタ（`packages/*`）、Core におけるストリーミングデルタや `AbortSignal` による HTTP 中断、`@takt` Chat Participant、マルチルート / 仮想 `vscode.workspace.fs`、v1 における `/compact` フォーカスモーダルやプリセット編集 UI、React/Vue/Svelte や HTML Markdown レンダラー、Marketplace 公開 CI やテレメトリは対象外。

### トレードオフ
- `AbortSignal` がないため、`cancel()` は進行中の HTTP 呼び出しが完了するまで `'cancelling'` に留まる（一方 `clear()` は即座に切り離して新しい `AgentLoop` へ切り替える）。
- `preset`/`noContext`/`enableWebSearch` を変更するとシステム命令の一貫性を保つため `AgentLoop` が再構築される（タイムラインはクリアされる）。
- マルチルートワークスペースは明示的に `workspaceFolders[0]` を対象とする（ヘッダーに表示する）。

### 概略 Issue 分割（1 Issue あたり対象ファイル `<= 5`；Issues 013–030 完了が前提）
1. **Issue A — Core/UI 分離 ADR とパブリック Core バレル**（4 ファイル: `docs/adr/0001-vscode-core-ui-split.md`、`src/core-api.ts`、`tests/core-api.test.ts`、`docs/architecture.md`）。
2. **Issue B — VS Code 拡張機能の雛形、マニフェスト、`esbuild` および Vitest 設定**（5 ファイル: `extensions/vscode/{package.json,tsconfig.json,esbuild.mjs,vitest.config.ts,.vscodeignore}`）。
3. **Issue C — 純粋 DI `TaktSessionController`、ランタイムプロトコルガードおよびワークスペースガード**（4 ファイル: `extensions/vscode/src/{protocol.ts,workspace-guard.ts,session-controller.ts}`、`extensions/vscode/tests/session-controller.test.ts`）。
4. **Issue D — Extension Host アクティベーション、`SecretStorage`、Webview Provider およびステータスバー**（4 ファイル: `extensions/vscode/src/{extension.ts,webview-provider.ts,status-bar.ts}`、`extensions/vscode/tests/webview-provider.test.ts`）。
5. **Issue E — サイドバー Webview UI と危険操作確認カード**（5 ファイル: `extensions/vscode/src/webview/{confirm-format.ts,main.ts}`、`extensions/vscode/media/{webview.css,takt-icon.svg}`、`extensions/vscode/tests/confirm-format.test.ts`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
アーキテクチャの方向性（Option A + Option 1）は妥当だが、Section 2 にはプリセット契約の不一致、重大な `_history` 並行性競合、Webview 非表示時の確認 UX の破綻、およびセキュリティ・テストランナー詳細の欠落がある。

- **必要性・スコープの確認**:
  - Issue A が確定済みサーフェス（`ExecutionMode`、`edit_file`、`grep`、`load_skill`、`web_search`、`GeminiWebSearchClient`、`listPresets`、`resolvePreset`、ネストされた `TokenUsage`、`compactHistory`）をエクスポートできるよう、Issues 013–030 の先行完了を明示的にゲートとする。
  - `preset` を Takt の実際のプロンプト専用契約（`'default' | 'review' | 'explain'` + `~/.agents/presets/*.md` であり、予算 / ステッププロファイルではない）に合わせ、`AgentLoop.systemInstruction` がイミュータブルであることからセッション再構築のセマンティクスを明記する。
  - Issue B に `extensions/vscode` 用の Vitest 設定 / スクリプトを追加し（ルートの `vitest.config.ts` は `tests/**/*.test.ts` のみをスキャンするため）、`engines.vscode: ^1.93.0` を固定し、`src/core-api.ts` から `src/config.ts` を明示的に除外する。
- **セキュリティ・トークン経済性への影響**:
  - **CRITICAL — 並行性 / `_history` 破損の競合**: 実行中の `AgentLoop` に対して決して `clearHistory()` を呼んだり新しいターンを開始したりしないこと。完了まで `'cancelling'` でロックを維持するか、`clear()` 時に古い `AgentLoop` を切り離して破棄し、`sessionEpoch` をインクリメントして新しい `AgentLoop`/`TokenTracker` をインスタンス化する。
  - **UX/安全性 — Webview 非表示**: Webview 非表示時に保留中の確認を自動拒否してはならない（`retainContextWhenHidden: false`）。保留中の確認を生かしたまま再表示時に `state_snapshot` で再送出し、拒否は `cancel()`、`clear()`、ワークスペース／信頼状態変更、または `dispose()` のときに限定する。
  - **Webview とホストの堅牢化**: `localResourceRoots` を `[dist, media]` に制限する。すべての `WebviewToHostMessage` ペイロードに対して厳密なランタイム検証（`any` ゼロ）を強制する。`onDidGrantWorkspaceTrust` と `onDidChangeWorkspaceFolders` を購読する。`web_search` クエリと `run_command` 文字列は切り詰めずに全文表示する。CLI の条件付き `load_skill` / `web_search` 登録および密閉された `explicitHomeDir` を同様に実装する。
- **簡素化の提案**:
  - `/compact` はワンクリック（フォーカスモーダルなし）とし、プリセットは `listPresets()` からの読み取り専用に留める。上記の 4 つの修正項目をすべてクリーンに反映すること。

### Pass 2 — Verdict: APPROVE
Pass 1 の指摘事項はすべてスコープ肥大化なくクリーンに解消されている:
- Issue A は Issues 013–030 に明示的にゲートされ、`src/config.ts`/`src/cli.ts`/`node:readline` を除外しつつ確定済みの Core / コンテキスト / プリセット / Web 検索サーフェスをエクスポートし、プリセットを Takt のプロンプト専用契約（`'default' | 'review' | 'explain'` + `~/.agents/presets/*.md`）と安全な idle 時再構築セマンティクスに整合させている。
- 単一フライト `'idle' | 'turn' | 'compact' | 'cancelling'` + `sessionEpoch` + `clear()` 時の切り離しにより `_history` 競合が解消され、Webview 非表示をまたいで保留中の確認を保持（再表示時に `state_snapshot` で再送出）することで承認前のファイル確認が可能になっている。
- `SecretStorage` のみの API キー管理、`localResourceRoots: [dist, media]`、描画ごとのノンス CSP、`innerHTML` ゼロ、厳密なランタイム `protocol.ts` ガード、`onDidGrantWorkspaceTrust`/`onDidChangeWorkspaceFolders`、切り詰めなしの `web_search`/`run_command` プレビュー、密閉 `explicitHomeDir` 付きの条件付き `load_skill`/`web_search` 登録、`engines.vscode: "^1.93.0"`、および独立した `extensions/vscode/vitest.config.ts` がすべて 1 Issue あたり `<= 5` ファイルの範囲で明確に仕様化されている。
- **Issue C への引き継ぎ事項**: `clear()` またはワークスペースリセットで未完了の `AgentLoop` を切り離す際、新しい `AgentLoop` とともに新しい `TokenTracker` もインスタンス化すること。人間による Go/No-Go 判断の準備完了。

## 4. 人間による意思決定 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` Pass 2 `APPROVE` 後にユーザー承認（`GO`）。
- **Promoted Artifacts**:
  - `issues/036-vscode-core-ui-split-adr-and-barrel.md`
  - `issues/037-vscode-extension-scaffold-and-build.md`
  - `issues/038-vscode-session-controller-and-protocol.md`
  - `issues/039-vscode-extension-host-and-webview-provider.md`
  - `issues/040-vscode-sidebar-webview-ui-and-confirm-cards.md`
