# 仕様検討: コンテキスト汚染を防ぐ Web ページ取得ツール (`web_fetch`)

- **Status**: approved
- **Date**: 2026-12-30
- **Topic**: web-fetch-tool
- **Related Issues**: issues/032-web-fetch-transport-and-html-to-text.md, issues/033-web-fetch-tool-and-confirm-card.md, issues/034-web-fetch-config-flag.md, issues/035-web-fetch-cli-wiring-and-docs.md

## 1. 調査メモ (spec-researcher)

### 影響を受けるコードパス
- `src/types.ts`: `Tool`、`ToolCapability`（`'read' | 'write' | 'exec' | 'network'`）、`ToolContext`、`ToolResult`、`ConfirmHandler`、`TaktConfig`。
- `src/tools/registry.ts`: `ToolRegistry`（`isCapabilityAllowed`、`8000` 文字での `truncateOutput`）。
- `src/tools/web-search.ts`: 既存の `'network'` ツール前例（`validateWebSearchUri`、非信頼データフェンス + 制御文字サニタイズ）。
- `src/ui/renderer.ts`: `formatConfirmCard()`（`run_command` および `web_search` 向けの `appendWrappedField` + `sanitizeTerminalText`。未登録ツールは 120 文字の `formatCompactArgs` にフォールバックする）。
- `src/config.ts`、`src/cli.ts`: `loadConfig()`、`CliIo`、`runCli()`、`formatHelpText()`。
- `package.json`: HTTP/HTML 依存ゼロ（`@google/genai` のみ）。Node.js の `node:http`、`node:https`、`node:dns`、`node:net`、組み込み `fetch`。

### 既存の契約・制約
- `capability: 'network'`（`'default'`/`'no-exec'` で許可、`'readonly'` でブロック）、`requiresConfirmation: true`。
- `formatConfirmCard()` で URL 全文を表示するには専用の `web_fetch` 分岐が必要（それ以外は 120 文字で切り詰められる）。
- **SSRF とトランスポート**: 組み込み `fetch()` はデフォルトでリダイレクトに追従し、ソケットレベルの DNS IP ピニングを公開していない（DNS リバインディング TOCTOU）。カスタム DNS `lookup` + `net.BlockList` ピニング + 手動リダイレクト検証（ループバック、RFC1918、リンクローカル / `169.254.169.254`、CGNAT、IPv6 ユニークローカル / リンクローカル / IPv4 射影アドレスをブロック）を備えた `node:http`/`node:https` を用いることで、リダイレクト経由と DNS リバインディング経由の双方の SSRF を塞げる。
- レスポンスのバイト数をストリーム上で上限管理し（`Content-Length` を決して信頼しない）、タイムアウトを強制し、`Content-Type` をフィルタリングし、非信頼データフェンスをサニタイズ / エスケープし、外部依存ゼロで 100% オフライン DI テスト可能である必要がある。

### 確認済みのギャップ / 未確定事項
- オプトインフラグの選択: 独立した `--web-fetch` か、`--web-search`（あるいは `--web` 包括フラグ）の共有か。
- 決定論的なローカル HTML-to-text 抽出（追加 LLM トークン 0）か、ネストされた LLM 要約（追加トークン・レイテンシあり）か。
- トランスポートの選択（DNS ピニング付き `node:http`/`node:https` か `fetch` か）。

## 2. 仕様提案 (spec-ideator)

### 問題提起
Takt には特定の URL（ドキュメント、RFC、生の JSON / テキスト）を安全にエージェントループへ読み込むツールがない。シェルの `curl` や素朴な `fetch()` を使うと、SSRF（ローカル / プライベート / クラウドメタデータへのアクセス、リダイレクトピボット、DNS リバインディング TOCTOU）、無制限の HTML / バイナリペイロード、非信頼データフェンスなしのプロンプトインジェクション、120 文字で切り詰められる確認カードといったリスクが生じる。

### 設計上の意思決定
- **コンテンツ抽出**: **Option A（推奨）— 外部依存ゼロ・決定論的ローカル HTML-to-text 抽出器**（追加 LLM トークン `0`、高速、決定的） vs Option B（ネストされた LLM 要約器）。
- **HTTP トランスポート**: **Option A（推奨）— `net.BlockList`、ピニングされた DNS `lookup`、`autoSelectFamily: false`、および手動リダイレクトループを備えた `node:http`/`node:https`** vs 組み込み `fetch()`。
- **オプトインフラグ**: **Option A（推奨）— 専用の `--web-fetch` フラグ**（デフォルト `false`、`--web-search` との最小権限分離）。

