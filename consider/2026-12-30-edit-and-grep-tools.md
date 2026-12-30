# 仕様検討: コアコーディングツール（Diff プレビュー付き `edit_file` および `grep`）

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: edit-and-grep-tools
- **Related Issues**: issues/016-edit-file-tool.md, issues/017-grep-tool.md, issues/021-register-edit-grep-and-diff-preview.md

## 1. 調査メモ (spec-researcher)

### 対象コードパス
- `src/tools/index.ts`: `createDefaultTools()`、`ToolRegistry`, `truncateOutput`, `resolveWorkspacePath`, `listFilesTool`, `readFileTool`, `writeFileTool`, `runCommandTool` の再エクスポート。
- `src/tools/registry.ts`: `ToolRegistry` (`DEFAULT_MAX_OUTPUT_CHARS = 8000`, `getDefinitions()`, `get(name)`, `execute(name, args, ctx)`), `truncateOutput(text, maxChars)`。
- `src/tools/workspace-path.ts`: `resolveWorkspacePath(workspaceRoot, targetPath)`, `isProtectedEnvFile(filePath)` (`ALLOWED_ENV_FILES = Set(['.env.example', '.env.sample'])`)、内部ヘルパー `isWithinRoot` と `resolveRealCandidate`。
- `src/tools/read-file.ts`: `readFileTool` (`requiresConfirmation: false`, `execute`)。
- `src/tools/write-file.ts`: `writeFileTool` (`requiresConfirmation: true`, `execute`)。
- `src/tools/list-files.ts`: `listFilesTool` (`requiresConfirmation: false`, `DEFAULT_MAX_DEPTH = 3`, `IGNORED_NAMES = Set(['.git', 'node_modules', 'dist'])`, `collectEntries`, `toPosixRelative`, `execute`)。
- `src/types.ts`: `Tool`, `ToolDefinition`, `ToolParameterSchema`, `ToolParameterProperty`, `ToolParameterType`, `ToolContext`, `ToolResult`, `ConfirmHandler`。
- `consider/2026-12-30-cli-ui-ux.md` (status: `approved`, Sections 2.4–2.5 & 3): CLI 確認カードおよび端末サニタイズ契約を規定し、`issues/010`–`012` を参照している。

### 既存契約と制約
- **TypeScript、ESM、および外部依存ゼロ**:
  - モジュールは strict TypeScript、ESM の `.js` 相対インポート拡張子、および Node.js 組み込みモジュール (`node:fs`, `node:fs/promises`, `node:path`) を使用する。
  - `package.json` のランタイム依存は 1 つ (`"@google/genai": "^3.12.0"`) のみで、`ripgrep`、`glob`、`diff` ライブラリは一切インストールされていない。
- **ワークスペースルートおよびシンボリックリンク境界 (`src/tools/workspace-path.ts`)**:
  - `resolveWorkspacePath(workspaceRoot, targetPath)` は文字列以外のパスと `\0` バイトを拒否し、`resolvedRoot` と `resolvedTarget` を解決して、字句上の `isWithinRoot`（`win32` では大文字・小文字区別なし）を強制し、`isWithinRoot(fs.realpathSync(resolvedRoot), resolveRealCandidate(resolvedTarget))` を検証する。
- **`.env` 保護 (`src/tools/workspace-path.ts`)**:
  - `isProtectedEnvFile(filePath)` は `filePath` と `resolveRealCandidate(path.resolve(filePath))` の双方について `.env` および `.env.*`（大文字・小文字区別なしのベース名）をチェックし、`.env.example` と `.env.sample` のみを許可する。
  - `readFileTool` と `writeFileTool` は `isProtectedEnvFile` を強制している。`listFilesTool` は現在 `.env` エントリをフィルタしていない。
- **出力トランケーション (`src/tools/registry.ts`)**:
  - `ToolRegistry` は `maxOutputChars` のデフォルトを `8000` とし、すべてのツール出力／エラーを `truncateOutput(text, maxOutputChars)`（先頭 60% + 末尾 25%）でラップする。
