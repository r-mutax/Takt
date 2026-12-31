# Spec Exploration: 共通 `.gitignore` / `.taktignore` ワークスペース除外フィルタ

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: workspace-ignore
- **Related Issues**: issues/041-workspace-ignore-core.md, issues/042-list-files-ignore-and-security.md, issues/043-grep-glob-ignore-integration.md

## 1. Research Notes (spec-researcher)

### 影響を受けるコードパス
- `src/tools/list-files.ts`: `IGNORED_NAMES = Set(['.git', 'node_modules', 'dist'])`, `collectEntries`, `listFilesTool`（`capability: 'read'`）
- `src/tools/grep.ts`: `IGNORED_NAMES = Set(['.git', 'node_modules', 'dist'])`, `traverseDir`, `createGrepTool` / `grepTool`
- `issues/031-glob-tool.md` (`src/tools/glob.ts`, `src/tools/glob-matcher.ts`): 同じく `.git`, `node_modules`, `dist` のみ除外する前提（`.gitignore` は 031 の Non-Goals）
- `src/tools/workspace-path.ts`: `resolveWorkspacePath`, `resolveContainedPath`, `isProtectedEnvFile`
- `.gitignore`, `package.json`: 外部依存ゼロ（`@google/genai` のみ）、Node `>= 20` 互換維持

### 既存の契約・制約
- 外部依存ゼロ・Strict TS・ESM `.js`・Node `>= 20` 互換（VS Code 拡張バンドル対応）
- `resolveWorkspacePath` + `isProtectedEnvFile`（`.env` / `.env.*` は `.env.example`/`.env.sample` 以外を symlink 解決後も含めて保護）
- 走査上限・決定性: `list_files` (`maxDepth=3`), `grep` (`MAX_FILES_SCANNED=2000`, `MAX_SCAN_MS=5000`), `glob` (`MAX_ENTRIES_SCANNED=5000`, `MAX_SCAN_MS=5000`, ReDoS ゼロの純粋マッチャー)

### 確認済みのギャップ / 未確定事項
1. `IGNORED_NAMES` が `list_files` / `grep` / `glob` に重複定義され、`.gitignore` や `.taktignore` を読む共有フィルタが存在しない。
2. サポートする `.gitignore` / `.taktignore` 構文範囲（`#` コメント、末尾 `/`、先頭 `/`、`**`、`!` 否定、ルートのみ vs ネスト）、ReDoS 回避、Windows 大文字小文字の扱いが未定義。
3. 否定パターン（`!.env`, `!.git`）で `isProtectedEnvFile` や `.git` 無視が無効化されない保証、および `.gitignore`/`.taktignore` 読み込み時の symlink 脱出・過大ファイル・大量ルール DoS 防御が必要。
4. `list_files` の既存走査は現在 `isProtectedEnvFile` / 子 symlink チェックを行っていない。`path` 引数で無視ディレクトリを明示指定された場合の挙動も整理が必要。

## 2. Spec Proposal (spec-ideator)

### 問題定義
`src/tools/list-files.ts`・`src/tools/grep.ts`・`src/tools/glob.ts` に `IGNORED_NAMES = Set(['.git', 'node_modules', 'dist'])` が重複定義されており、リポジトリ固有の `.gitignore` / `.taktignore` による除外が効かず不要な出力でトークンを浪費している。さらに、`list_files` は `isProtectedEnvFile` 検証および `isSymbolicLink()` 優先判定が未実装であり、`grep` も `isDirectory()` を `isSymbolicLink()` より先に判定しているうえ、`isProtectedEnvFile` が末尾 basename のみ検査するため、`.env/` ディレクトリ配下や `.git` 向け symlink による迂回を許すセキュリティ境界の不揃いが存在する。

### 推奨最小設計 (`src/tools/workspace-ignore.ts`)
`workspace-ignore.ts` は `src/tools/index.ts` から再エクスポートしないツール内部モジュールとして実装する。

1. **4層評価と Layer 0 実パス全セグメント検査（不変セキュリティ下限）**:
   - **Layer 0（不変下限 — `!` 否定で絶対に解除不可）**: 相対 POSIX パスの**全セグメント**のいずれかが `.git`（大文字小文字非区別）または `isProtectedEnvBasename(seg)`（`src/tools/workspace-path.ts` から export）に該当する場合、常にブロック・除外する。`.env.example` / `.env.sample` は上位ディレクトリが `.git`/`.env` でない限り許可を維持する。
   - **実パス検証**: 全 3 ツールの起点 `path` および走査中に遭遇した symlink エントリは、`resolveWorkspacePath` に加え、**lexical パスと `realpath` 解決後パス（`realRoot` 相対）の双方の全セグメント**で Layer 0 を検査し、`git-link -> .git` や `secret.txt -> .env/creds.txt` を確実に遮断する。
   - **Layer 1（既定ベースライン — `!` で上書き可）**: `node_modules`, `dist` を **ともに `dirOnly: false`**（現行 `IGNORED_NAMES` 互換）として先頭に積む。
   - **Layer 2**: ルート `.gitignore`（上から順）。
   - **Layer 3**: ルート `.taktignore`（`.gitignore` の後）。
   - 評価は Layer 0 該当で即 `true`、それ以降は **last-matching-rule wins**。

