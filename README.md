# Takt

Gemini API (`@google/genai`) を利用する、最小構成かつトークン効率重視の CLI コーディングエージェントです。

## 主な特徴

- **Gemini API 対応**: デフォルトモデル `gemini-flash-latest`（`TAKT_MODEL` や `-m` で変更可能）。
- **ワークスペース境界ガード**: ファイル操作はカレントワークスペース内に限定（symlink / `realpath` による脱出も防止）し、`.env` / `.env.*` の読み書きをブロック（`.env.example` / `.env.sample` を除く）。
- **実行前確認プロンプト**: ファイルを変更する `write_file` とシェルを実行する `run_command` は実行前に `[y/N]` で確認（`-y` / `--yes` で自動承認可能）。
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

### ワンショット実行 (`-p` / `--prompt`)

```bash
takt -p "package.json のスクリプトを要約して"
takt -m gemini-2.5-flash -y -p "テストを実行して結果を教えて"
```

### 対話モード (REPL)

引数なしで起動すると対話モードになります。

```bash
takt
```

REPL 内で使えるスラッシュコマンド:

| コマンド | 説明 |
| :--- | :--- |
| `/help` | REPL コマンド一覧を表示 |
| `/usage` | 直前ターンおよびセッション累計のトークン使用量と残予算を表示 |
| `/clear` | 会話履歴をクリア（セッション累計トークン数は保持） |
| `/exit` | REPL を終了（エイリアス: `/quit`） |

### CLI オプション一覧

設定の優先順位は **CLI フラグ > 環境変数 > `.env` ファイル > デフォルト値** です。

| オプション | 説明 | デフォルト |
| :--- | :--- | :--- |
| `-p, --prompt <text>` | 単一プロンプトを実行して終了（ワンショットモード） | - |
| `-m, --model <name>` | 使用する Gemini モデル名（環境変数 `TAKT_MODEL` でも指定可） | `gemini-flash-latest` |
| `--max-steps <n>` | 1 ターンあたりの最大ツール呼び出しステップ数 | `10` |
| `--token-budget <n>` | セッション全体のトークン予算上限 | `50000` |
| `--max-output-chars <n>` | 切り詰め前のツール出力最大文字数 | `8000` |
| `-y, --yes` | `write_file` / `run_command` の実行確認を自動承認 | `false` |
| `--no-color` | カラー出力（ANSI エスケープシーケンス）を無効化 | `false` |
| `-v, --version` | バージョン番号を表示して終了 | `false` |
| `-h, --help` | ヘルプを表示して終了 | `false` |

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
