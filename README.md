# Takt

Gemini API (`@google/genai`) を利用する、最小構成かつトークン効率重視の CLI コーディングエージェントです。

## 主な特徴

- **Gemini API 対応**: デフォルトモデル `gemini-2.5-flash`（`TAKT_MODEL` や `-m` で変更可能）。
- **ワークスペース境界ガード**: ファイル操作はカレントワークスペース内に限定（symlink / `realpath` による脱出も防止）し、`.env` / `.env.*` の読み書きをブロック（`.env.example` / `.env.sample` を除く）。
- **実行モード (`--mode` / `/mode`)**: `default`（読み書き・コマンド実行・ネットワーク）、`no-exec`（コマンド実行を禁止）、`readonly`（読み取り専用）を切り替え可能。`readonly` / `no-exec` は `-y` / `--yes` より常に優先されます。
- **プロジェクト文脈とプリセット (`--preset` / `--no-context`)**: `AGENTS.md` と `.agents/skills/*/SKILL.md` を自動検出し、システムプロンプトプリセットを切り替え可能。
- **実行前確認プロンプト**: ファイルを変更する `write_file`・`edit_file`、シェルを実行する `run_command`、オプトインの `web_search`・`web_fetch` は実行前に `[y/N]` で確認（`-y` / `--yes` で自動承認可能。パイプ入力などの非 TTY 環境では確認を拒否してフェイルクローズします）。
- **トークン予算と出力制限**: セッション単位の `--token-budget`（デフォルト `50000`）、ターンあたりの `--max-steps`（デフォルト `10`）、ツール出力の自動切り詰め（先頭 60% + 末尾 25% を保持、デフォルト `8000` 文字）を内蔵。

## 前提条件

- **Node.js**: v24 以上
- **Gemini API キー**: Google AI Studio で取得した `GEMINI_API_KEY`

## セットアップ & インストール

```bash
npm install
npm run build
```

API キーを設定します（`.env` は Git にコミットしないでください）。

```bash
cp .env.example .env
# .env 内の GEMINI_API_KEY=... を自分のキーに書き換える
```

グローバルに `takt` コマンドとして実行したい場合は、`npm run build` 後にリンクします。

```bash
npm link
takt --help
```

## 使い方

### ヘルプ表示

```bash
takt --help
```

ビルドせずに開発モードで直接実行する場合は `npm run dev -- --help` を使用できます。

### ワンショット実行 (`-p` / `--prompt`) と標準入力パイプ

```bash
takt -p "package.json のスクリプトを要約して"
takt -m gemini-2.5-flash -y -p "テストを実行して結果を教えて"
takt --mode readonly -p "src/cli.ts の構成を説明して"
git diff | takt -p "変更点を要約して"
```

標準入力をパイプで渡す場合は `-p` / `--prompt` が必須です（`-p` なしのパイプ入力はエラーで終了します）。標準入力の読み取りは最大 `128 KiB`（プロンプト埋め込みは最大 `16,000` 文字）に制限され、超過時は内容を表示せずに `stderr` へ切り詰め通知を出力します。パイプ実行時に確認が必要なツールを実行したい場合は `-y` / `--yes` を指定してください。

### 対話モード (REPL)

引数なしで起動すると対話モードになります。

```bash
takt
```

REPL 内で使えるスラッシュコマンド:

| コマンド | 説明 |
| :--- | :--- |
| `/help` | REPL コマンド一覧を表示 |
| `/mode [mode]` | 現在の実行モードを表示、または切り替え（`default` / `no-exec` / `readonly`） |
| `/skills` | 検出されたスキル一覧を表示 |
| `/usage` | 直前ターンおよびセッション累計のトークン使用量と残予算を表示 |
| `/clear` | 会話履歴をクリア（セッション累計トークン数は保持） |
| `/compact [focus]` | 会話履歴を要約してコンテキストを圧縮（任意で焦点プロンプトを指定可） |
| `/save [name] [--force]` | 会話履歴を `.takt/sessions/<name>.json` に保存（`name` 省略時は `latest`、既存時は `--force` が必要） |
| `/load [name]` | 保存済みセッション一覧を表示、または指定セッションの会話履歴を復元（トークン累計は引き継がない） |
| `/exit` | REPL を終了（エイリアス: `/quit`） |

### セッションの保存と再開 (`--resume`, `/save`, `/load`)

会話履歴はワークスペース内の `.takt/sessions/<name>.json` にオプトインで保存されます（初回保存時に `.takt/.gitignore` が自動作成され、Git への誤コミットを防ぎます）。

```bash
# 対話セッションを保存・一覧・復元
takt> /save my-task
takt> /load
takt> /load my-task

# 保存済みセッションを復元して起動（-p / REPL 両対応）
takt --resume my-task
takt --resume my-task -p "続きの作業を要約して"
```

