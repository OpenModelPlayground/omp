variable "aws_region" {
  description = "AWS region for all resources."
  type        = string
  default     = "us-east-1"
}

variable "github_repository" {
  description = "GitHub repository (owner/name) whose main branch may deploy."
  type        = string
  default     = "OpenModelPlayground/omp"
}

variable "gpu_instance_type" {
  description = "EC2 instance type for GPU workers. Its single GPU needs about 53 GB of memory for the unpacked model."
  type        = string
}
