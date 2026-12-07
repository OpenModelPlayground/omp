# Infrastructure

Terraform for the dev environment is in `infra/env/dev`. It uses Terraform 1.11 or later (CI uses 1.17.3) and the AWS provider 6.75. GitHub Actions runs it from `.github/workflows/deploy.yml`.

## What gets created

All names start with `omp-dev`. Every resource is tagged with `Project`, `Environment` and `ManagedBy` through the provider's `default_tags`.

- S3: one private bucket for directions and exports. Public access is blocked, objects are encrypted with S3-managed keys, versioning is off, and incomplete multipart uploads are aborted after one day.
- DynamoDB: one on-demand table with keys `PK` and `SK`, TTL on `ttl`, and point-in-time recovery.
- Cognito: a user pool that uses the email address as the user name and verifies it with a code, and an app client without a secret that allows `USER_PASSWORD_AUTH` and refresh tokens.
- Secrets Manager: the secret `omp-dev/app`. Terraform writes placeholder values once, as a write-only value, so it never reads or overwrites what you put there later.
- Lambda: the API function from `build/api.zip` (Python 3.12, arm64, 512 MB, 30 s), its log group, and a role limited to the table, the bucket, the secret, two Cognito admin calls, starting and stopping worker tasks on this cluster, and passing the two worker task roles.
- API Gateway: an HTTP API with a `$default` stage, stage throttling, JSON access logs and one Lambda proxy integration (payload format 2.0). `ANY /v1/{proxy+}` goes through a JWT authorizer for the Cognito app client when `enable_jwt_authorizer` is true. `POST /mcp`, `POST /stripe/webhook`, `POST /serve/{proxy+}`, `OPTIONS /{proxy+}` and `OPTIONS /v1/{proxy+}` have no authorizer. The Lambda answers CORS itself.
- ECR: a repository for the worker image, with scan on push and a lifecycle rule that keeps the last 5 images.
- ECS: a cluster, a GPU task definition for the worker, and an EC2 capacity provider. The capacity provider uses an Auto Scaling group (0 to `max_leases` instances) built from a launch template with the ECS GPU-optimised Amazon Linux 2023 AMI. Managed scaling starts an instance when a task needs one and removes it when no task runs on it. Instances run in public subnets of the default VPC with a public IP and a security group that has no inbound rules.
- Amplify: an app and a `main` branch with no repository connection. CI uploads `web/` as a zip.
- CloudWatch: the alarm `omp-dev-lease-age` on the maximum of `OMP/LeaseAgeSeconds` over 5 minutes, with no dimensions. It fires when the value is above `lease_alarm_threshold_seconds`.
- IAM for GitHub Actions: an OIDC provider for `token.actions.githubusercontent.com` (optional) and the role `omp-dev-deploy`, which only workflows on the configured branch of the configured repository can assume.

Remote state uses the S3 backend with S3 lock files. The bucket, key and region are passed to `terraform init`.

## Variables

Required:

| Name | Meaning |
|---|---|
| `gpu_instance_type` | EC2 type for GPU workers. The worker uses one GPU; the model needs about 53 GB of GPU memory when unpacked. |
| `terraform_state_bucket` | The state bucket. The deploy role gets access to it. |

Optional, with defaults:

| Name | Default | Meaning |
|---|---|---|
| `aws_region` | `us-east-1` | Region for everything |
| `max_leases` | `2` | `OMP_MAX_LEASES` and the Auto Scaling group maximum |
| `credits_per_second` | `1` | `OMP_CREDITS_PER_SECOND` |
| `signup_credits` | `600` | `OMP_SIGNUP_CREDITS` |
| `enable_jwt_authorizer` | `true` | JWT authorizer on `/v1` routes |
| `api_throttling_burst_limit`, `api_throttling_rate_limit` | `50`, `25` | Stage throttling |
| `gpu_root_volume_size_gb` | `250` | Root volume for the image and model files |
| `gpu_ami_ssm_parameter` | AL2023 ECS GPU AMI | SSM parameter for the AMI |
| `worker_image_tag` | `latest` | Image tag in the task definition |
| `worker_memory_reservation_mib` | `8192` | Soft memory reservation of the worker |
| `vpc_id`, `subnet_ids` | default VPC and its default subnets | Where GPU instances run. Subnets must give instances a public IPv4 address. |
| `web_origin` | Amplify branch URL | `OMP_WEB_ORIGIN` |
| `lease_alarm_threshold_seconds` | `14400` | Alarm threshold |
| `alarm_sns_topic_arn` | none | SNS topic for alarm notifications |
| `log_retention_days` | `30` | Retention of all log groups |
| `github_repository`, `github_branch` | `OpenModelPlayground/omp`, `main` | Who may assume the deploy role |
| `create_github_oidc_provider` | `true` | Set to `false` if the account already has the GitHub OIDC provider |
| `lambda_zip_path` | `build/api.zip` | API package |
| `aws_endpoint_url`, `s3_use_path_style` | none, `false` | For a local emulator only |