- **`Tool`、`ToolResult` および `ConfirmHandler` の契約 (`src/types.ts`, `consider/2026-12-30-cli-ui-ux.md`)**:
  - `ConfirmHandler` のシグネチャは `(toolName: string, args: Record<string, unknown>) => Promise<boolean>` である（`toolName` と生の `args` のみを受け取り、`ToolContext` や事前計算された diff は受け取らない）。
  - `consider/2026-12-30-cli-ui-ux.md` は右開きの左バー確認カード（`┃`/`|`、幅 `[60, 100]` クランプ、PowerShell 5.1 向け ASCII フォールバック、ANSI CSI/OSC/ESC および C0/C1 制御文字を除去する `sanitizeTerminalText`）を定義している。
- **Windows CRLF、エンコーディングおよびパス正規化**:
  - `readFileTool` は `'utf8'` で読み込み `/\r?\n/` で分割する。`writeFileTool` は改行コードを正規化せず生の UTF-8 文字列を書き込む。相対出力パスには POSIX `/` 区切りを使う。

### 確認されたギャップ／未確定事項
- **`edit_file` および `grep` ツールの欠如**: `createDefaultTools()` は `list_files`, `read_file`, `write_file`, `run_command` のみを登録している。
- **確認時 diff プレビューのギャップ**: `ConfirmHandler` は `workspaceRoot` を受け取らず、`Tool` にも確認プレビュー用フックがない。`consider/2026-12-30-cli-ui-ux.md` は `write_file` と `run_command` のみに専用の確認カード描画を定義している（それ以外は汎用フォールバック）。
- **改行コードおよびバイナリファイルの扱い**: 部分編集時に CRLF と LF を保持するユーティリティや、再帰テキスト検索時にバイナリ／過大ファイルをスキップするユーティリティがまだ存在しない。
- **ディレクトリ走査とフィルタリング**: `listFilesTool` は `.git`, `node_modules`, `dist` を無視しシンボリックリンクディレクトリをスキップするが、`.env` ファイルのフィルタ、`.gitignore` の尊重、一致件数の上限設定は行っていない。

## 2. 仕様提案 (spec-ideator)

### 2.1 課題定義
現在 Takt は `list_files`, `read_file`, `write_file`, `run_command` のみを登録しているため、小さな修正でもモデルが `write_file` でファイル全体を書き直すことになり（出力トークンの浪費と上書きリスクの増大）、ワークスペース内のテキスト検索にも `run_command` や複数ファイルの `read_file` ループに頼らざるを得ない。また、`src/ui/renderer.ts` は現在 `write_file` と `run_command` に対してのみ確認カードを整形しており、部分ファイル編集に対するサニタイズ済み diff プレビューや `onToolCall` ペイロードの秘匿化が存在しない。

### 2.2 推奨する最小提案
`src/tools/` 配下に依存ゼロのワークスペースツール 2 つ（`edit_file`, `grep`）を追加して両方を `createDefaultTools()` に登録し、`src/ui/renderer.ts` にサニタイズ済み・上限付きのミニ diff 確認カードと `edit_file` 引数秘匿化を追加する — 新規ランタイム依存ゼロ、`ConfirmHandler`/`Tool`/`AgentLoop` の変更ゼロ。

