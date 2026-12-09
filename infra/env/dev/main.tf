data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

locals {
  name       = "omp-dev"
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region
  max_leases = 1
  web_url    = "https://${aws_amplify_branch.main.branch_name}.${aws_amplify_app.web.default_domain}"
}

# S3: directions and exported models

resource "aws_s3_bucket" "data" {
  bucket = "${local.name}-data-${local.account_id}-${local.region}"
}

# DynamoDB: one table for everything else

resource "aws_dynamodb_table" "main" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "PK"
  range_key    = "SK"

  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
}

# Cognito: accounts

resource "aws_cognito_user_pool" "main" {
  name                     = local.name
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length = 12
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "web" {
  name                          = "${local.name}-web"
  user_pool_id                  = aws_cognito_user_pool.main.id
  explicit_auth_flows           = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
}

# Secrets Manager: Stripe keys and the Hugging Face token

resource "aws_secretsmanager_secret" "app" {
  name = "${local.name}/app"
}

# Write-only: the placeholder is sent once and never stored in state. Values written
# later by hand are left alone.
resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string_wo = jsonencode({
    stripe_secret_key     = "replace-me"
    stripe_webhook_secret = "replace-me"
    hf_token              = "replace-me"
  })
  secret_string_wo_version = 1
}