CI passes `aws_region`, `gpu_instance_type` and `terraform_state_bucket` from repository variables. To change any other value for every run, commit it in `infra/env/dev/terraform.tfvars`. Put no secrets there.

## What the account owner supplies

In AWS:

1. An account and a region that offers the chosen GPU instance type in at least one default subnet.
2. Enough EC2 quota for `max_leases` GPU instances (Service Quotas, "Running On-Demand G and VT instances" or "Running On-Demand P instances", counted in vCPUs).
3. A state bucket, created once:

   ```sh
   aws s3api create-bucket --bucket <state-bucket> --region us-east-1
   aws s3api put-bucket-versioning --bucket <state-bucket> --versioning-configuration Status=Enabled
   aws s3api put-public-access-block --bucket <state-bucket> --public-access-block-configuration \
     BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
   ```

   Outside `us-east-1`, add `--create-bucket-configuration LocationConstraint=<region>` to the first command.
4. After the first apply, the real values in the secret `omp-dev/app`:

   ```sh
   aws secretsmanager put-secret-value --secret-id omp-dev/app --secret-string \
     '{"stripe_secret_key":"sk_...","stripe_webhook_secret":"whsec_...","hf_token":"hf_..."}'
   ```

   The Hugging Face token must have access to both model repositories in `docs/contracts.md`.
5. Optionally, an SNS topic for the alarm and SES for Cognito email. Without SES, Cognito sends from its default address, which has a low daily limit.

In Stripe: a webhook endpoint at `<api_url>stripe/webhook` (Terraform output `api_url`) with the events `checkout.session.completed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`. Its signing secret is `stripe_webhook_secret`. The Billing Portal must be turned on in the Stripe settings, with cancelling and card changes allowed.

In GitHub, these repository variables (Settings, Secrets and variables, Actions, Variables). No GitHub secrets are needed.

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | Terraform output `deploy_role_arn` |
| `AWS_REGION` | Same as `aws_region` |
| `GPU_INSTANCE_TYPE` | Same as `gpu_instance_type` |
| `TF_STATE_BUCKET` | The state bucket |

## How to deploy

The first apply runs on a machine with administrator credentials, because the deploy role does not exist yet:

```sh
scripts/build_lambda.sh
cd infra/env/dev
terraform init \
  -backend-config="bucket=<state-bucket>" \
  -backend-config="key=omp/dev/terraform.tfstate" \
  -backend-config="region=us-east-1"
terraform apply -var gpu_instance_type=<type> -var terraform_state_bucket=<state-bucket>
terraform output deploy_role_arn
```

Then set the GitHub variables above and push to `main`, or run the deploy workflow by hand. The workflow runs CI, builds `build/api.zip`, applies Terraform, builds and pushes the worker image as `latest` and as the commit SHA, writes `web/config.js` from the Terraform outputs, and deploys `web/` to Amplify. The site is at the `web_url` output.

The deploy role can change resources in this configuration, including IAM roles whose names start with `omp-dev-`. Treat write access to `main` as access to the account.

## Local emulator

The same configuration can be pointed at a local AWS emulator with `aws_endpoint_url` and `s3_use_path_style = true`. Use a local backend for that, in an override file that is not committed. With AWS Emulator 1.0.1109, all resources applied except `aws_s3_bucket`: the bucket is created, but the provider then reads its tags through S3 Control, whose host name (`<account>.127.0.0.1`) does not reach the emulator, and the apply waits until it times out.
