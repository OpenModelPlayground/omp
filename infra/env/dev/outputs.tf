output "amplify_app_id" {
  description = "Amplify app ID for the web site."
  value       = aws_amplify_app.web.id
}

output "amplify_branch" {
  description = "Amplify branch that CI deploys to."
  value       = aws_amplify_branch.main.branch_name
}

output "api_url" {
  description = "Base URL of the HTTP API."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "cognito_endpoint" {
  description = "Cognito API endpoint for the browser."
  value       = "https://cognito-idp.${local.region}.amazonaws.com/"
}

output "deploy_role_arn" {
  description = "IAM role assumed by the GitHub Actions deploy workflow."
  value       = aws_iam_role.deploy.arn
}

output "ecr_repository_url" {
  description = "ECR repository URL for the worker image."
  value       = aws_ecr_repository.worker.repository_url
}

output "region" {
  description = "AWS region of the deployment."
  value       = local.region
}

output "secret_id" {
  description = "Secrets Manager secret to fill in with the Stripe keys and Hugging Face token."
  value       = aws_secretsmanager_secret.app.name
}

output "user_pool_client_id" {
  description = "Cognito app client ID for the web site."
  value       = aws_cognito_user_pool_client.web.id
}

output "web_url" {
  description = "URL of the web site."
  value       = local.web_url
}
