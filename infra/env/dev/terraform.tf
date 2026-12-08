terraform {
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # bucket, key and region are supplied with -backend-config at terraform init.
  backend "s3" {
    use_lockfile = true
    encrypt      = true
  }
}