2. **ignore ファイルの安全な読み込みと DoS 防御**:
   - 事前の `fs.stat` 呼出を廃止（TOCTOU 回避）し、`resolveContainedPath(resolvedRoot, filename)` + Layer 0 実パス全セグメント検査 → `fs.open(candidatePath, 'r')` → `handle.stat().isFile()` → `MAX_IGNORE_FILE_BYTES + 1`（`64 KiB + 1`）固定長ループ読取を行う。
   - `64 KiB` 超過時は `truncated = true` とし、`Buffer` 上で先頭 `64 KiB` 以内の最終 `0x0a` (`\n`) 直前までスライスした後に UTF-8 デコード（マルチバイト分断・不完全末尾行回避）、先頭 BOM 除去、`/\r?\n/` 分割。`truncated` はテスト用メタデータに留めツール出力へ露出しない。
   - `MAX_IGNORE_RULES = 500`（`.taktignore` を先に計上し残予算で `.gitignore` をパース後に `[...baseline, ...gitignoreRules, ...taktignoreRules]` 結合）。末尾空白/タブ除去、空行・`#` 行・`> 256` 文字・`\0` 行はスキップ。

3. **Zero-ReDoS 構文評価とマッチング厳密化**:
   - 先頭 `!` 否定、末尾 `/` ディレクトリ限定（`dirOnly: true`）、先頭 `/` または内部 `/` でルートアンカー、裸パターンは任意深さ単一セグメント一致、`*` / `?` / `**` をサポート。Windows でもパターン内の `\` は `/` に変換せず**リテラル扱い**。`src/tools/glob-matcher.ts` と同じ `RegExp` 不使用 2 ポインタ反復アルゴリズムを共有（`caseInsensitive` は既定 `process.platform === 'win32'`）。
   - **末尾 `/**` 厳密化**: `dist/**` 等は親ディレクトリ自身（`dist`）にマッチさせず、配下（1 セグメント以上後続）のみにマッチさせる。
   - **`!dist` vs `!dist/`**: `!dist/`（`dirOnly: true`）はディレクトリ `dist` のみ再包含、`!dist`（`dirOnly: false`）はファイル・ディレクトリ双方を再包含。除外された親配下の子単独否定では復活しない（gitignore 準拠）。
   - **評価 API**: `isSecurityBlocked(relPosix)`, `isEntryIgnored(relPosix, isDir)`, `isIgnored(relPosix, isDir)`（上位祖先から `isEntryIgnored(ancestor, true)` を順に評価し最初の `true` で短絡返却）。

4. **明示的 `path` 引数と 3 ツール統合**:
   - 全 3 ツールで起点 `path` に lexical / `realpath` 双方の全セグメント Layer 0 検査を適用し該当時は `{ ok: false }`。非セキュリティ除外対象（例: `path: 'dist'` や単一ファイル `dist/out.js`）は探索・検索を許可し子エントリから `isEntryIgnored` 適用。
   - `list_files`（Issue B）: `IGNORED_NAMES` を置換、`.env`/`.git` 起点 `{ ok: false }`、`.env.example`/`.env.sample` 維持、`isSymbolicLink()` 優先判定（symlink ディレクトリ/junction 非再帰、安全ファイル symlink のみ Layer 0 実パス + `isProtectedEnvFile` 通過後に出力）、`compareCodepoints` ソート。
   - `grep` / `glob`（Issue C）: `IGNORED_NAMES` を置換、`grep` も `isSymbolicLink()` を `isDirectory()` より先に判定へ統一、両ツールで Layer 0 実パス全セグメント検査を統合。

### Non-Goals
- ネスト `.gitignore`/`.taktignore`、`.git/info/exclude`、グローバル gitignore、`git check-ignore` 起動、文字クラス `[a-z]`、extglob、バックスラッシュエスケープ、ファイル監視／キャッシュ、`read_file`/`write_file`/`edit_file` 適用、`includeIgnored` パラメータ追加。

### Trade-Offs
- ルート限定で追加 I/O 最大 2 ファイル（サブディレクトリ調整はルート `.taktignore` で代替）。
- `dist/**` 系直接一致ルールは `path: 'dist'` 明示指定時の子エントリにも一致（必要時は `!dist/**` で解除）。
- `tests/grep.test.ts` の `fs/promises` スパイは `.gitignore`/`.taktignore` 読込時の `ENOENT` を許容するよう整合させる。

### Rough Issue Split (`<= 5` files / issue)
1. **Issue A — 共通 `workspace-ignore` モジュール実装** (4 files: `src/tools/workspace-path.ts`, `src/tools/glob-matcher.ts`, `src/tools/workspace-ignore.ts`, `tests/workspace-ignore.test.ts`)
2. **Issue B — `list_files` 統合 ＆ `.env`/`.git`/symlink セキュリティ修正** (2 files: `src/tools/list-files.ts`, `tests/tools.test.ts`)
3. **Issue C — `grep` ＆ `glob` 統合（`grep` symlink 判定統一含む）** (4 files: `src/tools/grep.ts`, `src/tools/glob.ts`, `tests/grep.test.ts`, `tests/glob.test.ts`)

## 3. Spec Review (spec-reviewer)

### Pass 1 — Verdict: REVISE
共通化とセキュリティ統一の必要性は妥当だが、実パス経由の `.git`/`.env` symlink 迂回、末尾 `/**` の親マッチ、`fs.open` TOCTOU、および Windows 固有入力処理を修正する必要がある。

- **必要性・スコープ確認**:
  - 3 Issue 分割・外部依存ゼロ・ルート限定・キャッシュなしは適切。`workspace-ignore.ts` は `src/tools/index.ts` から再エクスポートしない内部モジュールに留め、`truncated` はテスト用メタデータとしてツール出力へ露出しない。
- **セキュリティ・トークン経済性への影響**:
  - **要修正 — `.git` / `.env` ディレクトリへの symlink 迂回**: `resolveWorkspacePath` は lexical パスを返し `isProtectedEnvFile` は末尾 basename のみ検査するため、`git-link -> .git` や `secret.txt -> .env/creds.txt` をすり抜ける。起点 `path` および symlink エントリは lexical パスと `realpath` 解決後パス（`realRoot` 相対）の**双方の全セグメント**で `.git`（大文字小文字非区別）および `isProtectedEnvBasename(seg)` を検査すること。
  - **要修正 — `fs.open` TOCTOU と 64 KiB 境界**: `stat.isFile()` 事前呼出を廃止し、`resolveContainedPath` + Layer 0 実パス検査 → `fs.open(..., 'r')` → `handle.stat().isFile()` → `MAX_IGNORE_FILE_BYTES + 1` 固定長読取（超過時は `Buffer` 上の最終 `0x0a` でスライス後に UTF-8 デコード、先頭 BOM 除去、`/\r?\n/` 分割）へ統一する。
- **簡素化・厳密化の提案**:
  - 末尾 `/**`（例: `dist/**`）は親ディレクトリ自身（`dist`）にマッチさせず配下のみマッチ。
  - `isIgnored(relPosix, isDir)` は上位祖先から `isEntryIgnored(ancestor, true)` を順に評価し最初の `true` で短絡返却。
  - Layer 1 ベースライン（`node_modules`, `dist`）の `dirOnly` 属性・`!dist` vs `!dist/` の挙動・Windows の `\` リテラル扱い・末尾空白/空行ルールを明文化。
  - `list_files` は `.env`/`.git` 起点を `{ ok: false }` 返却・symlink ディレクトリ非再帰・`.env.example` 維持とし、`grep` も Issue C で `isSymbolicLink()` 優先判定へ統一。

### Pass 2 — Verdict: APPROVE
Pass 1 のセキュリティ境界・TOCTOU・構文厳密化・ツール横断の一貫性に関する指摘が漏れなく反映され、3 Issue（4 / 2 / 4 files）の最小設計として Go / No-Go 判断へ進める状態。
- 実装時留意点: `64 KiB` 超過時に先頭 `64 KiB` 内に `0x0a` が不在の場合は `lastIndexOf(0x0a) === -1` で空スライス扱いとし、切れた symlink（`ENOENT`）は走査全体を中断せず安全にスキップする。

## 4. Final Specification (最終決定仕様)

- **最終スコープ・概要**:
  - `list_files` / `grep` / `glob` の 3 ツールに重複する `IGNORED_NAMES` を廃止し、ルート `.gitignore`・`.taktignore` をサポートする外部依存ゼロ・Zero-ReDoS の共通内部モジュール `src/tools/workspace-ignore.ts`（`src/tools/index.ts` から非再エクスポート）へ統一する。あわせて `list_files` / `grep` の symlink・`.env`・`.git` セキュリティ境界を統一する。
- **確定コントラクト・挙動**:
  - **4層評価（Layer 0 即 `true`、以降は last-matching-rule wins）**:
    - Layer 0（不変下限 — `!` 否定不可）: 相対 POSIX パス全セグメントのいずれかが `.git`（大文字小文字非区別）または `isProtectedEnvBasename(seg)`（`src/tools/workspace-path.ts` から export）該当なら常にブロック（`.env.example` / `.env.sample` は維持）。
    - Layer 1（既定ベースライン — `!` 上書き可）: `node_modules`, `dist`（ともに `dirOnly: false`）。
    - Layer 2: ルート `.gitignore` / Layer 3: ルート `.taktignore`。
  - **構文と Zero-ReDoS マッチング**: `#` コメント、末尾空白/タブ除去、先頭 `!`、末尾 `/`（`dirOnly: true`）、先頭/内部 `/` でルートアンカー、裸パターンは単一セグメント一致、`*`/`?`/`**` を `glob-matcher.ts` 共有の 2 ポインタ反復アルゴリズム（`RegExp` 不使用）で評価。末尾 `/**`（例: `dist/**`）は親自身にマッチさせず配下のみ一致。Windows でもパターン内 `\` はリテラル扱い。
  - **評価 API**: `isSecurityBlocked(relPosix)`, `isEntryIgnored(relPosix, isDir)`, `isIgnored(relPosix, isDir)`（上位祖先から `isEntryIgnored(ancestor, true)` で短絡評価）。`truncated` はテスト用メタデータに留め `ToolResult.output` へ露出しない。
  - **明示的 `path` 引数 & 3 ツール統合**: 起点 `path` が Layer 0 該当なら `{ ok: false }`。非セキュリティ除外対象（例: `path: 'dist'` や単一ファイル `dist/out.js`）は探索・検索を許可し子エントリから `isEntryIgnored` 適用。全 3 ツールで `entry.isSymbolicLink()` を `entry.isDirectory()` より先に判定し、symlink ディレクトリ / Windows junction は非再帰、切れた symlink（`ENOENT`）は走査を中断せずスキップ。
- **セキュリティ・トークン効率の不変条件**:
  - 起点 `path`・走査中 symlink・ignore ファイル読込のすべてで、`resolveWorkspacePath` / `resolveContainedPath` に加え **lexical パスと `realpath` 解決後パス（`realRoot` 相対）の双方の全セグメント**へ Layer 0 を適用し、`git-link -> .git` や `secret.txt -> .env/creds.txt` 迂回を遮断。
  - ignore ファイル読込は事前 `fs.stat` を廃し `fs.open(..., 'r')` → `handle.stat().isFile()` → `MAX_IGNORE_FILE_BYTES + 1`（`64 KiB + 1`）固定長読取。超過時は `Buffer` 上の最終 `0x0a` 境界（`-1` なら空スライス）でカット後に UTF-8 デコード・BOM 除去・`/\r?\n/` 分割。`MAX_IGNORE_RULES = 500`（`.taktignore` 優先計上）、`MAX_PATTERN_LENGTH = 256`（`\0`/超過行スキップ）。
  - 追加 I/O は最大 2 ファイルのみ・常時ロードプロンプト増加ゼロ・オフラインテスト完結。
- **Non-Goals（対象外）**:
  - ネスト `.gitignore`/`.taktignore`、`.git/info/exclude`、グローバル gitignore、`git check-ignore` 起動、文字クラス `[a-z]`、extglob、バックスラッシュエスケープ、キャッシュ／監視、`read_file`/`write_file`/`edit_file` 適用、`includeIgnored` パラメータ追加。
- **Issue 分割案**（3本、各 `<= 4` files）:
  1. **Issue A** — 共通 `workspace-ignore` モジュール実装（4 files: `src/tools/workspace-path.ts`, `src/tools/glob-matcher.ts`, `src/tools/workspace-ignore.ts`, `tests/workspace-ignore.test.ts`）
  2. **Issue B** — `list_files` 統合 ＆ `.env`/`.git`/symlink セキュリティ修正（2 files: `src/tools/list-files.ts`, `tests/tools.test.ts`）
  3. **Issue C** — `grep` ＆ `glob` 統合（`grep` symlink 判定統一含む）（4 files: `src/tools/grep.ts`, `src/tools/glob.ts`, `tests/grep.test.ts`, `tests/glob.test.ts`）

## 5. Human Decision (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - ユーザーより Go 承認（2026-12-31）。
- **Promoted Artifacts**:
  - `issues/041-workspace-ignore-core.md`
  - `issues/042-list-files-ignore-and-security.md`
  - `issues/043-grep-glob-ignore-integration.md`
