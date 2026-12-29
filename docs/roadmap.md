# Takt Next Steps & Agent-Driven Development Roadmap

MVP（Issue 001〜005）完了後の「次の一手」と、エージェント駆動開発（ADD）の実験メモ。

---

## 次の一手（おすすめ順）

### Step 1: `takt` コマンド化 & ドッグフーディング
- [ ] `npm run build` → `npm link` で `takt` コマンドをローカルから直接実行できるようにする
- [ ] （任意 Issue 化）`--version` フラグ追加、`package.json` の `files` 整備、PowerShell でのグローバル実行確認
- [ ] `.env` に `GEMINI_API_KEY` を設定し、Takt 自身に対してコード読解・テスト実行・軽微な編集を1〜2回試す
- [ ] 実使用で見えたペイン（例: 部分編集 `edit_file` や検索 `grep` の不足）をメモする

### Step 2: 設計の正本 (`docs/`) と `README.md` の整備
- [ ] `docs/architecture.md` を作成し、レイヤー責務・セキュリティ境界・トークン節約設計を明文化する
- [ ] `docs/adr/` を作り、今後の重要な設計判断（Why）を短く残す運用を始める
- [ ] `README.md` を作成する（概要・インストール・クイックスタート・オプション一覧・REPL コマンド）
- [ ] コードレビューで得られた再発防止知見（symlink 防御・`.env` 保護・LLM 履歴整合性など）を `.agents/skills/code-reviewer/SKILL.md` 等へフィードバックする

### Step 3: 仕様検討エージェント・パイプラインの構築（ADD 実験）
- [ ] `.agents/skills/` に仕様検討用スキル群を設計・配置する
  - **仕様調査エージェント (`spec-researcher`)**: 現状コード・制約・事実のみを構造化メモに整理
  - **仕様検討エージェント (`spec-ideator`)**: 制約（最小・トークン効率・1 Issue の粒度）と非ゴールを守った仕様案を作成
  - **仕様レビュアー (`spec-reviewer`)**: 過剰設計・安全性・トークン効率・最小化余地を批判レビュー
- [ ] 「調査メモ → 仕様案 → レビュー → **人間が Go/No-Go 判断** → `issues/NNN-*.md` 確定」のサイクルを1回回す

### Step 4: コア機能の強化（ドッグフーディング & Step 3 からの Issue 化）
- [ ] トークン効率を高めるツール追加を検討（例: 部分編集 `edit_file`、コード検索 `grep` / `find_files`）
- [ ] 使い勝手・安全性の改善（コマンド実行の扱い、出力フォーマット、エラー回復など）

### Step 5: VS Code 拡張（プラグイン）化
- [ ] `docs/adr/` で **Core と UI の分離構成**（例: `packages/core` / `packages/cli` / `packages/vscode` のモノレポ化など）を設計決定する
- [ ] `AgentLoop` の DI 境界（`ConfirmHandler` / `AgentLoopCallbacks` / `LlmClient`）を活かして VS Code 側アダプタを Issue 分割・実装する

---

## エージェント駆動開発（ADD）の配置・運用メモ

| 置き場所 | 役割 | 運用のポイント |
| :--- | :--- | :--- |
| `AGENTS.md` | 常時ロードされる地図 | 100行以内に保つ。詳細設計や長文手順は書かない |
| `docs/` | S/W 設計の正本（人間＋必要時エージェント） | `architecture.md` と `adr/` で「なぜ（Why）」を残す |
| `.agents/skills/` | 再利用する手順・チェックリスト（How） | **2回同じ指摘 / 3回同じ依頼** をしたらスキル化 |
| `issues/` | 1タスクのスコープ・完了条件（What & Done） | Reference Files・Non-Goals・検証コマンドを明記 |
| `README.md` | 人間向けの入口 | 導入・使い方を簡潔にまとめる |
