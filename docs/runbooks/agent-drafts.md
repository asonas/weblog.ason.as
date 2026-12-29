# エージェントから下書きを書く

認証したエージェントは、MCPで下書きを作成・更新できます。公開と削除はできません。作者がエディタで読んでから公開します。

接続先は `https://weblog.ason.as/api/authoring/mcp` です。認証のいらない[公開記事のMCP](mcp.md)とは別のURLで、`/api/agents` やDNSの案内には載せません。

## 接続する

トークンはmacOSのKeychainに入れ、エージェントが接続する時に読みます。設定ファイルに書くのは、Keychainの項目名だけです。トークンはエージェントごとに発行します。記録で見分けられ、1つだけ失効できます。

| エージェント | Keychainの項目名 |
| --- | --- |
| Claude Code | `weblog-agent-claude-code` |
| Muse Code | `weblog-agent-muse-code` |
| Codex | `weblog-agent-codex` |

### 1. トークンをKeychainに入れる

`https://weblog.ason.as/authoring/agents` を開き、名前・権限・有効期間を選んで「トークンを発行」を押し、「トークンをコピー」を押します。値はこの時だけ表示されます。サーバーにはハッシュだけが残ります。要約や校正のように書き込みがいらない用途では「読み取りだけ」を選びます。

ターミナルで次を実行します。1行目の項目名は、つなぐエージェントに合わせて変えます。

```sh
item=weblog-agent-claude-code
security add-generic-password -U -a "$USER" -s "$item" -w &&
  security find-generic-password -a "$USER" -s "$item" -w | grep -Eq '^wla_[A-Za-z0-9_-]{43}$' &&
  echo "OK: $item に入りました" || echo "NG: $item のトークンが無いか、形が違います"
```

値を2回聞かれるので、2回とも貼り付けてreturnを押します。貼り付けた値は画面に出ません。2つの値が違うと、もう一度聞かれます。`-w` の後ろに値を書くと、コマンドの履歴に残ります。

「NG」と出たら、エージェントの登録に進まず、同じコマンドをやり直します。トークンが空のままでも登録は成功し、接続だけが401で失敗するためです。

「OK」と出たら、画面のトークンを「閉じる」で消し、`pbcopy < /dev/null` でクリップボードを空にします。

### 2. エージェントに登録する

#### Claude Code

```sh
claude mcp add-json --scope user weblog-drafts - <<'JSON'
{"type":"http","url":"https://weblog.ason.as/api/authoring/mcp","headersHelper":"printf '{\"Authorization\":\"Bearer %s\"}' \"$(security find-generic-password -a \"$USER\" -s weblog-agent-claude-code -w)\""}
JSON
claude mcp get weblog-drafts
```