#### A. `edit_file` ツール (`src/tools/edit-file.ts`)
- `name`: `'edit_file'`, `requiresConfirmation: true`。パラメータ: `path`（空でない文字列）, `target`（空でない文字列）, `replacement`（文字列、`""` 可）, `replaceAll?`（厳密な boolean、デフォルト `false`）。
- バリデーションとセキュリティ: `resolveWorkspacePath` + `isProtectedEnvFile`。読み込み前に `fs.stat` を実行し、存在しない (`ENOENT`)、`!stats.isFile()`、`stats.size > MAX_EDIT_FILE_BYTES` (`1 MB`) を拒否する。単一 `Buffer` を読み込み、バイナリを拒否 (`buf.subarray(0, 8192).includes(0)`) し、Shift-JIS や Latin-1 が文字化けせず明示的に失敗するよう `new TextDecoder('utf-8', { fatal: true })` でデコードする。先頭の UTF-8 BOM (`\uFEFF`) がファイルにあり `target` に含まれていない場合は保持する。
- EOL（改行コード）の扱い: 改行 0 個 -> そのまま、純粋な CRLF -> `\r\n` に正規化、純粋な LF -> `\n` に正規化、混在または単独 `\r` -> そのまま。
- 変更なしの編集 (`effectiveTarget === effectiveReplacement`) を拒否する。`indexOf` を `idx + effectiveTarget.length` で進めながら重複しない出現回数をカウントする（`0` -> エラー、`>1 && !replaceAll` -> エラー）。`$` に影響されないリテラル置換 (`slice` / `split().join()`) を行う。
- 出力: `'Edited <relPath> (<count> replacement(s), -<removedLines>/+<addedLines> lines)'`（各行数は `count` 倍する）。

#### B. 確認時の Diff プレビューとトレース秘匿化 (`src/ui/renderer.ts`)
- `formatConfirmCard()` 内は純粋・同期処理かつディスク I/O ゼロとする（`target`/`replacement` が文字列でない場合はサニタイズ済み汎用コンパクト引数へフォールバック）。
- **分割前にサニタイズ**: `\n` で分割する*前*に、元の `target` と `replacement` 全体に対して `sanitizeTerminalText(raw, { preserveNewlines: true })` を実行する（インデントを保持しつつ複数行にまたがる OSC/DCS/CSI と制御文字を無害化する）。
- 右開き左バーカード（`┃`/`|`、ヘッダーと `- ` は `danger`、`+ ` は `ok`、注記は `warn`、バーは `muted`、プレーン ASCII フォールバック）:
  - 冒頭に合計行数サマリー (`diff: -N / +M lines`) を表示する。空の `replacement === ''` では `+0 lines` を表示し、空の `+ ` 行は出さない。
  - `replaceAll === true` の場合は `warn` スタイルの `mode: replaceAll (ALL occurrences in file — count unknown before execution)` を描画する。
  - 各側を `MAX_DIFF_SIDE_LINES = 10` 行で打ち切り、`warn` スタイルの `... (+K more lines omitted)` を表示する。行幅は `caps.columns` で打ち切り、`warn` スタイルの `... [truncated]` を表示する。
- `redactArgsForPreview()` を拡張し、`edit_file` の `target` と `replacement` を `"<N lines, M bytes>"` に秘匿化する。

#### C. `grep` ツール (`src/tools/grep.ts`)
- `name`: `'grep'`, `requiresConfirmation: false`。`createGrepTool({ now? })` + `grepTool`。
- 厳密な引数バリデーション: `pattern`（空でない文字列）, `path?`（デフォルト `'.'`）, `isRegex?`（厳密な boolean、デフォルト `false`）, `ignoreCase?`（厳密な boolean、デフォルト `false`）, `maxMatches?`（`>= 1` の有限数値 -> 切り捨てて `[1, 100]` にクランプ、それ以外は `{ ok: false }`）。
- **直接ターゲット vs 再帰走査**: 直接指定された `path` ターゲットでは、境界外脱出、`.env`、存在しない、`> 512 KB`、またはバイナリの場合に `{ ok: false }` を返す。再帰走査では `.git`/`node_modules`/`dist` を無視し、シンボリックリンクディレクトリには再帰せず、エントリごとの `resolveWorkspacePath`/`isProtectedEnvFile`/`stat`/`readFile` を `try/catch` で囲んで境界外脱出、`.env` ターゲット、破損リンク、読み取り不可、過大 (`> 512 KB`)、またはバイナリファイル（単一 Buffer 先頭 8192 バイトの NUL チェック）を黙ってスキップする。
- **行分割・正規表現・リソース境界**: `/\r\n|\r|\n/` で行分割する。`isRegex: true` の場合は長さ `> 256` と数値後方参照 (`/\\[1-9]/`) を拒否し、`try/catch` 内で `new RegExp(pattern, ignoreCase ? 'i' : '')` をコンパイルする（`'g'` なし）。マッチング前に行を `2000` 文字でスライスし、スニペット上限は `200` 文字、`MAX_FILES_SCANNED = 2000`、`MAX_SCAN_MS = 5000` とする。
- ソート済みの決定論的出力 (`<posixRelPath>:<line>: <snippet>`)、一致 0 件時は `'(no matches found)'`、`maxMatches`・`MAX_FILES_SCANNED`・`MAX_SCAN_MS` のいずれかで走査を早期終了した場合は常に `truncated: true` + 明示的な上限フッターを返す。

