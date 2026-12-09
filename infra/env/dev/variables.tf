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

variable "github_repository_ids" {
  description = "The same repository as owner@id/name@id, the form GitHub uses in the OIDC subject when ids are on."
  type        = string
  default     = "OpenModelPlayground@352630085/omp@1446178482"
}

variable "worker_gpu" {
  description = "Run workers on a GPU. False runs the model on the CPU, which needs no GPU quota and is much slower."
  type        = bool
  default     = false
}

variable "worker_instance_type" {
  description = "EC2 instance type for workers. On CPU the model takes about 106 GB of memory; on GPU about 53 GB on one GPU."
  type        = string
  default     = "m7i.16xlarge"
}
