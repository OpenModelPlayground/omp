provider "aws" {
  region            = var.aws_region
  s3_use_path_style = var.s3_use_path_style

  # All null by default; set aws_endpoint_url to point every service at one endpoint.
  endpoints {
    amplify        = var.aws_endpoint_url
    apigatewayv2   = var.aws_endpoint_url
    autoscaling    = var.aws_endpoint_url
    cloudwatch     = var.aws_endpoint_url
    cognitoidp     = var.aws_endpoint_url
    dynamodb       = var.aws_endpoint_url
    ec2            = var.aws_endpoint_url
    ecr            = var.aws_endpoint_url
    ecs            = var.aws_endpoint_url
    iam            = var.aws_endpoint_url
    lambda         = var.aws_endpoint_url
    logs           = var.aws_endpoint_url
    s3             = var.aws_endpoint_url
    secretsmanager = var.aws_endpoint_url
    sts            = var.aws_endpoint_url
  }

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "Terraform"
    }
  }
}