### 2.3 Non-Goals（スコープ外）
- 外部依存の追加なし (`ripgrep`, `diff`, `fast-glob`, `.gitignore` パーサー不使用)。
- `edit_file` の複数ハンクパッチ、あいまい一致、unified-diff パーサーなし。確認プレビューでのディスク読み込みによる周辺コンテキスト表示なし。
- `grep` の glob フィルタや `-A/-B/-C` コンテキスト行なし。`list_files`, `ToolRegistry`, `AgentLoop`, `ConfirmHandler` への変更なし。

### 2.4 トレードオフ
- 引数由来のミニ diff により `renderer.ts` での非同期ディスク I/O を避けつつ `ConfirmHandler` を維持できる。`replaceAll` で一致数が事前不明な点は明示的な `warn` 注記で警告する。
- `edit_file` のパスベース TOCTOU ウィンドウは既存の `write_file`/`read_file` と同等（シングルユーザーのローカル CLI として許容範囲）。
- シングルスレッド V8 `RegExp` vs RE2: リテラルモード（`isRegex: false`、デフォルト）は $O(n)$ である。`isRegex: true` ではパターン長／後方参照／行スライス／ファイル数／時間の上限でリスクを低減するが、依存ゼロのため `< 2000` 文字の 1 行に対する病的なネスト量指定子は `MAX_SCAN_MS` を超えてイベントループをブロックし得る。

### 2.5 大まかな Issue 分割（3 Issues、各 Issue <= 5 対象ファイル。Issue 011 はすでにディスク上に存在）
1. **Issue 1 — `edit_file` ワークスペースツール**（2 ファイル: `src/tools/edit-file.ts`, `tests/edit-file.test.ts`、Issue 2 と並列可能）。
2. **Issue 2 — `grep` ワークスペース検索ツール**（2 ファイル: `src/tools/grep.ts`, `tests/grep.test.ts`、Issue 1 と並列可能）。
3. **Issue 3 — デフォルトツール登録と `edit_file` Diff プレビュー／秘匿化**（5 ファイル: `src/tools/index.ts`, `src/ui/renderer.ts`, `tests/tools.test.ts`, `tests/ui.test.ts`, `README.md`。Issues 1 & 2 に依存）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
ROI が高く 3 つの Issue（各 `<= 5` ファイル）にうまく分割されているが、Section 2 には具体的なセキュリティ、端末なりすまし、OOM／エンコーディング、およびエッジケースのギャップがある。

- **必要性・スコープの確認**:
  - 現時点で必要であり、クリーンな 3-Issue 分割（2 + 2 + 5 ファイル、新規依存ゼロ、`ConfirmHandler`/`Tool`/`AgentLoop` の破壊的変更ゼロ）になっている。なお Issue 011 (`src/ui/renderer.ts`) はすでにディスク上に存在する。
