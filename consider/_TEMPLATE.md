# Spec Exploration: <Topic Title>

- **Status**: exploring | in_review | approved | rejected
- **Date**: YYYY-MM-DD
- **Topic**: <kebab-topic>
- **Related Issues**: none | issues/NNN-*.md
- **Audit Log**: [YYYY-MM-DD-<kebab-topic>-log.md](./logs/YYYY-MM-DD-<kebab-topic>-log.md)

<!-- 人間が読んで判断するための本文のみ記載。調査生メモ・Pass 1/2 案・レビュアー往復ログ・重複説明は Audit Log 側に置き、ここには書かない。 -->

## 最終仕様（Final Specification）

<!-- APPROVE 後のみ記載。APPROVE に至らない場合は本セクションを省略し、直下の「未解決の論点（最大 3 点）」のみ記載する。 -->

### 技術選定
- **採用**: <案名> — <1 行理由>
- **却下**: <案名> — <1 行理由>
- **却下**: <案名> — <1 行理由>

### コア要件ごとの要点
- **<要件 1>**: ...
- **<要件 2>**: ...

### 専門用語のひとこと補足
<!-- 実装上の重要制約（IPC 設計、セキュリティ制限、データ構造など）は「要するに何を防ぐ／何をするものか」を 1 行添える。 -->
- **<用語 / 制約>**: <要するに何を防ぐ／何をするものか（1 行）>

### 割り切ったこと（Non-Goals）
- ...

### 定量目安
| 指標 | 目安 | 計測方法 |
| --- | --- | --- |
| ... | ... | ... |

### Issue 分割一覧表
| Issue | 内容 | Depends On | 主な対象ファイル数 |
| --- | --- | --- | --- |
| `001` | ... | none | ... |

## レビュー後の残リスク
<!-- ある場合のみ最大 3 行程度。なければこのセクションごと省略可。 -->
- ...

## 未解決の論点（APPROVE 未達時のみ・最大 3 点）
<!-- spec-reviewer が REJECT または Pass 2 後も未解決の場合のみ使用。詳細は Audit Log を参照。 -->
1. **<論点>**: <要旨 1 行> — **選んでほしい方針**: <選択肢 A / B>

## 人間の判断が必要なこと（Human Decision）

### 決定・承認項目
1. **<項目名>**
   - **選択肢**: A / B
   - **推奨案**: A
   - **判断材料**: <1 行>

### 未確認事項
- ...

### 記録欄
- **Decision**: pending | approved | rejected
- **Rationale**:
  - （承認・却下後に記入）
- **Promoted Artifacts**:
  - none
