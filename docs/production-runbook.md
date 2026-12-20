# Production runbook

このrunbookは、production deploymentの確認、GitHub OAuth credentialとsession secretのrotation、失敗時の復旧を扱います。
日常開発の手順は[README](../README.md)を参照してください。

## 原則

- secret値をGit、`.env`以外のtracked file、Terraform、GitHub Actions input、issue、log、command lineへ書かない。
- AWS credentialは`mairu exec --no-login`で非対話に取得する。
- production変更前にAWS account IDが`282782318939`であることを確認する。
- deployment対象は`Validate` workflowが成功したmainのSHAとする。
- application deploymentから`Apply production Terraform` workflowを起動しない。

## Deploymentの確認

RubyのLambda imageは`rubylang/ruby:4.0.10`と`aws_lambda_ric`を使います。AWS提供imageのRuby更新を待たずに、正規表現コンパイルの修正を含む版へ更新するためです。
`scripts/lambda-ruby-entrypoint.sh`がLambdaのcommandを`_HANDLER`へ渡します。Ruby更新時は、開発・CIの版と3つのRuby用Dockerfileを揃え、コンテナ内でRubyの版、ハンドラ起動、libvipsとqmdの読み込みを確認します。公開ワーカー（`Dockerfile.search-indexer`）では、`WeblogAuthoring::OgImage::Renderer.new.article("確認")` がPNGを返す事も確認します。このイメージのlibvipsは、文字を描くためにディストリビューションのパッケージを使っています。

mainへのpush後、`Validate`が成功すると、同じSHAを対象に`Deploy production`が起動します。
まずActionsで両workflowのhead SHAが一致していることを確認します。
`Deploy production`では、次の順序で成功を確認します。

1. 各Lambda imageの入力からcontent hashを計算
2. ECRにないimageだけをnative ARM64 runnerで並列buildし、サービス別CalVer tagを付与
3. checkout、site artifact metadata、Lambda image digestの検証
4. database schema適用
5. 変更されたLambdaをECR digestで更新
6. hash付きauthoring assetと`index.html`のupload
7. CloudFront invalidationの完了
8. HTML、HTMLが参照する全authoring asset、`GET /api/pages`のsmoke check
9. 成功したdeploymentのrelease manifestをS3へ記録
10. `static/authoring/assets/`だけのstale object削除

新規imageには`<service-name>.YYYY-MM-DD.N`形式のtagが付きます。日付はUTC、`N`はサービスごとのその日のbuild回数です。content hashが同じ既存imageを再利用した場合はbuild回数を増やしません。image準備jobはサービス単位で古いrunをキャンセルできます。production変更を行う`deploy` jobはキャンセルせず、image準備完了からsmoke checkまでの時間、CalVer tag、5分SLOの成否をworkflow summaryへ記録します。

Actions成功後、productionを読み取り専用checkで確認します。

```sh
mise run check:production
```

このcheckはAWS account、4つのLambdaのstateとlast update status、OAuth secretのmetadataだけを確認し、secret値を取得しません。

## 本番調査用のロール

本番の調査には `282782318939/weblog-investigation-production` を使います。`AdministratorAccess` は、Terraformのapplyと、このロールに無い操作にだけ使います。定義は `infra/production/investigation_access.tf` にあります。

```sh
mairu exec --no-login --server asonas-aws 282782318939/weblog-investigation-production -- \
  aws logs tail /weblog/lambda/draft-worker-production --region ap-northeast-1 --since 1h
```

| 区分 | できること |
| --- | --- |
| 読み取り | weblogのLambda設定、CloudWatch Logsとmetric、SQS・SNSの状態、S3 object、CloudFront・API Gateway・Route 53の設定、ECR imageの一覧、runtime roleのpolicy |
| 復旧操作 | Lambdaのinvoke、dead letter queueの再送、alert topicへのpublish、CloudFront invalidation、site bucketへのobject書き込み |
| database | `weblog_investigator` DB roleで `weblog_authoring` schemaをSELECT |
| できないこと | Parameter Storeの値の取得、Lambda codeの更新、ECRへのpush、S3 objectの削除、IAMとTerraform管理対象の設定変更 |

databaseには次のように接続します。

```sh
DSQL_HOST=<cluster endpoint> mairu exec --no-login --server asonas-aws 282782318939/weblog-investigation-production -- \
  bundle exec ruby -r ./lib/weblog_authoring/dsql_investigation_access \
  -e 'connection = AuroraDsql::Pg.connect(host: ENV.fetch("DSQL_HOST"), user: "weblog_investigator"); puts connection.exec(ARGV.fetch(0)).to_a' \
  "SELECT status, count(*) FROM weblog_authoring.pages GROUP BY status"
```