### 推奨する最小提案
1. **SSRF 安全なトランスポート (`src/tools/web-fetch-transport.ts`)**:
   - **URL・ポート・ホスト名の検証**: `http:`/`https:` のみ、`<= 2048` 文字、制御文字 / 認証情報 / IPv6 ゾーン ID（`%`/`%25`）を禁止。`new URL()` で正規化。v1 ではポートを `80`（`http:`）/ `443`（`https:`）に制限。末尾ドットを除去して `localhost`/`*.localhost` を事前拒否。リテラル IP は DNS 解決前に直接チェックする。
   - **フェイルクローズドな `net.BlockList`**（`net.isIP() === 0` およびゾーン ID を拒否）:
     - IPv4: `0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`、`127.0.0.0/8`、`169.254.0.0/16`、`172.16.0.0/12`、`192.0.0.0/24`、`192.168.0.0/16`、`198.18.0.0/15`、`224.0.0.0/4`、`240.0.0.0/4`、`255.255.255.255`。
     - IPv6: `::/96`（`::`、`::1`、IPv4 互換をカバー）、`::ffff:0:0/96`（IPv4 射影）、`::ffff:0:0:0/96`（IPv4 変換）、`64:ff9b::/96`、`64:ff9b:1::/48`（NAT64）、`100::/64`、`2001:0000::/32`（Teredo）、`2001:2::/48`、`2001:db8::/32`、`2002::/16`（6to4）、`fc00::/7`、`fe80::/10`、`fec0::/10`、`ff00::/8`。
   - **Node 24 DNS ピニング**: 注入可能な `DnsLookup` 経由で `{ all: true }` により解決する。空または返却された IP の**いずれか**がブロック対象であれば拒否する。`autoSelectFamily: false` + ピニングされた `lookup` コールバックを `http.request`/`https.request` へ渡す（`Host` および TLS `servername` SNI は維持）。
   - **累積デッドラインと手動リダイレクトループ**: DNS + すべてのリダイレクト + ボディストリーミングを通算した単一のデッドライン（`now() + timeoutMs`、デフォルト `10_000ms`、注入可能な `now`）。最大 `MAX_REDIRECTS = 5` まで `301/302/303/307/308` を手動処理し、**`https:` -> `http:` ダウングレードをブロック**し、すべてのホップを再検証する。
   - **ヘッダー・ステータス・エンコーディング・`512 KiB` 切り詰め後パース**: `Accept-Encoding: identity`（`identity` 以外の `Content-Encoding` は明示的に拒否）、Cookie / 認証情報 / `.env` の送信なし。2xx 以外は `HTTP <status>` で拒否。`;` の前の MIME をパースして `text/*`、`application/json`、`application/xml`、`application/xhtml+xml` のみを許可。`<= 512 KiB` バッファへストリーム読み込みし、`512 KiB` でクリーンにスライスして破棄（`truncatedBytes: true`）し、`new TextDecoder('utf-8').decode(buf)` でデコードする。
2. **決定論的 HTML-to-Text (`src/tools/html-to-text.ts`)**:
   - `text/html` および `application/xhtml+xml` に対して**のみ**呼び出す（他の許可リスト MIME タイプはそのまま通過させる）。
   - コメントおよび `<script>`/`<style>`/`<noscript>`/`<svg>` ブロックを除去する（EOF における**閉じられていない**ブロック / コメント / 末尾の `<tag...` も含む）。ブロック要素の改行を挿入する。名前付きおよび数値実体参照を**単一パス**のルックアップマップ正規表現でデコードする（`String.fromCodePoint` の NUL / サロゲート / 範囲境界チェック付き）。空白文字を正規化する。
