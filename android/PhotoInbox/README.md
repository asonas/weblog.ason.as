# weblog for Android

今日を含む直近7日分の写真を撮影日ごとの一覧から選び、weblog.ason.as の写真インボックスへ送るAndroidアプリです。

「メモ」タブでは本文だけのメモを作成・編集できます。変更は端末へ自動保存し、接続中はInboxへ同期します。
メモに保存期限はありません。通信できないときも本文と再送情報を保持し、再接続・再起動後に同期します。
未送信のメモは、アプリを閉じた後もWorkManagerが通信できるときに送ります。何も入力せずに閉じた新規メモは残りません。
状態行には通信やサーバーの例外の文面は出さず、オフライン・未接続・接続解除などを日本語で案内します。
管理画面で日記へ取り込んだメモは一覧から消えます。端末の接続を解除された場合も、未送信の本文は保持します。

## 記録

「記録」タブでは、一日の移動と滞在を端末内に記録し、選んだ日の地図と時系列で見返せます。
記録の開始時に、位置情報、位置情報の「常に許可」、身体活動、通知の順に許可を求めます。位置情報以外を拒否しても記録は始まります。
位置情報を許可しない場合も、写真とメモはそのまま使えます。
許可が足りないために記録が欠ける場合は、記録タブにその旨と「設定を開く」ボタンを表示します。通知を許可しない選択は有効なままで、その場合は記録が止まっても通知で気づけない旨を記録タブに表示します。

- 記録中は通知付きの位置用フォアグラウンドサービスが動き続けます。滞在中はFused Location Providerの低消費電力の測位と滞在点のジオフェンスで監視し、Activity Recognitionの移動判定かジオフェンスの離脱で高精度の測位に切り替えます
- 端末の再起動とアプリの更新の後は、記録中で「常に許可」があれば自動で再開します。許可が無い場合は、その旨をイベントに残して再開を促す通知を出します。再開を促す通知は、常駐の通知とは別の通常の重要度のチャンネル「位置の記録の停止」で出します
- 移動判定やジオフェンスの離脱を受けた時に、サービスが止まっていて「常に許可」も無いため再開できなかった場合は、`resume_blocked` として記録に残します
- 観測は取得時の現地日付ごとに `noBackupFilesDir/location-log/YYYY-MM-DD.jsonl` へ追記します。形式はiOS版と同じです
- その日のJSONLを共有シートで書き出したり、その日の記録を削除したりできます。記録はサーバーへ送信しません

地図はMapLibreで表示し、背景にはOpenFreeMapのタイルを使います。表示している範囲の地図データをOpenFreeMapから取得します。

### Google Playへの配布前に必要な申告

