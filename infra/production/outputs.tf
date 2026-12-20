output "dsql_cluster_arn" {
  description = "ARN of the production Aurora DSQL cluster."
  value       = aws_dsql_cluster.weblog.arn
}

output "dsql_cluster_id" {
  description = "ID of the production Aurora DSQL cluster."
  value       = aws_dsql_cluster.weblog.identifier
}

output "authoring_runtime_role_arn" {
  description = "IAM role assumed by the production authoring Lambda."
  value       = aws_iam_role.authoring_runtime.arn
}

output "authoring_ecr_repository_url" {
  description = "ECR repository URL for the production authoring Lambda image."
  value       = aws_ecr_repository.authoring.repository_url
}

output "authoring_lambda_function_name" {
  description = "Name of the production authoring Lambda function."
  value       = aws_lambda_function.authoring.function_name
}

output "webmention_receiver_lambda_function_name" {
  description = "Name of the production Webmention receiver Lambda function."
  value       = aws_lambda_function.webmention_receiver.function_name
}

output "webmention_worker_lambda_function_name" {
  description = "Name of the production Webmention worker Lambda function."
  value       = aws_lambda_function.webmention_worker.function_name
}

output "webmention_publisher_lambda_function_name" {
  description = "Name of the production Webmention site publisher Lambda function."
  value       = aws_lambda_function.webmention_publisher.function_name
}

output "webmention_cleanup_lambda_function_name" {
  description = "Name of the production Webmention cleanup Lambda function."
  value       = aws_lambda_function.webmention_cleanup.function_name
}

output "webmention_queue_url" {
  description = "URL of the production Webmention verification queue."
  value       = aws_sqs_queue.webmention.url
}

output "search_indexer_ecr_repository_url" {
  description = "ECR repository URL for the production search indexer Lambda image."
  value       = aws_ecr_repository.search_indexer.repository_url
}

output "search_indexer_lambda_function_name" {
  description = "Name of the production search indexer Lambda function."
  value       = aws_lambda_function.search_indexer.function_name
}

output "inbox_sync_runtime_role_arn" {
  description = "IAM role assumed by the production inbox sync Lambda."
  value       = aws_iam_role.inbox_sync_runtime.arn
}

output "inbox_sync_ecr_repository_url" {
  description = "ECR repository URL for the production inbox sync Lambda image."
  value       = aws_ecr_repository.inbox_sync.repository_url
}

output "inbox_sync_lambda_function_name" {
  description = "Name of the production inbox sync Lambda function."
  value       = aws_lambda_function.inbox_sync.function_name
}

output "inbox_alerts_topic_arn" {
  description = "Shared SNS topic for inbox and Webmention alarm and recovery notifications."
  value       = aws_sns_topic.inbox_alerts.arn
}

output "inbox_matrix_secret_arn" {
  description = "Parameter Store secret configured by the Matrix bot operator."
  value       = aws_ssm_parameter.inbox_matrix.arn
}

output "matrix_notifier_lambda_function_name" {
  description = "Name of the Lambda that forwards operational alerts to Matrix."
  value       = aws_lambda_function.matrix_notifier.function_name
}

output "bluesky_oauth_runtime_role_arn" {
  description = "IAM role assumed by the production Bluesky OAuth Lambda."
  value       = aws_iam_role.bluesky_oauth_runtime.arn
}

output "bluesky_oauth_ecr_repository_url" {
  description = "ECR repository URL for the production Bluesky OAuth Lambda image."
  value       = aws_ecr_repository.bluesky_oauth.repository_url
}

output "bluesky_oauth_lambda_function_name" {
  description = "Name of the production Bluesky OAuth Lambda function."
  value       = aws_lambda_function.bluesky_oauth.function_name
}

output "bluesky_oauth_secret_arn" {
  description = "ARN of the production Bluesky OAuth secret."
  value       = aws_ssm_parameter.bluesky_oauth.arn
}

output "draft_worker_runtime_role_arn" {
  description = "IAM role assumed by the production draft checkpoint worker."
  value       = aws_iam_role.draft_worker_runtime.arn
}

output "draft_worker_ecr_repository_url" {
  description = "ECR repository URL for the production draft checkpoint worker image."
  value       = aws_ecr_repository.draft_worker.repository_url
}

output "draft_worker_lambda_function_name" {
  description = "Name of the production draft checkpoint worker Lambda function."
  value       = aws_lambda_function.draft_worker.function_name
}

output "authoring_api_endpoint" {
  description = "Endpoint of the production authoring API. Reads are public and mutations require an application session."
  value       = aws_apigatewayv2_api.authoring.api_endpoint
}

output "authoring_oauth_secret_arn" {
  description = "ARN of the Parameter Store secret used by production GitHub OAuth."
  value       = aws_ssm_parameter.oauth.arn
}

output "development_inbox_sources_secret_arn" {
  description = "ARN of the development inbox source credentials secret."
  value       = aws_ssm_parameter.inbox_sources_development.arn
}

output "site_bucket_name" {
  description = "Name of the private production site bucket."
  value       = aws_s3_bucket.site.id
}

output "cloudfront_distribution_id" {
  description = "ID of the production CloudFront distribution."
  value       = aws_cloudfront_distribution.weblog.id
}

output "cloudfront_domain_name" {
  description = "Domain name of the production CloudFront distribution."
  value       = aws_cloudfront_distribution.weblog.domain_name
}

output "investigation_permission_set_arn" {
  description = "ARN of the IAM Identity Center permission set for production investigation."
  value       = aws_ssoadmin_permission_set.investigation.arn
}