3. **ツール契約とデコード後フェンス (`src/tools/web-fetch.ts`)**:
   - `createWebFetchTool(transport, options?)`（`name: 'web_fetch'`、`capability: 'network'`、`requiresConfirmation: true`）、パラメータは `url`（必須）および `maxChars?`（`[200, 4000]`、デフォルト `4000`）。
   - **デコード後サニタイズ**: `htmlToText()` の後に、制御文字を除去（`\t`/`\n` は保持）し、本文と `finalUrl` の双方に対して `[BEGIN|END UNTRUSTED WEB PAGE CONTENT...]` マーカーを無害化（エンティティエンコードされたフェンス突破を防ぐ）し、フェンス内を `maxChars` に切り詰め、`truncatedBytes` または文字数切り詰め発生時は `truncated: true` を伝播する。
4. **確認 UI・オプトイン・ドキュメント (`src/ui/renderer.ts`、`src/config.ts`、`src/cli.ts`、`README.md`)**:
   - `formatConfirmCard()` に専用の `web_fetch` 分岐を設け、サニタイズ済みの完全な URL を `columns` で折り返して表示する（120 文字で切り詰めない）+ 任意の `maxChars` を表示する。
   - `--web-fetch` フラグ（デフォルト `false`）。`src/cli.ts` で直接インポートする（`src/tools/index.ts` は変更しない）。`CliIo.createWebFetchTransport?`。`--help` と `README.md` に `--web-fetch` + `-y` が外部 URL フェッチを自動承認する旨の警告を記載する。`--mode readonly` では `capability: 'network'` によりブロックされる。

### Non-Goals
- JS レンダリング / ヘッドレスブラウザ、Cookie / 認証 / POST、バイナリダウンロード、非標準ポート（`!= 80/443`）、v1 における `gzip`/`br` 展開（将来のフォールバックとして上限付き `node:zlib` gunzip を注記）、キャッシュ、クローリング、ネストされた LLM 要約、サードパーティ依存は対象外。

### トレードオフ
- ローカル HTML 除去 + `512 KiB` 切り詰め後パースにより、依存ゼロ・LLM トークン 0 で大きなドキュメントページ（MDN/GitHub）を処理できる反面、時折ナビゲーションの定型文が残ることや JS 専用 SPA が空になることがある。
- `Accept-Encoding: identity` は圧縮爆弾を回避する代わりに、gzip を強制するホストではクリーンに失敗する。
- 標準ポート `80`/`443` と独立した `--web-fetch` により、最小権限での SSRF 安全性を最大化する。

### 概略 Issue 分割（4 Issues、1 Issue あたり `<= 4` ファイル；フラットな `tests/*.test.ts`）
1. **Issue A — SSRF 安全なトランスポートと HTML-to-Text 抽出器**（4 ファイル: `src/tools/web-fetch-transport.ts`、`src/tools/html-to-text.ts`、`tests/web-fetch-transport.test.ts`、`tests/html-to-text.test.ts`）。
2. **Issue B — `web_fetch` ツール契約、デコード後フェンスおよび確認カード**（4 ファイル: `src/tools/web-fetch.ts`、`src/ui/renderer.ts`、`tests/web-fetch.test.ts`、`tests/ui.test.ts`）。
3. **Issue C — Config `--web-fetch` フラグサポート**（3 ファイル: `src/types.ts`、`src/config.ts`、`tests/config.test.ts`）。
4. **Issue D — CLI 結線、実行モード強制およびドキュメント**（3 ファイル: `src/cli.ts`、`tests/cli.test.ts`、`README.md`）。

## 3. 仕様レビュー (spec-reviewer)

### Pass 1 — Verdict: REVISE
Option A（決定論的ローカル HTML-to-text、DNS ピニング付き `node:http`/`node:https`、`--web-fetch` オプトイン）は最小限かつトークン効率に優れるが、具体的な SSRF バイパス、タイムアウト / 切り詰めセマンティクス、およびエンティティエンコードによるフェンス突破を修正する必要がある。

- **必要性・スコープの確認**:
  - オプトイン（`--web-fetch`）として妥当。Issue B から `src/tools/index.ts` を外すこと（オプトインのネットワークツールは `src/cli.ts` で直接インポートする）。フラットな `tests/*.test.ts` パスを使用し、`README.md` および `--help` における `--web-fetch` + `-y` 警告を含めること。
