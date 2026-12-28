# エージェントの管理

ユーザーはエージェントの画面でトークンを発行し、MCPクライアントに渡す。エージェントが下書きを作成・更新すると、開いているエディタの内容と合流し、画面に知らせが出る。何を変えたかは記録で確かめられ、トークンはいつでも失効できる。

## Sub-features

- `agents-issue` 名前・権限・有効期間を選んで「トークンを発行」を押すと、値が一度だけ表示される。閉じるか再読み込みすると、もう表示されない。
- `agents-log` 「更新の記録」に作成と更新が新しい順に並ぶ。「変更前を見る」で、変わったかけらの元の本文が文字列のまま出る。
- `agents-merge` 作者が通信断の間に入力した文と、その間のエージェントの更新が、どちらも残る。
- `agents-notice` エディタに「（名前）が（時刻）にこの下書きを更新しました。」が出る。入力欄のフォーカスは動かない。
- `agents-revoke` 「失効」を確認すると一覧から消え、そのトークンでの呼び出しが401になる。

## How to get to it (user POV)

- 執筆メニューの「エージェント」（aria名「エージェントを管理」）、または `/authoring/agents` を開く。
- エディタの知らせは、開いている下書きをエージェントが更新した時に出る。取り込みは60秒ごとか、画面に戻った時。

## Driving it with drive.mjs

Preconditions:

- `launch.mjs --pieces` で起動し、doctorが全項目 `OK`。DBは起動ごとに空にする。前の回のトークンが残っていると、同じ名前の見出しが2つになって止まる。

上の5つをまとめて確かめるジャーニーがある。

```sh
node .agents/skills/verify-weblog-authoring/scripts/drive.mjs .agents/skills/verify-weblog-authoring/journeys/agent-drafts.mjs agents
```

エージェントの代わりに、ジャーニーが発行したトークンで `POST /api/authoring/mcp` を呼ぶ。MCPクライアント自体の接続を確かめる時は、`CLAUDE_CONFIG_DIR` を一時ディレクトリにして `claude mcp add` と `claude mcp list` を実行すると、作者の設定を変えずに済む。

## Gotchas

- `main` が二重になるので、画面の中身は `.draft-admin-ledger` で指定する。
- 失効は `window.confirm` を使う。押す前に `page.once("dialog", ...)` で受ける。
- 両方がかけらを足した時の案内で「この端末の並び順・タグを使う」を選ぶと、エージェントが足したかけらは下書きから外れる。これは正しい動作。
- API Gatewayの上限と、公開MCPとの経路の分離は、このfixtureでは確かめられない。`infra/production/tests/webmention.tftest.hcl` と `test/authoring/test_authoring_mcp.rb` を参照する。
