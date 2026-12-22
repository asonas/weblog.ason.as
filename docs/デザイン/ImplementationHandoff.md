# 実装引き継ぎ｜日記のタイトル・記事詳細・ユニバース

2026-12-22 時点。Elyx のデザイン案から実装に移るための資料。以下の「画面仕様」は決定事項、「実装案」は既存コードを踏まえた提案。サイトにはまだ実装していない。

**日記には最初から日付のタイトルがある。** いつもは本文から書き始め、名前をつけたい日だけ、あとから日記全体に一つの表題をつけられるようにする。日付は引き続き URL と日記を探す手がかりになる。

## 1. 対象と参照画面

各ファイルの左側にある現状再現と、変更後の状態を見比べる。下表の名前は `.elyx` 内のトップレベルのフレーム名。

| 対象 | 現状 | 実装する状態 |
| --- | --- | --- |
| [PCエディタ](画面/DraftEditor.elyx) | `editor`（通常記事）、`currentDiary`（日記） | `diary` → `empty` → `editing` → `titled` |
| [記事一覧](画面/ArticleList.elyx) | `articles` | `titled` の12月18日の行 |
| [公開記事・PC](画面/ArticleDetail.elyx) | `article` | `proposal`、`titled` |
| [公開記事・スマートフォン](画面/ArticleDetailMobile.elyx) | `current` | `reading`、`titled` |
| [ユニバース・PC](画面/Universe.elyx) | `selected` | `discovery` |
| [ユニバース・スマートフォン](画面/UniverseMobile.elyx) | `currentTopic`、`currentDates` | `topics`、`dates`、`earlier`、`topicList`、`dateList`、`incoming` |

**対象外**：モバイル専用エディタ、モバイルでの編集体験の変更、かけらごとのタイトル、タイトルの自動生成、通常記事の改名仕様の変更。モバイルの記事一覧は既存表示を壊さない。新しい専用画面は今回の必須作業にしない。モバイルの**公開記事とユニバース**は対象。

`frontend/authoring/elyx/` は比較表示用のサンプル。実装先ではない。写真・日付・記事名・グラフの点や線を本番に固定しない。[管理画面の規範](../../frontend/authoring/DESIGN.md)と[公開画面の規範](../design-system.md)を分け、エディタ右側のプレビューには公開側のスタイルを使う。

## 2. 画面仕様｜PCで書く

