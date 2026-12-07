locals {
  name       = "${var.project_name}-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region

  vpc_id     = coalesce(var.vpc_id, one(data.aws_vpc.default[*].id))
  subnet_ids = coalesce(var.subnet_ids, one(data.aws_subnets.default[*].ids))

  lambda_zip_path = coalesce(var.lambda_zip_path, "${path.module}/../../../build/api.zip")
  web_url         = "https://${aws_amplify_branch.main.branch_name}.${aws_amplify_app.web.default_domain}"
  web_origin      = coalesce(var.web_origin, local.web_url)
}
