locals {
  table_actions = [
    "dynamodb:BatchGetItem",
    "dynamodb:BatchWriteItem",
    "dynamodb:ConditionCheckItem",
    "dynamodb:DeleteItem",
    "dynamodb:GetItem",
    "dynamodb:PutItem",
    "dynamodb:Query",
    "dynamodb:Scan",
    "dynamodb:TransactWriteItems",
    "dynamodb:UpdateItem",
  ]
}

# ECR: where CI pushes the worker image

resource "aws_ecr_repository" "worker" {
  name = "${local.name}-worker"
}

# ECS cluster. It owns no machines until a lease asks for one.

resource "aws_ecs_cluster" "main" {
  name = local.name
}

# GPU machines: role, firewall, launch template, Auto Scaling group

resource "aws_iam_role" "gpu_instance" {
  name = "${local.name}-gpu-instance"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ec2.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "gpu_instance" {
  role       = aws_iam_role.gpu_instance.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role"
}

resource "aws_iam_instance_profile" "gpu_instance" {
  name = "${local.name}-gpu-instance"
  role = aws_iam_role.gpu_instance.name
}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

resource "aws_security_group" "worker" {
  name        = "${local.name}-worker"
  description = "GPU workers: outbound only"
  vpc_id      = data.aws_vpc.default.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_launch_template" "gpu" {
  name          = "${local.name}-gpu"
  image_id      = "resolve:ssm:/aws/service/ecs/optimized-ami/amazon-linux-2023/${var.worker_gpu ? "gpu/" : ""}recommended/image_id"
  instance_type = var.worker_instance_type

  user_data = base64encode(<<-EOT
    #!/bin/bash
    cat >> /etc/ecs/ecs.config <<EOF
    ECS_CLUSTER=${aws_ecs_cluster.main.name}
    ECS_ENABLE_GPU_SUPPORT=${var.worker_gpu}
    EOF
  EOT
  )

  iam_instance_profile {
    arn = aws_iam_instance_profile.gpu_instance.arn
  }

  network_interfaces {
    associate_public_ip_address = true
    security_groups             = [aws_security_group.worker.id]
  }

  block_device_mappings {
    device_name = "/dev/xvda"

    ebs {
      volume_size = 250
      volume_type = "gp3"
      iops        = 4000
      throughput  = 1000
      encrypted   = true
    }
  }

  # Hop limit 1 keeps the worker container away from the machine's own credentials.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
}

resource "aws_autoscaling_group" "gpu" {
  name                  = "${local.name}-gpu"
  min_size              = 0
  max_size              = local.max_leases
  vpc_zone_identifier   = data.aws_subnets.default.ids
  protect_from_scale_in = true

  launch_template {
    id      = aws_launch_template.gpu.id
    version = "$Latest"
  }

  tag {
    key                 = "AmazonECSManaged"
    value               = "true"
    propagate_at_launch = true
  }

  lifecycle {
    ignore_changes = [desired_capacity]
  }
}

# The capacity provider lets ECS start a machine when a task is waiting and stop it when none is.

resource "aws_ecs_capacity_provider" "gpu" {
  name = "${local.name}-gpu"

  auto_scaling_group_provider {
    auto_scaling_group_arn         = aws_autoscaling_group.gpu.arn
    managed_termination_protection = "ENABLED"

    managed_scaling {
      status          = "ENABLED"
      target_capacity = 100
    }
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = [aws_ecs_capacity_provider.gpu.name]
}

# Worker task: two roles, a log group and the task definition

locals {
  ecs_tasks_assume = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role" "worker_execution" {
  name               = "${local.name}-worker-execution"
  assume_role_policy = local.ecs_tasks_assume
}

resource "aws_iam_role_policy_attachment" "worker_execution" {
  role       = aws_iam_role.worker_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "worker_task" {
  name               = "${local.name}-worker-task"
  assume_role_policy = local.ecs_tasks_assume
}

resource "aws_iam_role_policy" "worker_task" {
  name = "worker-task"
  role = aws_iam_role.worker_task.id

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
        Sid       = "Metrics"
        Effect    = "Allow"
        Action    = "cloudwatch:PutMetricData"
        Resource  = "*"
        Condition = { StringEquals = { "cloudwatch:namespace" = "OMP" } }
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/ecs/${local.name}-worker"
  retention_in_days = 30
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${local.name}-worker"
  requires_compatibilities = ["EC2"]
  task_role_arn            = aws_iam_role.worker_task.arn
  execution_role_arn       = aws_iam_role.worker_execution.arn

  container_definitions = jsonencode([{
    name              = "worker"
    image             = "${aws_ecr_repository.worker.repository_url}:latest"
    essential         = true
    memoryReservation = var.worker_gpu ? 8192 : 120000
    stopTimeout       = 120

    resourceRequirements = var.worker_gpu ? [{ type = "GPU", value = "1" }] : []

    environment = [
      { name = "AWS_DEFAULT_REGION", value = local.region },
      { name = "OMP_TABLE", value = aws_dynamodb_table.main.name },
      { name = "OMP_BUCKET", value = aws_s3_bucket.data.id },
      { name = "OMP_SECRETS_ID", value = aws_secretsmanager_secret.app.arn },
      { name = "OMP_DEVICE", value = var.worker_gpu ? "cuda" : "cpu" },
      { name = "OMP_MAX_LEASES", value = tostring(local.max_leases) },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.worker.name
        awslogs-region        = local.region
        awslogs-stream-prefix = "worker"
      }
    }
  }])
}

# CloudWatch alarm: a lease that has run for more than four hours

resource "aws_cloudwatch_metric_alarm" "lease_age" {
  alarm_name          = "${local.name}-lease-age"
  namespace           = "OMP"
  metric_name         = "LeaseAgeSeconds"
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 14400
  treat_missing_data  = "notBreaching"
}