- **セキュリティ・トークン経済性への影響**:
  - **CRITICAL — IPv6 / IPv4 埋め込み SSRF**: `net.BlockList` を拡張し、IPv4 互換（`::/96`）、IPv4 変換（`::ffff:0:0:0/96`）、NAT64（`64:ff9b::/96`、`64:ff9b:1::/48`）、6to4（`2002::/16`）、Teredo（`2001:0000::/32`）、非推奨サイトローカル（`fec0::/10`）、特殊用途レンジ（`2001:db8::/32`、`2001:2::/48`、`100::/64`、IPv4 `192.0.0.0/24`、`198.18.0.0/15`）もブロックすること。IPv6 ゾーン ID（`%eth0`/`%25`）および `net.isIP() === 0` はフェイルクローズドにし、末尾ドットを除去して `localhost`/`*.localhost` を事前拒否し、`{ all: true }` で DNS 解決して空または「いずれか」の IP がブロック対象なら拒否し、Node 24 の IP ピニングのために `autoSelectFamily: false` を設定すること。
  - **HIGH — 累積タイムアウトとリダイレクトダウングレード**: DNS + 全リダイレクトホップ + ボディストリーミングを通算した単一の累積デッドライン（`Date.now() + timeoutMs`）を強制し、`https:` -> `http:` リダイレクトダウングレードをブロックし、ポートポリシーを明示すること（デフォルト `80`/`443`、または検証済みパブリック IP 上の任意の有効ポート）。
  - **HIGH — エンティティエンコードされたフェンス突破と不正な HTML**: `String.fromCodePoint` 境界チェック付きの単一パスルックアップマップによる実体参照デコード、閉じられていない `<script>`/`<style>`/`<noscript>`/`<svg>`/`<!--`/末尾 `<tag...` の除去、および実体参照デコード**後**の `[BEGIN|END UNTRUSTED ...]` 無害化・制御文字除去を実行すること。
  - **MEDIUM — `512 KiB` 切り詰め後パース**: 大きなドキュメントページで即失敗させるのではなく、先頭 `512 KiB` をクリーンに切り詰めてパースし（`truncatedBytes: true`、安全な UTF-8 マルチバイト境界カット、`truncated: true`）、2xx 以外は簡潔なステータスエラーで拒否し、v1 では `Accept-Encoding: identity` を維持して非 identity の `Content-Encoding` に対して明示的なエラーを返すこと。
- **簡素化の提案**:
  - `<= 5` ファイルの 3 つのクリーンな Issue を維持したまま、上記 5 件の狙いを絞ったセキュリティ・使い勝手の強化を適用すること。

### Pass 2 — Verdict: APPROVE
Pass 1 のブロッカーはすべてクリーンに解消され、Takt のアーキテクチャと制約に照らして検証済みである:
- 厳格なオプトイン（`--web-fetch`、デフォルト `false`）、サードパーティ依存ゼロ、追加 LLM トークンゼロ、`src/tools/index.ts` の変更なし、フラットな `tests/*.test.ts` パス + `README.md` を用いる 4 つの順次 Issue（各 `<= 4` ファイル）。
- 包括的でフェイルクローズドな IPv4/IPv6 `net.BlockList`（NAT64、6to4、Teredo、IPv4 互換 / 射影 / 変換、ULA / リンクローカル / サイトローカル、ゾーン ID、末尾ドット付き `localhost`、ポート `80`/`443`）、`{ all: true }` DNS チェック、および Node 24 `autoSelectFamily: false` IP ピニングにより SSRF と DNS リバインディング攻撃ベクターが閉じられている。
- マルチホップ累積タイムアウト、`https:`->`http:` ダウングレード阻止、UTF-8 境界デコード付き `512 KiB` 切り詰め後パース、単一パス実体参照デコード、閉じられていないタグ / スクリプト除去、デコード後フェンス無害化（`finalUrl` を含む）、URL 全文折り返し確認カード、および `--help`/`README.md` の `-y` 警告がすべて明確に仕様化されている。人間による Go/No-Go 判断の準備完了。

## 4. 人間による意思決定 (Go / No-Go)
- **Decision**: approved
- **Rationale**:
  - `spec-reviewer` Pass 2 `APPROVE` 後にユーザー承認（`GO`）。
- **Promoted Artifacts**:
  - `issues/032-web-fetch-transport-and-html-to-text.md`
  - `issues/033-web-fetch-tool-and-confirm-card.md`
  - `issues/034-web-fetch-config-flag.md`
  - `issues/035-web-fetch-cli-wiring-and-docs.md`
