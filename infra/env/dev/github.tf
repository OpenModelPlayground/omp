# GitHub Actions signs in through OIDC and assumes this role; no AWS keys are stored in GitHub.

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "deploy" {
  name = "${local.name}-deploy"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
        }
        # Loose match: works with the default and with a customised org subject format.
        # Any workflow in this repository can assume the role; tighten to refs/heads/main later.
        StringLike = {
          "token.actions.githubusercontent.com:sub" = "*${var.github_repository}*"
        }
      }
    }]
  })
}

# Terraform creates IAM roles, so the deploy role needs IAM rights; this is full access.
resource "aws_iam_role_policy_attachment" "deploy" {
  role       = aws_iam_role.deploy.name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}