このロールでのTerraform planには `-refresh=false -lock=false` を付けます。Parameter Storeの値を読めないので、実環境の状態更新を伴うplanは失敗します。コードとstateの差分だけを確認でき、手作業による変更は検出できません。

```sh
mairu exec --no-login --server asonas-aws 282782318939/weblog-investigation-production -- \
  terraform -chdir=infra/production plan -refresh=false -lock=false
```

`weblog_investigator` はTerraformの外で作ります。permission setを作り直してIAM roleの名前が変わった時は、新しいARNで再実行します。`bin/bootstrap-dsql` は、このDB roleがある時に新しいtableへのSELECTを付与し直します。

```sh
mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  env DSQL_HOST=<cluster endpoint> DSQL_INVESTIGATION_ROLE_ARN=<AWSReservedSSO_weblog-investigation-production_* のARN> \
  bundle exec ruby bin/grant-dsql-investigation
```

## Release manifest

smoke checkに成功したdeploymentは、`deployments/<GitHub Actions run ID>-<run attempt>.json`へimmutable manifestを保存し、`deployments/latest.json`を同じ内容へ更新します。manifestにはdeploymentとvalidationのrun ID、source commit、実行日時、site artifact commit、各Lambda imageのrepository、digest、CalVer tag、content hash、build run IDが含まれます。

最新manifestを確認します。

```sh
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws s3 cp s3://weblog-asonas-site-production-282782318939/deployments/latest.json -
```

過去のdeploymentはActionsのrun IDを指定して確認します。

```sh
read -r DEPLOY_RUN_ID
read -r DEPLOY_RUN_ATTEMPT
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws s3 cp "s3://weblog-asonas-site-production-282782318939/deployments/${DEPLOY_RUN_ID}-${DEPLOY_RUN_ATTEMPT}.json" -
```

## Parameter Storeの秘密情報

秘密情報はStandard tierのSecureStringとして保存します。
Terraformは`value_wo`で空のJSONを初期値として作成し、実際の値は運用コマンドまたはAWS SDKで設定します。
`value_wo_version`を変更すると初期値で上書きされるため、credentialの更新には使いません。
Lambdaの`*_SECRET_ID`は先頭の`/`を除いた識別子を保持し、取得時に`/`を付けてParameter Storeのパスにします。

Secrets Managerからの切り替えは次の順序で行います。

1. 5件のParameter Storeリソースだけを対象に保存済みplanをapplyする。
2. SDKで既存値をコピーし、復号後の値をメモリ内で照合する。秘密情報をCLI引数やファイルに保存しない。
3. 稼働中のSecrets Manager参照権限を維持したまま、各runtimeへ対応する`ssm:GetParameter`権限を追加する。開発用はIdentity Center permission setへ専用のcustomer managed policyを追加する。
4. authoring、performance telemetry、inbox sync、Matrix notifier、Bluesky OAuthのLambdaを新しいimageへ更新し、秘密情報の取得とアプリの応答を確認する。
5. 新しい完全なplanを保存して確認し、旧secretと旧読み取り権限を削除する。旧secretの復旧猶予は7日間とする。

本番のWebmention機能を維持するため、plan時には現在の有効化設定を渡します。
2026-09-09時点では`webmention_receiver_enabled`、`webmention_verification_enabled`、`webmention_sender_enabled`、`webmention_alerting_enabled`がすべて`true`です。
各apply後のplanで、切り替えの残作業以外の差分がないことと、SecureStringの値がstateに保存されていないことを確認します。

## GitHub OAuth credentialの更新

OAuth Appで新しいclient secretを発行してから、既存の唯一の更新入口である`bin/configure-production-oauth`を使います。
このcommandは現在のsession secretを保持し、client IDとclient secretだけを更新します。

secret値をshell historyへ残さないよう、値は標準入力から読み取ります。

```sh
read -r GITHUB_CLIENT_ID
read -r -s GITHUB_CLIENT_SECRET
export GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  mise exec -- bin/configure-production-oauth
unset GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET
```

commandはsecret値を表示せず、更新したParameter Storeのパスだけを表示します。
更新後は新しいブラウザsessionでGitHub loginを確認し、`mise run check:production`を実行します。
確認が終わるまで古いOAuth credentialを失効させません。

## Session secretのrotation

session secretのrotationはOAuth credential更新と分けて実行します。
`bin/rotate-production-session-secret`はOAuth client IDとclient secretを保持し、128文字の新しいsession secretをprocess内で生成します。
値は引数、標準出力、Terraform state、tracked fileへ出しません。

```sh
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  mise exec -- bin/rotate-production-session-secret
```

rotationにより既存のlogin sessionは無効になります。
実行後はGitHubから再loginし、読み書き操作と`mise run check:production`を確認します。

## Failure pointと再開