- **セキュリティ・トークン経済性への影響**:
  - **HIGH — 確認カード diff のなりすまし、切り詰めによる盲点、および `replaceAll` リスク**:
    - `\n` で分割する*前*に、元の `target`/`replacement` 全体を `sanitizeTerminalText(raw, { preserveNewlines: true })` でサニタイズすること（インデントを保持しつつ複数行 OSC/DCS を無害化する）。
    - 省略された行 (`... (+K more lines omitted)`) や切り詰められた行末 (`... [truncated]`) を `warn` スタイルで明確に表示し、`replaceAll: true` は明示的な `warn` 注記 (`ALL occurrences — count unknown before execution`) で強調すること。
  - **HIGH — `edit_file` のサイズ上限および fatal UTF-8 / BOM**:
    - 単一 `Buffer` 読み込み（8192 バイト NUL チェック）の前に `MAX_EDIT_FILE_BYTES = 1024 * 1024` (1 MB) + `stats.isFile()` チェックを追加すること。Shift-JIS や Latin-1 ファイルが文字化けせず明確に失敗するよう `new TextDecoder('utf-8', { fatal: true })` でデコードすること。Windows PowerShell ファイルの先頭 UTF-8 BOM (`\uFEFF`) を保持すること。パスベースの TOCTOU トレードオフを明記すること。
  - **HIGH — `grep` のシンボリックリンク走査および ReDoS の誠実な記述**:
    - 直接ターゲットの拒否（境界外脱出/`.env`/バイナリ/`> 512 KB` での `{ ok: false }`）と走査時の黙殺スキップ（シンボリックリンク／読み取りエラー周りの `try/catch`）を区別すること。
    - 「安全な正規表現」という表現を「正規表現とリソース境界」に改め、シングルスレッド JS の ReDoS トレードオフを正直に記述すること（デフォルトのリテラル `isRegex: false` は $O(n)$）。`maxMatches` を厳密に検証（`< 1` や非有限値は `{ ok: false }`、上限 `100` にクランプ）し、`/\r\n|\r|\n/` で分割し、`maxMatches`・`MAX_FILES_SCANNED`・`MAX_SCAN_MS` で早期終了した際は `truncated: true` + 注記を返すこと。
- **簡素化の提案**:
  - 3-Issue（`2 + 2 + 5` ファイル）分割を維持したまま、上記の `edit_file`, `renderer.ts`, `grep` 契約の厳格化を適用すること。

### Pass 2 — Verdict: APPROVE
Pass 1 のすべての `REVISE` 要件（`edit_file` の 1 MB 上限 + `stats.isFile()` + 単一 Buffer NUL チェック + fatal UTF-8 + BOM 保持 + EOL/TOCTOU ルール、`renderer.ts` の分割前サニタイズ + `replaceAll`/省略/切り詰め警告 + 非文字列フォールバック、`grep` の直接 vs 走査シンボリックリンク処理 + 厳密な `maxMatches`/boolean 検証 + `/\r\n|\r|\n/` 分割 + 早期終了 `truncated: true` フッター + 誠実な ReDoS トレードオフ）が、依存ゼロの 3-Issue（`2 + 2 + 5` ファイル）スコープ内でクリーンに解消されている。人間の Go / No-Go 判断に進める状態である。
- **Issue への引き継ぎ事項**: `write_file`/`run_command` との視覚的一貫性のため `edit_file` 確認カードでも `styles.danger(sym.bar)` を維持すること、`edit_file` と `renderer.ts` で末尾改行の `countLines` を揃えること、`grep` のファイルターゲットで `stats.isFile()` を確認すること。

## 4. 人間による判断 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` Pass 2 の `APPROVE` 後、ユーザーが全 5 件の仕様を承認 (`Go`) したため。
- **昇格された成果物**:
  - `issues/016-edit-file-tool.md`
  - `issues/017-grep-tool.md`
  - `issues/021-register-edit-grep-and-diff-preview.md`
