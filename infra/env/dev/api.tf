# Lambda: the whole API

resource "aws_iam_role" "api" {
  name = "${local.name}-api"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "api_logs" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "api" {
  name = "api"
  role = aws_iam_role.api.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "Table"
        Effect   = "Allow"
        Action   = local.table_actions
        Resource = aws_dynamodb_table.main.arn
      },
      {
        Sid      = "Bucket"
        Effect   = "Allow"
        Action   = ["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = [aws_s3_bucket.data.arn, "${aws_s3_bucket.data.arn}/*"]
      },
      {
        Sid      = "Secret"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.app.arn
      },
      {
        Sid      = "Cognito"
        Effect   = "Allow"
        Action   = ["cognito-idp:AdminDeleteUser", "cognito-idp:AdminGetUser"]
        Resource = aws_cognito_user_pool.main.arn
      },
      {
        Sid      = "Worker"
        Effect   = "Allow"
        Action   = ["ecs:RunTask", "ecs:DescribeTasks", "ecs:StopTask"]
        Resource = "*"
        Condition = {
          ArnEquals = { "ecs:cluster" = aws_ecs_cluster.main.arn }
        }
      },
      {
        Sid      = "PassWorkerRoles"
        Effect   = "Allow"
        Action   = "iam:PassRole"
        Resource = [aws_iam_role.worker_task.arn, aws_iam_role.worker_execution.arn]
      },
    ]
  })
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-api"
  role             = aws_iam_role.api.arn
  filename         = "${path.module}/../../../build/api.zip"
  source_code_hash = filebase64sha256("${path.module}/../../../build/api.zip")
  handler          = "omp_api.handler.handler"
  runtime          = "python3.12"
  architectures    = ["arm64"]
  memory_size      = 512
  timeout          = 30

  environment {
    variables = {
      OMP_TABLE                 = aws_dynamodb_table.main.name
      OMP_BUCKET                = aws_s3_bucket.data.id
      OMP_USER_POOL_ID          = aws_cognito_user_pool.main.id
      OMP_USER_POOL_CLIENT_ID   = aws_cognito_user_pool_client.web.id
      OMP_SECRETS_ID            = aws_secretsmanager_secret.app.arn
      OMP_WORKER_LAUNCH         = "ecs"
      OMP_ECS_CLUSTER           = aws_ecs_cluster.main.name
      OMP_ECS_TASK_DEFINITION   = aws_ecs_task_definition.worker.family
      OMP_ECS_CAPACITY_PROVIDER = aws_ecs_capacity_provider.gpu.name
      OMP_MAX_LEASES            = tostring(local.max_leases)
      OMP_DEVICE                = var.worker_gpu ? "cuda" : "cpu"
      OMP_WEB_ORIGIN            = local.web_url
    }
  }
}

# API Gateway: the public HTTPS address in front of the Lambda

resource "aws_apigatewayv2_api" "main" {
  name          = local.name
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.main.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://${aws_cognito_user_pool.main.endpoint}"
    audience = [aws_cognito_user_pool_client.web.id]
  }
}

locals {
  # Route => whether it needs a Cognito token. The others carry an API key, a Stripe
  # signature or nothing (browser preflight), and the Lambda checks those itself.
  api_routes = {
    "ANY /v1/{proxy+}"     = true
    "OPTIONS /v1/{proxy+}" = false
    "OPTIONS /{proxy+}"    = false
    "POST /mcp"            = false
    "POST /stripe/webhook" = false
    "POST /serve/{proxy+}" = false
  }
}

resource "aws_apigatewayv2_route" "api" {
  for_each = local.api_routes

  api_id             = aws_apigatewayv2_api.main.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = each.value ? "JWT" : "NONE"
  authorizer_id      = each.value ? aws_apigatewayv2_authorizer.cognito.id : null
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = 25
    throttling_burst_limit = 50
  }
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowApiGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}