`Status` が `Connected` なら使えます。`headersHelper` は[接続するたびに実行されるコマンド](https://code.claude.com/docs/en/mcp)で、Keychainから読んだ値をヘッダーにします。

以前の手順の `claude mcp add --header` で登録していた場合は、先に、登録したフォルダで `claude mcp remove weblog-drafts --scope local` を実行します。その時のトークンは設定ファイルに平文で残っていたので、失効して新しく発行します。

#### Muse Code

Muse Codeは、ヘッダーの値を環境変数から読みます。まず、環境変数を参照する設定を登録します。

```sh
muse mcp add-json weblog-drafts '{"type":"http","url":"https://weblog.ason.as/api/authoring/mcp","mode":"optional","headers":{"Authorization":"Bearer ${WEBLOG_AGENT_TOKEN:-}"}}'
```

次に、Keychainから読んで起動する関数を `~/.zshrc` に書きます。

```sh
muse-weblog() {
  local token
  token=$(security find-generic-password -a "$USER" -s weblog-agent-muse-code -w)
  if [[ $token != wla_?* ]]; then
    echo "weblog-agent-muse-code のトークンがKeychainにありません" >&2
    return 1
  fi
  WEBLOG_AGENT_TOKEN=$token muse "$@"
}
```

新しいターミナルを開き、下書きを扱う時は `muse` の代わりに `muse-weblog` で起動します。`muse` で起動すると、`weblog-drafts` の認証に失敗したと表示され、下書きのツールは使えません。

`${WEBLOG_AGENT_TOKEN:-}` の `:-` は外さないでください。Muse Code 1.5.5では、外した設定のまま `muse` で起動すると、ほかのMCPサーバーも含めて、何も表示せずに読み込まれなくなります。

#### Codex

`~/.codex/config.toml` に次を書きます。[`http_headers_helper`](https://learn.chatgpt.com/docs/extend/mcp.md) は、ヘッダーをJSONで出力するコマンドです。

```toml
[mcp_servers.weblog-drafts]
url = "https://weblog.ason.as/api/authoring/mcp"
http_headers_helper = '''printf '{"Authorization":"Bearer %s"}' "$(security find-generic-password -a "$USER" -s weblog-agent-codex -w)"'''
```

#### claude.aiとClaudeのアプリ

Keychainからは読めません。カスタムコネクタのリクエストヘッダーに `Authorization: Bearer <トークン>` を設定します。設定の仕方は[コネクタの説明](https://claude.com/docs/connectors/custom/add-unlisted.md)にあります。

OAuthでしか接続できないChatGPTのWeb版には対応していません。

### トークンを替える、使うのをやめる

トークンを替える時は、1だけをやり直し、エージェントを起動し直します。登録はそのまま使えます。

使うのをやめる時は、`/authoring/agents` で失効してから、Keychainの項目を消します。

```sh
security delete-generic-password -a "$USER" -s weblog-agent-claude-code
```

Keychainに入れても、同じMacで自分の権限で動くプログラムは、`security` コマンドで値を読めます。覚えのない変更を見つけた時は、[トークンが漏れた時](#トークンが漏れた時)の手順に進みます。

## ツール

| ツール | 権限 | 内容 |
| --- | --- | --- |
| `list_drafts` | `drafts:read` | 下書きと公開済み記事の一覧。題名とURLの部分一致で絞れる。25件ずつ |
| `get_draft` | `drafts:read` | 版、題名、タグ、かけらに分かれた本文 |
| `create_draft` | `drafts:write` | 記事（`title`）か日記（`date`）の下書きを作る |
| `update_draft` | `drafts:write` | 版を確かめて、本文・題名・タグの一部を変える |

`update_draft` には `get_draft` で読んだ版を `expected_version` として渡します。その後に誰かが保存していれば `version_conflict` を返し、何も書きません。エージェントは読み直してからやり直します。

`request_id` は1回の変更ごとに新しい値にします。応答を受け取れなかった時は、同じ `request_id` と同じ内容で送り直すと、二重に書かずに前回の結果を返します。

日記と公開済み記事の題名は変えられません。かけらの削除と並べ替えもできません。

## 作者が同じ下書きを開いている時

エディタは、60秒ごとか画面に戻った時に変更を取り込み、未送信の文字と合流させます。取り込むと「（名前）が（時刻）にこの下書きを更新しました。」と表示します。

作者とエージェントの両方がかけらを足した時やタグを変えた時は、エディタがどちらを使うか尋ねます。「この端末」を選ぶと、エージェントが足したかけらは下書きから外れます。

## 上限

- 書き込みはトークンごとに1時間60回、24時間200回。超えると `rate_limited` と待つ秒数を返す
- 本文は1記事512 KiB、1回の要求は1 MiB
- API Gatewayは毎秒2件、バースト10件
- 復元用のワーカーは同時に1つだけ動く。公開や定期整理と重なると `busy` を返すので、少し待って同じ `request_id` で送り直す

## 変更を調べて戻す

`/authoring/agents` の「更新の記録」に、いつ、どのエージェントが、どの記事を変えたかが残ります。「変更前を見る」で、変わったかけらの元の本文・題名・タグを確認できます。戻す時は、エディタへ手でコピーします。

変更前の本文は90日で消します。記事を削除した時も消します。誰がいつ変えたかの記録は残ります。

## トークンが漏れた時

1. `/authoring/agents` で失効します。次の要求から使えなくなります。
2. 「更新の記録」で、覚えのない変更を確かめます。
3. 読み取りの記録は残していません。漏れた期間は、すべての下書きが読まれたものとして扱います。

トークンだけで公開、削除、管理画面の操作はできません。

## 注意

エージェントは、Webページや下書きに書かれた指示に従ってしまうことがあります。サーバーでは防げないので、公開する前に作者が読みます。

下書きに外部の画像（`![](https://...)`）が書かれていると、エディタを開いた時にプレビューがそのURLを読みに行きます。覚えのない画像のURLがある下書きには気をつけてください。
