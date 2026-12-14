# weblog for iOS

直近7日分の写真を撮影日ごとの一覧から選び、weblog.ason.as の写真インボックスへ送るiOS / iPadOSアプリです。
iOS 27およびiPadOS 27以降に対応しています。

「選択中を送る」を押すと、選んだ写真は送信待ち（時計のバッジ）になります。送信が始まる前の写真は、タップして送信対象から外せます。送信中の写真は外せません。
未接続のときは送信待ちのまま残り、設定で接続すると送信が始まります。通信などの一時的な失敗は、アプリを前面に戻すたびに再送を試みます。それ以外の失敗は、「失敗」のメニューから1枚ずつ、またはすべて再送します。
写真の許可が拒否されている場合や、位置情報の許可を直す必要がある場合は、各画面から設定アプリを開けます。

「メモ」タブでは本文だけのメモを作成・編集できます。変更は端末へ自動保存し、接続中はInboxへ同期します。
メモに保存期限はありません。通信できないときも本文と再送情報を保持し、再接続・再起動後に同期します。
管理画面で日記へ取り込んだメモは一覧から消えます。接続を解除された場合は設定の「接続し直す」を使います。

## 記録

「記録」タブでは、一日の移動と滞在を端末内に記録し、選んだ日の地図と時系列で見返せます。
最初に記録を開始したときに位置情報の許可を求めます。アプリを閉じている間も記録するには、設定で位置情報を「常に」にします。
位置情報を許可しない場合も、写真とメモはそのまま使えます。
記録がONのまま、位置情報が「常に」でない間、または「正確な位置情報」がオフの間は、記録タブに警告と設定アプリを開くボタンを出し、タブにバッジを付けます。おおよその位置は、精度が200mを超えるため地図と時系列には表示されません。通知は出しません。

- 滞在中は visit・significant change・CLMonitor の離脱条件だけで監視し、移動を検知すると標準の位置更新で軌跡を取ります。モーションの静止判定を監視に戻すきっかけに使います
- 観測は取得時の現地日付ごとに `Application Support/location-log/YYYY-MM-DD.jsonl` へ追記します。1行が1件の観測または記録の開始・停止・モード切替・権限変更・起動などのイベントです。JSONのキーはAndroid版と同じです
- 時系列は観測を滞在・移動・記録なし・記録オフに分けて表示します。滞在の半径や記録なしとみなす間隔は、1週間の検証で見直す仮の値です
- ツールバーからその日のJSONLを書き出したり、その日の記録を削除したりできます。記録はサーバーへ送信しません

地図の表示にはApple Mapsを使い、表示している範囲の地図データをAppleから取得します。

## 開発

XcodeプロジェクトはXcodeGenで生成します。

```sh
mise run ios:generate
open ios/PhotoInbox/PhotoInbox.xcodeproj
```

Bundle IDは `com.asonas.weblog.PhotoInbox`、Apple Developer Teamは `QYP65434UW` です。
実機では初回起動後、weblog.ason.as の端末設定で発行した12文字のコードを、各タブ右上の歯車（設定）から入力します。

## テスト

署名なしのSimulator向けビルドは、リポジトリのルートで `mise run ios:build` を実行します。

```sh
mise run ios:lint
mise run ios:test
mise run ios:coverage
```

`ios:coverage` はテストを実行し、API client、認証状態、upload処理を含む
`PhotoInbox.app` のファイル別coverageを表示します。

## 配布

iOSはXcode CloudからTestFlightへ配布します。GitHub Actionsのworkflow一覧だけで配布の有無を判断しないでください。
Xcodeプロジェクトの生成は [ci_post_clone.sh](ci_scripts/ci_post_clone.sh) が行います。
トリガーのブランチ・パス条件とTestFlightの配布グループはリポジトリ外のXcode Cloud設定です。

設定と実行結果は [App Store ConnectのPhotoInbox](https://appstoreconnect.apple.com/apps/6805918942) のXcode Cloudで、`Default` workflowの開始条件・アクション・配布先を確認します。
2026-10-03に、mainへpushした `10e9bf03507a67de75be97f911ab0ef17f6cc237` に対する `PhotoInbox | Default | Archive - iOS` の成功をGitHub check runsで確認しました。
全ブランチ・全パスのトリガー条件やTestFlightグループの現在値は、この実行結果だけでは確定しません。

対象SHAのチェックは次のコマンドで確認できます。

```sh
gh api "repos/asonas/weblog.ason.as/commits/$(git rev-parse HEAD)/check-runs" \
  --jq '.check_runs[] | select(.app.slug == "xcode-cloud") | {name,status,conclusion,details_url}'
```

`details_url`でビルドの対象SHAとArchive結果を確認し、TestFlightで処理完了・配布グループ・ビルド番号を照合します。
Archive成功だけでテスターへの配布完了とは扱いません。端末では新しいビルドへ更新して確認してください。
