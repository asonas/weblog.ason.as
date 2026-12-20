locals {
  investigation_arn_prefix = "${var.aws_region}:${data.aws_caller_identity.current.account_id}"

  investigation_buckets = [
    aws_s3_bucket.site.arn,
    aws_s3_bucket.representative_article_logs.arn,
    aws_s3_bucket.cost_export.arn,
    "arn:aws:s3:::weblog-asonas-assets-prod-${data.aws_caller_identity.current.account_id}",
  ]

  investigation_dead_letter_queues = [
    aws_sqs_queue.search_index_dead_letter.arn,
    aws_sqs_queue.webmention_dead_letter.arn,
    aws_sqs_queue.webmention_publish_dead_letter.arn,
  ]

  investigation_source_queues = [
    aws_sqs_queue.search_index.arn,
    aws_sqs_queue.webmention.arn,
    aws_sqs_queue.webmention_publish.arn,
  ]
}

resource "aws_ssoadmin_permission_set" "investigation" {
  name             = "weblog-investigation-production"
  description      = "Inspect production weblog resources and run recovery operations"
  instance_arn     = one(data.aws_ssoadmin_instances.current.arns)
  session_duration = "PT8H"
}

data "aws_iam_policy_document" "investigation_read" {
  statement {
    sid    = "ListAcrossAccount"
    effect = "Allow"
    actions = [
      "cloudwatch:DescribeAlarms",
      "cloudwatch:GetDashboard",
      "cloudwatch:GetMetricData",
      "cloudwatch:GetMetricStatistics",
      "cloudwatch:ListDashboards",
      "cloudwatch:ListMetrics",
      "dsql:ListClusters",
      "ecr:DescribeRepositories",
      "events:ListRules",
      "iam:ListRoles",
      "lambda:GetAccountSettings",
      "lambda:GetEventSourceMapping",
      "lambda:ListEventSourceMappings",
      "lambda:ListFunctions",
      "logs:DescribeLogGroups",
      "logs:DescribeMetricFilters",
      "logs:DescribeQueries",
      "logs:GetQueryResults",
      "logs:StopQuery",
      "sns:ListTopics",
      "sqs:ListQueues",
      "ssm:DescribeParameters",
      "sts:GetCallerIdentity",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "InspectFunctions"
    effect = "Allow"
    actions = [
      "lambda:GetFunction",
      "lambda:GetFunctionConcurrency",
      "lambda:GetFunctionConfiguration",
      "lambda:GetFunctionEventInvokeConfig",
      "lambda:GetPolicy",
      "lambda:ListAliases",
      "lambda:ListTags",
      "lambda:ListVersionsByFunction",
    ]
    resources = ["arn:aws:lambda:${local.investigation_arn_prefix}:function:weblog-*"]
  }

  statement {
    sid    = "ReadLogs"
    effect = "Allow"
    actions = [
      "logs:DescribeLogStreams",
      "logs:FilterLogEvents",
      "logs:GetLogEvents",
      "logs:GetLogGroupFields",
      "logs:StartLiveTail",
      "logs:StartQuery",
    ]
    resources = [
      "arn:aws:logs:${local.investigation_arn_prefix}:log-group:/weblog/*",
      "arn:aws:logs:${local.investigation_arn_prefix}:log-group:/aws/lambda/weblog-*",
      "arn:aws:logs:${local.investigation_arn_prefix}:log-group:/aws/apigateway/weblog-*",
    ]
  }

  statement {
    sid    = "InspectQueuesAndTopics"
    effect = "Allow"
    actions = [
      "sns:GetTopicAttributes",
      "sns:ListSubscriptionsByTopic",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:ListDeadLetterSourceQueues",
      "sqs:ListMessageMoveTasks",
    ]
    resources = [
      "arn:aws:sns:${local.investigation_arn_prefix}:weblog-*",
      "arn:aws:sqs:${local.investigation_arn_prefix}:weblog-*",
    ]
  }

  statement {
    sid    = "InspectBuckets"
    effect = "Allow"
    actions = [
      "s3:GetBucketLocation",
      "s3:GetBucketVersioning",
      "s3:GetLifecycleConfiguration",
      "s3:ListBucket",
      "s3:ListBucketVersions",
    ]
    resources = local.investigation_buckets
  }

  statement {
    sid    = "ReadObjects"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:GetObjectAttributes",
      "s3:GetObjectTagging",
      "s3:GetObjectVersion",
    ]
    resources = [for bucket in local.investigation_buckets : "${bucket}/*"]
  }

  statement {
    sid    = "InspectDelivery"
    effect = "Allow"
    actions = [
      "cloudfront:DescribeFunction",
      "cloudfront:GetCachePolicy",
      "cloudfront:GetDistribution",
      "cloudfront:GetDistributionConfig",
      "cloudfront:GetFunction",
      "cloudfront:GetInvalidation",
      "cloudfront:GetOriginRequestPolicy",
      "cloudfront:GetResponseHeadersPolicy",
      "cloudfront:ListCachePolicies",
      "cloudfront:ListDistributions",
      "cloudfront:ListFunctions",
      "cloudfront:ListInvalidations",
      "cloudfront:ListOriginRequestPolicies",
      "cloudfront:ListResponseHeadersPolicies",
      "route53:GetHostedZone",
      "route53:ListHostedZones",
      "route53:ListHostedZonesByName",
      "route53:ListResourceRecordSets",
      "route53:ListTagsForResource",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "InspectApi"
    effect  = "Allow"
    actions = ["apigateway:GET"]
    resources = [
      "arn:aws:apigateway:${var.aws_region}::/apis/${aws_apigatewayv2_api.authoring.id}",
      "arn:aws:apigateway:${var.aws_region}::/apis/${aws_apigatewayv2_api.authoring.id}/*",
    ]
  }

  statement {
    sid    = "InspectSchedulesAndImages"
    effect = "Allow"
    actions = [
      "ecr:DescribeImages",
      "ecr:GetLifecyclePolicy",
      "ecr:ListImages",
      "events:DescribeRule",
      "events:ListTargetsByRule",
    ]
    resources = [
      "arn:aws:ecr:${local.investigation_arn_prefix}:repository/weblog-*",
      "arn:aws:events:${local.investigation_arn_prefix}:rule/weblog-*",
    ]
  }

  statement {
    sid    = "InspectRuntimeRoles"
    effect = "Allow"
    actions = [
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListRolePolicies",
    ]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/weblog-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/Weblog*",
    ]
  }

  # The database role mapped to this permission set is limited to SELECT by bin/grant-dsql-investigation.
  statement {
    sid    = "QueryDatabase"
    effect = "Allow"
    actions = [
      "dsql:DbConnect",
      "dsql:GetCluster",
    ]
    resources = [aws_dsql_cluster.weblog.arn]
  }

  # terraform plan -refresh=false reads the state and resolves the data sources of this root.
  statement {
    sid       = "FindTerraformState"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::weblog-asonas-terraform-state"]
  }

  statement {
    sid       = "ReadTerraformState"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::weblog-asonas-terraform-state/production/terraform.tfstate"]
  }

  statement {
    sid    = "ResolveIdentityCenterData"
    effect = "Allow"
    actions = [
      "sso:DescribePermissionSet",
      "sso:ListInstances",
      "sso:ListPermissionSets",
      "sso:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # Parameter Store holds the production credentials. A later Allow must not expose their values.
  statement {
    sid    = "DenySecretValues"
    effect = "Deny"
    actions = [
      "kms:Decrypt",
      "ssm:GetParameter",
      "ssm:GetParameterHistory",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
    ]
    resources = ["*"]
  }
}

resource "aws_ssoadmin_permission_set_inline_policy" "investigation" {
  instance_arn       = one(data.aws_ssoadmin_instances.current.arns)
  permission_set_arn = aws_ssoadmin_permission_set.investigation.arn
  inline_policy      = jsonencode(jsondecode(data.aws_iam_policy_document.investigation_read.json))
}

data "aws_iam_policy_document" "investigation_recovery" {
  statement {
    sid       = "InvokeFunctions"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:${local.investigation_arn_prefix}:function:weblog-*"]
  }

  statement {
    sid    = "RedriveDeadLetters"
    effect = "Allow"
    actions = [
      "sqs:CancelMessageMoveTask",
      "sqs:DeleteMessage",
      "sqs:ReceiveMessage",
      "sqs:StartMessageMoveTask",
    ]
    resources = local.investigation_dead_letter_queues
  }

  statement {
    sid       = "RequeueMessages"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = local.investigation_source_queues
  }

  statement {
    sid       = "PublishAlerts"
    effect    = "Allow"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.inbox_alerts.arn]
  }

  statement {
    sid       = "InvalidatePublicCache"
    effect    = "Allow"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [aws_cloudfront_distribution.weblog.arn]
  }

  statement {
    sid       = "RestoreSiteObjects"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]
  }
}

resource "aws_iam_policy" "investigation_recovery" {
  name   = "WeblogInvestigationRecovery"
  policy = data.aws_iam_policy_document.investigation_recovery.json
}

resource "aws_ssoadmin_customer_managed_policy_attachment" "investigation_recovery" {
  instance_arn       = one(data.aws_ssoadmin_instances.current.arns)
  permission_set_arn = aws_ssoadmin_permission_set.investigation.arn

  customer_managed_policy_reference {
    name = aws_iam_policy.investigation_recovery.name
    path = aws_iam_policy.investigation_recovery.path
  }
}

resource "aws_ssoadmin_account_assignment" "investigation" {
  instance_arn       = one(data.aws_ssoadmin_instances.current.arns)
  permission_set_arn = aws_ssoadmin_permission_set.investigation.arn
  principal_id       = var.investigation_user_id
  principal_type     = "USER"
  target_id          = data.aws_caller_identity.current.account_id
  target_type        = "AWS_ACCOUNT"

  depends_on = [
    aws_ssoadmin_permission_set_inline_policy.investigation,
    aws_ssoadmin_customer_managed_policy_attachment.investigation_recovery,
  ]
}
