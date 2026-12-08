# Static site in web/, deployed by CI as a zip (no repository connection).
resource "aws_amplify_app" "web" {
  name     = local.name
  platform = "WEB"
}

resource "aws_amplify_branch" "main" {
  app_id      = aws_amplify_app.web.id
  branch_name = "main"
  stage       = "PRODUCTION"
}