例：[2026-12-18 の日記](https://weblog.ason.as/2026-12-18)。以下の表題はデザイン用の入力例で、実際の記事に設定しない。

| 状態 | エディタ上部 | プレビュー |
| --- | --- | --- |
| 日付がタイトル | `2026-12-18` と「＋ タイトルをつける」。入力欄は閉じ、本文から書ける | `2026-12-18` のみ |
| 入力を開始 | 日付の下に「日記のタイトル（任意）」の入力欄。フォーカスを移す | 未入力なら日付のまま |
| 入力中 | 「キャンセル」「完了」、入力欄内にクリア用の × | 小さい日付の下に入力中の表題を反映 |
| 確定後 | 日付と「タイトルを編集」、その下に「寄り道と、開きすぎたタブ」 | 日付と表題。公開URLの表示は `/2026-12-18` のまま |

- 「完了」または IME 変換中でない Enter で下書きに反映。変換確定の Enter で編集を終えない。キャンセル・Esc は編集前の値に戻す。本文の選択位置とスクロール位置を保つ。
- × は入力欄だけを空にする。空白だけ、または空欄で完了すると日付に戻す。日付、本文、かけら、タグを消さない。**この挙動を説明する補足文は画面に置かない。**
- 入力中は「編集中」とし、公開・更新操作は無効。確定後は既存の端末保存・サーバー同期の実状態を表示する。「完了」は公開操作ではない。公開中の日記も「更新する」まで読者には旧版を表示する。
- タイトルに曜日を添えない。曜日、年月、月日、日記のタグは自動付与を維持する。例：`金曜日`、`202612`、`1218`、`日記`。「タグを追加」ボタンや専用のタグ入力欄は日記に置かない。手入力するリンク・タグは本文の既存記法を使う。保存済みのタグは保持する。
- 本文は `textarea` のプレーンテキスト。`[[GTD]]` や下記の画像は記法のまま編集し、展開は右側のプレビューだけ。画像の貼り付け・ドロップ・Inbox からの挿入、かけらの移動・削除は既存操作を維持する。

```markdown
![](https://weblog.ason.as/assets/uploads/2026/12/ea8091c34f7546b0a39429b9d101b79c.webp)
```

記事一覧は表題があれば編集リンクの文言に使い、なければ日付を使う。下段は常に日付の URL。表題と日付の両方で検索できるようにする。右端の公開リンクは未公開の編集内容ではなく公開中の版を開く。

## 3. 実装案｜日付と表示用タイトルを分ける

### 既存の制約

- `frontend/authoring/draftTitle.ts` の `draftMetadataForTitle` は日付以外を `named` と判定する。`DraftEditor.tsx` には読み込み時の `hasCustomDiaryTitle` による変換もある。`draftSession.ts` の `draftRoute` は `metadata.title` を返す。
- `lib/weblog_authoring/draft_store.rb` の `working_route` も `title` を使い、`merge_metadata` は日記の `title == page_date` を要求する。**既存のタイトル欄に表題を代入するだけでは日記でなくなる。**
- `lib/weblog_authoring/draft_administration.rb` の `daily` が曜日・年月・月日・日記を生成する。`pieces` と旧形式では格納場所が異なる。タイトル編集時に再生成・重複挿入しない。

### 推奨するデータの持ち方

日記の `title`、`page_date`、`page_type` を変更せず、任意の表示用フィールドを追加する。以下の `diary_heading` は仮称。例は revision を除いた論理値。

```json
{
  "page_type": "date",
  "page_date": "2026-12-18",
  "title": "2026-12-18",
  "diary_heading": "寄り道と、開きすぎたタブ"
}
```

未設定・空白のみは日付にフォールバック。表示用タイトルを URL 検証、既存の日記の検索キー、改名、wiki リンクの解決先に渡さない。記事 ID、日付 URL、かけら ID とアンカー、前後の日記、ユニバースの関連を保つ。同じ表題の日記が別の日にあっても衝突させない。

| 着手順 | 実装箇所と確認事項 |
| --- | --- |
| 1. 保存契約 | `draft_store.rb` の既定値・許可フィールド・型検証・revision と `draftSession.ts` の型、初期値、IndexedDB 復元、差分送信、競合解決を揃える。旧データのキー欠落を許容し、未対応クライアントの本文更新で表題を消さない。別端末の変更を無言で上書きしない。 |
| 2. 公開版 | `draft_publication.rb` の `verified_result` で日記の表題だけの変更も `content_hash` に反映する。未設定の既存日記と通常記事のハッシュを一斉に変えない。追加→変更→解除を公開し、同一URLで最新版に切り替わることを確認。 |
| 3. 表示名 | `lib/weblog_authoring/models.rb` の `ArticleDocument.from_published_version` と `display_title` を確認。外部取り込み用 `display_title` は現在 `named` の表示に使われ、`external_article_import.rb` では公開ハッシュの対象外。日記の編集可能な表題と無条件に共用しない。 |
| 4. 編集と一覧 | `DraftEditor.tsx` の日記用ヘッダー、`DraftPreview.tsx`、`PieceControls.tsx` の `DraftTagInput` 呼び出し、`draftEditor.css` を確認。`DraftAdministration.tsx` と `draft_administration.rb` の両方で一覧表示・検索を確認。通常記事の入力処理を維持する。 |
| 5. 公開出力 | `webmention_site_publisher.rb` の見出し、HTML title、OGP、構造化データと、ホーム・検索・フィードの表示名を点検。公開スナップショットのみ参照し、表題は文字列としてエスケープする。URL・canonical・編集リンクは日付のまま。 |

## 4. 画面仕様｜公開記事とユニバース

タイトル保存とは別に実装・確認できる。まず既存の日付だけの記事で成立させる。

- **記事詳細**：日付だけ、または小さな日付＋表題。曜日は本文末の自動タグに残す。かけらの間は罫線と余白だけで区切り、番号・見出し・要約を自動で足さない。元からある本文のリンクや見出しは残す。外部サイトへのリンクは ↗ を添え、サイト内リンクと区別する。アイコンをリンク名として重複して読み上げない。
- **写真と組版**：PC案はカバー432px、本文幅736px。幅390pxの案はカバー232px、左右20px、本文17px・行高1.8。長い表題は折り返す。モバイルではカバーと同じ冒頭写真の二重表示を避けるが、Markdown や元画像は削除しない。カバーなしでも日付と表題が読めること。
- **PCのユニバース**：左に関係図、右に選択した記事の写真・関連理由・抜粋・記事へのリンク。プレビューで図を覆わない。
- **モバイルのユニバース**：「話題」「日付」「リンク元」に分け、図の下に最初の候補を表示。写真と日付をまとめて押せるようにする。選択時に点を動かさず、経路・輪・チェック・抜粋を更新する。同じ曜日をたどる機能は残す。
- **一覧と復帰**：関係図と同じ行き先に一覧からも到達できるようにする。幅320pxや文字拡大時は一覧を優先。「本文に戻る」で元の読書位置へ。記事から戻ったらタブ・絞り込み・選択・スクロール位置を復元する。
- **リンク元**：取得済みの範囲に見つからず `has_more` が真なら、全体で0件とは表示しない。追加読み込みと他の候補を提示する。取得失敗と該当なしも区別する。

実装入口は `frontend/authoring/` の `publicArticle.ts`、`publicArticle.css`、`PublicUniverse.tsx`、`UniverseGraph.tsx`、`universeGraph.css`、`mobileArticleSheet.ts`、`mobileArticleSheet.css`。既存のモバイルシートを他の用途まで一括で外さない。

## 5. 完了判定

- [ ] 新規・過去・公開済みの日記を開く。表題未設定で日付だけが出て、本文から書ける。既存の自動タグは重複せず、タグ入力 UI と曜日の併記はない。
- [ ] 表題を追加・編集・キャンセル・解除。IME 変換、Esc、再読み込み、オフライン復帰、別端末との競合でも入力と保存表示が一致する。通常記事の作成・改名と外部取り込み記事は従来どおり。
- [ ] 画像をドロップして、左は `![](https://…)`、右は写真になる。表題だけの更新で本文・かけら順・タグが変わらない。
- [ ] 下書き保存だけでは公開版が変わらない。表題だけを更新・解除しても公開に反映される。日付URL、既存リンク、同日の日記を再度開いたときの記事 ID は変わらない。
- [ ] PC、幅390px・320px、200%拡大で公開記事を確認。キーボード操作、44px以上のタッチ領域、フォーカス、動きを減らす設定、図と一覧の切替、追加読み込み、戻る操作を確認する。

[開発手順](../draft-authoring-development.md)・[ブラウザテスト](../browser-testing.md)に従う。基本は `npm run typecheck`、`npm run lint:authoring`、`npm run test:authoring`。Ruby は `test/authoring/` の `test_drafts.rb`、`test_draft_administration.rb`、`test_draft_publication.rb`、`test_draft_rename.rb` を起点に回帰テストを追加。ブラウザは `test/browser/` の `draft_editor.mjs`、`draft_image_drop.mjs`、`draft_administration.mjs`、`draft_offline.mjs` を参照する。

変更箇所に応じて `AGENTS.md` の `verify-draft-sync`、`verify-publication-jobs`、`verify-public-cache` を適用。管理画面の実機確認は `verify-weblog-authoring` を使い、隔離したデータで行う。公開中の実記事をテストのために変更しない。