| Failure point | Production state | 対応 |
| --- | --- | --- |
| Validate | 未変更 | failureを修正してmainへpushする。Deployは起動しない。 |
| SHA・artifact・Lambda image検証 | 未変更 | mismatchの原因を確認する。artifactの差し替えやtagの上書きはしない。 |
| database schema | schemaだけが一部適用された可能性がある | `bin/bootstrap-dsql`は冪等なので、原因修正後に同じmain SHAから再実行する。schemaを手作業で戻さない。 |
| Lambda image準備 | 未変更 | workflowを再実行する。ECRへpush済みのcontent hashは再利用され、未完了のimageだけがbuildされる。 |
| Lambda更新 | 一部Lambdaだけが新digestの場合がある | workflowを再実行する。現在のdigestと一致するLambda更新は省略される。 |
| asset upload | 新hash assetだけが追加された可能性がある | 旧HTMLと旧assetは残る。原因修正後に再実行する。 |
| HTML upload、invalidation、smoke check | 新HTMLが公開された可能性がある | 下記のS3 version復旧で直前のHTMLと必要なassetを戻し、invalidationとsmoke checkを行う。 |
| release manifest | deployment smoke checkは成功済みだが、最新manifestが更新されていない | workflowを再実行する。run ID別manifestは上書きせず、新しい成功runを`latest.json`へ記録する。 |
| stale asset削除 | deployment smoke checkは成功済み | 通常は復旧不要。以前のHTMLへ戻す場合は、そのHTMLが参照するasset versionも一緒に復旧する。 |

実行中のdeploymentはcancelしません。
新しいmain SHAが到着しても、production変更開始済みのrunを完了させてから次のrunを進めます。

## Webの手動復旧

site bucketはversioningが有効です。
復旧対象のversion IDと内容を確認してから、同じkeyへcopyしてcurrent versionにします。

```sh
readonly SITE_BUCKET=weblog-asonas-site-production-282782318939

mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws s3api list-object-versions --bucket "$SITE_BUCKET" --prefix index.html
```

確認したversion IDをshell変数へ設定し、`index.html`を復旧します。

```sh
read -r VERSION_ID
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws s3api copy-object \
    --bucket "$SITE_BUCKET" \
    --key index.html \
    --copy-source "${SITE_BUCKET}/index.html?versionId=${VERSION_ID}" \
    --metadata-directive COPY
```

復旧したHTMLが参照する`static/authoring/assets/`の各keyも同じ方法でversionを確認し、削除済みならそのversionを同じkeyへcopyします。
投稿assetを置く`assets/`や`assets/inbox/`は変更しません。

復旧後はCloudFront invalidationを作成し、完了を待ちます。
最後に`bin/smoke-production https://weblog.ason.as`と`mise run check:production`を実行します。

## Lambdaの手動復旧

ECR image tagはimmutableです。人がリリースを識別するtagは`<service-name>.YYYY-MM-DD.N`形式で、同じimageにcontent hash tagも付いています。
復旧先deploymentのrun ID別manifestから、各Lambdaの復旧対象digestとCalVer tagを個別に決めます。
4つのLambdaが同じ時点とは限らないため、1つのtagを全functionへ一括適用しません。

通常はGitHub Actionsの`Roll back production Lambda` workflowを使います。成功済みdeploymentのrun ID、run attempt、戻すserviceを明示して起動します。workflowはmanifestのschemaと識別子、serviceとrepositoryの対応、ECR上のdigestを検証し、選択したserviceだけを更新します。通常deploymentと同じconcurrency groupを使うため、実行中のproduction deployとは並行しません。

rollbackは自動起動せず、1回に1サービスだけを対象にします。完了後はworkflow summaryでmanifest、CalVer tag、digestを確認し、`mise run check:production`と対象機能の確認を行います。Web siteの復旧にはこのworkflowを使わず、前節のS3 version復旧を行います。

GitHub Actionsを利用できない場合だけ、以下の手順で同じdigestを手動適用します。

現在値と候補imageを読み取り確認します。

```sh
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws lambda get-function --function-name weblog-authoring-production

mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws ecr describe-images --repository-name weblog-authoring-production
```

対象tagを確認後、対応するrepository URLを含む完全なimage URIでfunctionを更新し、完了を待ちます。

```sh
read -r IMAGE_URI
mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws lambda update-function-code \
    --function-name weblog-authoring-production \
    --image-uri "$IMAGE_URI"

mise exec -- mairu exec --no-login --server asonas-aws 282782318939/AdministratorAccess -- \
  aws lambda wait function-updated-v2 --function-name weblog-authoring-production
```

search indexer、inbox sync、Matrix notifier、Bluesky OAuthも、それぞれのrepositoryとfunctionで同じ確認を行います。
復旧後は`mise run check:production`を実行し、公開HTMLとAPIもsmoke checkします。
