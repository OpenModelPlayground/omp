variable "alarm_sns_topic_arn" {
  description = "SNS topic ARN notified when the lease age alarm changes state. Null sends no notifications."
  type        = string
  default     = null
}

variable "api_throttling_burst_limit" {
  description = "Burst limit for the API Gateway $default stage."
  type        = number
  default     = 50
}

variable "api_throttling_rate_limit" {
  description = "Steady-state requests per second for the API Gateway $default stage."
  type        = number
  default     = 25
}

variable "aws_endpoint_url" {
  description = "Endpoint URL used for every AWS service, for a local emulator. Null uses the real AWS endpoints."
  type        = string
  default     = null
}

variable "aws_region" {
  description = "AWS region for all resources."
  type        = string
  default     = "us-east-1"
}

variable "create_github_oidc_provider" {
  description = "Create the GitHub Actions OIDC provider. Set to false if the account already has one for token.actions.githubusercontent.com."
  type        = bool
  default     = true
}

variable "credits_per_second" {
  description = "Credits billed per second of a ready GPU lease (OMP_CREDITS_PER_SECOND)."
  type        = number
  default     = 1
}

variable "enable_jwt_authorizer" {
  description = "Protect /v1 routes with an API Gateway JWT authorizer for the Cognito app client. False leaves token checks to the Lambda."
  type        = bool
  default     = true
}

variable "environment" {
  description = "Environment name, used in resource names and tags."
  type        = string
  default     = "dev"
}

variable "github_branch" {
  description = "Branch whose workflows may assume the deploy role."
  type        = string
  default     = "main"
}

variable "github_repository" {
  description = "GitHub repository (owner/name) whose workflows may assume the deploy role."
  type        = string
  default     = "OpenModelPlayground/omp"
}

variable "gpu_ami_ssm_parameter" {
  description = "SSM parameter holding the ECS GPU-optimised AMI ID, resolved by the launch template at each launch."
  type        = string
  default     = "/aws/service/ecs/optimized-ami/amazon-linux-2023/gpu/recommended/image_id"
}

variable "gpu_instance_type" {
  description = "EC2 instance type for GPU workers. The worker runs on one GPU and the model needs about 53 GB of GPU memory in total when unpacked, so pick a type whose single GPU has at least that much and that is offered in the chosen subnets."
  type        = string
}

variable "gpu_root_volume_size_gb" {
  description = "Root EBS volume size in GiB for GPU instances. Holds the worker image and the downloaded model files."
  type        = number
  default     = 250
}

variable "lambda_zip_path" {
  description = "Path to the API Lambda package. Null uses build/api.zip at the repository root."
  type        = string
  default     = null
}

variable "lease_alarm_threshold_seconds" {
  description = "Alarm when the maximum OMP/LeaseAgeSeconds exceeds this value."
  type        = number
  default     = 14400
}

variable "log_retention_days" {
  description = "Retention in days for the Lambda, API access and worker log groups."
  type        = number
  default     = 30
}

variable "max_leases" {
  description = "Maximum GPU leases running at once (OMP_MAX_LEASES). Also the maximum size of the GPU Auto Scaling group."
  type        = number
  default     = 2

  validation {
    condition     = var.max_leases >= 1
    error_message = "max_leases must be at least 1."
  }
}

variable "project_name" {
  description = "Project name, used in resource names and tags."
  type        = string
  default     = "omp"
}

variable "s3_use_path_style" {
  description = "Use path-style S3 addressing in the provider, for a local emulator."
  type        = bool
  default     = false
}

variable "signup_credits" {
  description = "Credits granted to a new account (OMP_SIGNUP_CREDITS)."
  type        = number
  default     = 600
}

variable "subnet_ids" {
  description = "Subnets for GPU instances. They must assign public IPv4 addresses, since the workers have no NAT. Null uses the default subnets of the VPC."
  type        = list(string)
  default     = null
}

variable "terraform_state_bucket" {
  description = "S3 bucket holding Terraform state. The deploy role gets read and write access to it."
  type        = string
}

variable "vpc_id" {
  description = "VPC for the worker security group. Null uses the default VPC."
  type        = string
  default     = null
}

variable "web_origin" {
  description = "Origin of the web site (OMP_WEB_ORIGIN). Null uses the Amplify branch URL."
  type        = string
  default     = null
}

variable "worker_image_tag" {
  description = "Tag of the worker image in ECR used by the task definition."
  type        = string
  default     = "latest"
}

variable "worker_memory_reservation_mib" {
  description = "Soft memory reservation in MiB for the worker container."
  type        = number
  default     = 8192
}