- `/load` および `--resume` は会話履歴のみを復元し、現在の `TokenTracker`（残予算）や `--mode` / `--preset` は上書きしません。
- セッションサイズが `64 KiB` を超える場合や生ツール呼び出し履歴を含む場合、または復元時の概算トークン数が `--token-budget` の 50% を超える場合は `/compact` の実行を推奨する警告が表示されます（ハード上限は `256 KiB`）。

### CLI オプション一覧

設定の優先順位は **CLI フラグ > 環境変数 > `.env` ファイル > デフォルト値** です。

| オプション | 説明 | デフォルト |
| :--- | :--- | :--- |
| `-p, --prompt <text>` | 単一プロンプトを実行して終了（ワンショットモード） | - |
| `-m, --model <name>` | 使用する Gemini モデル名（環境変数 `TAKT_MODEL` でも指定可） | `gemini-2.5-flash` |
| `--mode <mode>` | 実行モード（`default`, `no-exec`, `readonly`） | `default` |
| `--preset <name>` | システムプロンプトプリセット名（環境変数 `TAKT_PRESET` でも指定可） | `default` |
| `--no-context` | `AGENTS.md` およびスキル検出を無効化 | `false` |
| `--web-search` | オプトインの `web_search` ツールを有効化（`-y` / `--yes` と併用すると外部への Google Search クエリも確認なしで自動承認されます） | `false` |
| `--web-fetch` | オプトインの `web_fetch` ツールを有効化（`-y` / `--yes` と併用すると外部 URL の取得も人間の URL レビューなしで自動承認されます） | `false` |
| `--max-steps <n>` | 1 ターンあたりの最大ツール呼び出しステップ数 | `10` |
| `--token-budget <n>` | セッション全体のトークン予算上限 | `50000` |
| `--max-output-chars <n>` | 切り詰め前のツール出力最大文字数 | `8000` |
| `--resume <name>` | `.takt/sessions/<name>.json` から会話履歴を復元して開始（`-p` / REPL 両対応） | - |
| `-y, --yes` | `write_file` / `edit_file` / `run_command` / `web_search`（`--web-search` 有効時） / `web_fetch`（`--web-fetch` 有効時）の実行確認を自動承認 | `false` |
| `--no-color` | カラー出力（ANSI エスケープシーケンス）を無効化 | `false` |
| `-v, --version` | バージョン番号を表示して終了 | `false` |
| `-h, --help` | ヘルプを表示して終了 | `false` |

### 利用可能なツール

デフォルトで以下のワークスペース限定ツールが登録されます（`.env` / `.env.*` の読み書き・検索はブロック、`.env.example` / `.env.sample` は許可）。

| ツール | 役割 | 実行前確認 |
| :--- | :--- | :--- |
| `list_files` | ワークスペース内のファイル・ディレクトリ一覧を取得 | 不要 |
| `read_file` | ファイル内容を行範囲指定付きで読み取り | 不要 |
| `grep` | 文字列または正規表現でワークスペース内のテキストを検索 | 不要 |
| `glob` | POSIX glob パターン（`*`, `?`, `**`, `{a,b}`）でワークスペース内のファイルを再帰検索 | 不要 |
| `write_file` | ファイルの作成・上書き保存 | 必要 |
| `edit_file` | 既存ファイルの一部を差分プレビュー付きで検索置換 | 必要 |
| `run_command` | ワークスペース内でシェルコマンドを実行 | 必要 |
| `load_skill` | 検出された `SKILL.md` の指示本文を読み込み（スキル検出時のみ登録、`--no-context` で無効） | 不要 |
| `web_search` | Gemini の Google Search グラウンディングで公開 Web を検索し要約と出典を返却（`--web-search` 指定時のみ登録、`readonly` モードでは無効） | 必要 |
| `web_fetch` | 公開 HTTP/HTTPS ページのテキストを取得・抽出（`--web-fetch` 指定時のみ登録、`readonly` モードでは無効、SSRF 対策済み） | 必要 |

## 開発用コマンド

```bash
npm run typecheck   # TypeScript 型チェック (tsc --noEmit)
npm test            # Vitest ユニットテスト実行（モック使用・API通信なし）
npm run build       # dist/ へビルド (tsc)
npm run dev         # tsx で src/cli.ts を直接実行
```

## 関連ドキュメント

- [アーキテクチャ設計 (`docs/architecture.md`)](./docs/architecture.md)
- [ロードマップ (`docs/roadmap.md`)](./docs/roadmap.md)
- [エージェント運用ガイドライン (`AGENTS.md`)](./AGENTS.md)