この機能は `ACCESS_BACKGROUND_LOCATION` と位置用のフォアグラウンドサービスを使います。
Play Consoleの「アプリのコンテンツ」で、[バックグラウンドの位置情報](https://support.google.com/googleplay/android-developer/answer/9799150)と[フォアグラウンドサービス](https://support.google.com/googleplay/android-developer/answer/13392821)の申告が必要です。どちらもデモ動画を求められます。
mainへのpushで内部テストへ自動配布されるため、mergeの前に申告を済ませてください。内部テストトラックへのアップロードが申告の審査を待つかどうかは、ヘルプでは確認できていません。

## 必要環境

- mise
- Android 8.0（API 26）以降の端末

Windowsにmiseがない場合は、WinGetでインストールしてPowerShellを開き直します。

```powershell
winget install --id jdx.mise --exact
```

次にリポジトリのルートで以下を実行します。Temurin JDK 21、Android
SDK Command-line Tools、SDK 36、Build Tools 36.0.0、Platform Toolsが
インストールされます。

```powershell
mise run setup:android
```

## 開発

macOS / Linuxでは、リポジトリのルートからmise管理のJDK・SDKで実行します。

```sh
mise run android:build:unix
mise run android:test:unix
```

これらのタスクは `sh gradlew` を使うため、ラッパーの実行属性には依存しません。

Windowsではリポジトリのルートから次のコマンドでビルドします。

```powershell
mise run android:build
```

生成したAPKは`android/PhotoInbox/app/build/outputs/apk/debug/app-debug.apk`に
あります。

Android Studioでこのディレクトリを開く場合も、Gradle JDKにはJDK 21を
指定してください。miseを使わずに直接ビルドする場合は次のコマンドを使えます。

```sh
./gradlew assembleDebug
```

Windowsでは`gradlew.bat assembleDebug`を実行します。

## テスト

```sh
./gradlew test lint
```

Windowsではリポジトリのルートから次を実行できます。

```powershell
mise run android:test
```

## 実機での利用

1. APKを端末へインストールし、写真へのアクセスを許可します。Android 14以降で「写真を選択」を選んだ場合は、選んだ写真しか一覧に出ないため、その旨と選び直すボタンを一覧の上に表示します。許可を拒否した場合は、システム設定を開くボタンを表示します。
2. weblog.ason.as の管理画面で「端末」（`/authoring/devices`）を開き、「新たにペアリング」を押します。
3. アプリ右上の「設定」→「QRコードを読み取る」で、管理画面のQRコードを読み取ります。接続が完了すると管理画面の端末一覧に表示されます。
4. 直近7日分の写真から送る写真を選び、「選択中を送る」を押します。

QRコードはブラウザ内で生成し、接続先と12文字の使い捨てコード、有効期限を含みます。
有効期限は10分で、新しく発行すると前のコードは無効になります。
AndroidのQR読み取りはGoogle Play開発者サービスのCode Scannerを使用します。
カメラを利用できない場合やiOSアプリから接続する場合は、QRの横に表示される12文字のコードを設定画面へ手入力できます。

送信処理はWorkManagerの永続キューで行われます。送信済み・待機・失敗の件数を表示し、各写真には「待機中」「送信中」「再試行待ち」「失敗」のいずれかを表示します。
待機中の写真は、タップするとキューから外せます（送信が始まった写真は外せません）。失敗した写真は撮影日時の新しい順に並び、理由と問い合わせIDを確認して再送または送信対象から除外できます。「すべて再送」で、自動再試行の対象でない失敗をまとめて送り直します。
通信障害・408・429・5xxは自動再試行し（その間は「再試行待ち」と表示します）、それ以外の失敗は手動操作を待ちます。作者が操作した再送は、自動再試行の待ち時間（backoff）の後ろに連結せず、すぐに始めます。サイズ・SHA不正の再送では写真データを作り直します。同じMediaStore URIはキューへ重複登録されません。
接続が解除されて401になった写真は「接続し直す」へ案内し、再度接続すると自動で送り直します。未接続のときは、送信ボタンの横に接続の案内を表示します。メモリ不足で処理できない写真は失敗として記録し、再試行しません。送信tokenはAndroid Keystoreで暗号化されます。

写真はJPEGまたは透過を保持したPNGに変換し、25MiB以下になるよう品質・解像度を調整します。変換後の幅・高さも送信します。2400万画素を超える写真は、メモリを使い切らないよう粗く読み込んでから変換します。

戻るボタンは、メモの編集、メモや記録のタブ、写真のタブの順に戻ります。画面を回転しても、開いているタブとメモの編集は保たれます。記録中の通知を開くと記録タブが開きます。

## 配布

配布方法はGoogle Play Consoleの内部テストとします。
`android/PhotoInbox/` または `.github/workflows/android-internal.yml` の変更を
mainへpushすると、GitHub Actionsが単体テスト、署名済みAABのビルド、内部テストへの配布を実行します。
Actionsの「Android internal testing」からmainを指定して手動実行することもできます。

Google Playの認証にはWorkload Identity Federationを使います。
`weblog-ason-as` の `github-actions` プールは、このリポジトリのmainブランチに限定されています。
配布先は `com.asonas.weblog.PhotoInbox` の内部テストトラックです。
GitHub Secretsの `ANDROID_KEYSTORE_BASE64` にPKCS12形式のアップロード鍵、
`ANDROID_KEYSTORE_PASSWORD` に鍵のパスワードを登録します。鍵のエイリアスは `upload` です。
`versionCode` はworkflowの実行番号と再実行番号から生成します。

手動配布する場合は、Android Studioの「Generate Signed App Bundle or APK」で
同じアップロード鍵を使い、既存リリースより大きい `versionCode` のAABを内部テストへ登録します。
内部テスターの実機で次を確認してから段階的に配布します。

1. ペアリング後に写真を送信できる。
2. Webの写真インボックスに同じ写真が1件だけ表示される。
3. 写真を記事へ挿入して保存できる。
4. 保存後、使用済み写真がWebのインボックスから除去される。
5. Androidアプリでは送信済みになり、再選択できない。
