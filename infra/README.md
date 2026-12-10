# Infrastructure

Terraform for the one environment, `dev`, is in `infra/env/dev`. It is about 660 lines in eight files. This document walks through every block: what it creates, why the project needs it, and what to watch for.

All names start with `omp-dev`. Nothing here has run against a real AWS account yet; `terraform validate` passes.

## The picture

```
browser ──> Amplify (static pages)
   │
   ├──> Cognito (sign up, sign in)
   │
   └──> API Gateway ──> Lambda (the whole API)
                          │
                          ├── DynamoDB (accounts, projects, jobs, leases, credits)
                          ├── S3 (directions, exported models)
                          ├── Secrets Manager (Stripe keys, Hugging Face token)
                          └── ECS RunTask ──> GPU machine ──> worker container
                                                               │
                                              reads jobs from DynamoDB, writes results back
```

The GPU worker has no inbound ports. It asks DynamoDB for work every 300 ms, so nothing on the internet can call it.

## File by file

### `terraform.tf`: versions and where state lives

- **`required_version`, `required_providers`**: Terraform 1.11 or later and AWS provider 6.75 or a later 6.x. 1.11 is needed for write-only values (see the secret below).
- **`backend "s3"`**: Terraform keeps its record of what exists (the state) in an S3 bucket you create by hand once. `use_lockfile` stops two applies from running at the same time. The bucket name is passed at `terraform init`, so it is not in the code.

Caveat: the state bucket is the one thing Terraform cannot create for itself. If it is lost, Terraform no longer knows what it made.

### `providers.tf`: the AWS connection

- **`provider "aws"`**: the region, and two tags (`Project`, `ManagedBy`) put on everything so the resources are easy to find and to cost.

### `variables.tf`: the three inputs

| Variable | Default | Meaning |
|---|---|---|
| `aws_region` | `us-east-1` | Where everything runs |
| `github_repository` | `OpenModelPlayground/omp` | The repository whose `main` branch may deploy |
| `worker_gpu` | `false` | `true` runs workers on a GPU; `false` runs the model on the CPU |
| `worker_instance_type` | `m7i.16xlarge` | The EC2 machine type for workers |

Workers run on the CPU by default, because a GPU needs a quota increase from AWS that the account does not have yet. Resource names still say `gpu`.

- On CPU the model is loaded as 32-bit numbers and takes about 106 GB of memory, so the default machine has 256 GB and 64 vCPUs. `max_leases` is 1 so that one machine fits a 64 vCPU quota for standard instances. Check that quota (Service Quotas, "Running On-Demand Standard instances") before the first experiment.
- CPU is far slower. Probes and the Instant benchmark are a handful of forward passes and should take minutes. Chat streams slowly. The Full benchmark and Tune run hundreds of generations and may take hours; nothing has been timed on the real model.
- For a GPU later: set `worker_gpu = true` and a type whose single GPU has at least 53 GB, and raise `max_leases` in `main.tf`.

Everything else that used to be a variable is now a fixed value in the code (see "What was removed").

### `main.tf`: storage, accounts, secrets

- **`data "aws_caller_identity"`, `data "aws_region"`**: look up the account number and region, used in names.
- **`locals`**: the name prefix `omp-dev`, `max_leases = 2` (how many GPUs can run at once) and the web site address.
- **`aws_s3_bucket.data`** (S3): holds probe directions and exported models, which are too large for a database. The name includes the account number and region because bucket names are global.
  - Caveat: it relies on AWS defaults for new buckets: public access blocked, objects encrypted, no versioning. A deleted export is gone.
  - Caveat: `terraform destroy` fails while the bucket has objects in it.
- **`aws_dynamodb_table.main`** (DynamoDB): one table for accounts, projects, edits, probes, benchmarks, jobs, leases, credits and API keys. `PAY_PER_REQUEST` means no capacity to plan and no cost when idle. `PK` and `SK` are the two parts of every item's key. The `ttl` block lets DynamoDB delete finished jobs and old Stripe event markers by itself.
  - Caveat: no backups. Point-in-time recovery was removed for simplicity; add `point_in_time_recovery { enabled = true }` before real users arrive.
  - Caveat: expired items can linger for a day or two before DynamoDB removes them.
- **`aws_cognito_user_pool.main`** (Cognito): stores accounts and passwords so the project never handles a password itself. People sign in with their email address, confirmed by a mailed code. Passwords need 12 characters. Password reset goes through the verified email.
  - Caveat: without SES set up, Cognito sends mail from its own address with a limit of about 50 messages a day.
  - Caveat: `username_attributes` cannot be changed later without replacing the pool, which deletes all accounts.
- **`aws_cognito_user_pool_client.web`**: the identity the web pages use when they talk to Cognito. It has no secret, because a browser cannot keep one. `USER_PASSWORD_AUTH` lets our own login page send the email and password. `prevent_user_existence_errors` makes "wrong password" and "no such account" look the same.
- **`aws_secretsmanager_secret.app`** (Secrets Manager): one secret, `omp-dev/app`, holding the Stripe secret key, the Stripe webhook secret and the Hugging Face token. It keeps them out of the code, out of Terraform state and out of GitHub.
- **`aws_secretsmanager_secret_version.app`**: writes placeholder text once. It is "write-only", so Terraform never reads the secret back and never overwrites the real values you put in later.
  - Caveat: until you replace the placeholders, payments and model downloads fail.
  - Caveat: a deleted secret keeps its name reserved for 30 days.

### `api.tf`: the API

- **`aws_iam_role.api`**: the identity the Lambda runs as.
- **`aws_iam_role_policy_attachment.api_logs`**: AWS's standard policy that lets a Lambda write its logs.
- **`aws_iam_role_policy.api`**: what else the Lambda may do, and nothing more: read and write the one table and the one bucket, read the one secret, look up and delete users in the one user pool, start, inspect and stop tasks on the one ECS cluster, and hand the two worker roles to ECS.
- **`aws_lambda_function.api`** (Lambda): the whole API in one function, built from `build/api.zip`. A Lambda costs nothing while nobody calls it, which suits a project with few users. 512 MB and a 30 second limit; it never touches the model, so it needs no more. The `environment` block tells the code the names of the table, bucket, pool, secret and cluster.
  - Caveat: `build/api.zip` must exist before `terraform plan` (run `scripts/build_lambda.sh`).
  - Caveat: Lambda creates its own log group and keeps logs for ever. Set a retention in the console if cost matters.
  - Caveat: sign-up credits (600) and credits per second (2 on CPU, 3 on GPU) are defaults in the Python code now, not Terraform settings.
- **`aws_apigatewayv2_api.main`** (API Gateway): gives the Lambda a public HTTPS address. The HTTP API kind is the cheaper and simpler of the two that API Gateway offers.
- **`aws_apigatewayv2_integration.api`**: says "send requests to the Lambda".
- **`aws_apigatewayv2_authorizer.cognito`**: checks the Cognito token on a request before the Lambda runs. The Lambda checks it again itself, so this is a second layer.
- **`local.api_routes`, `aws_apigatewayv2_route.api`**: the paths the API accepts.

  | Route | Token checked by API Gateway | Who calls it |
  |---|---|---|
  | `ANY /v1/{proxy+}` | yes | the web pages |
  | `OPTIONS /v1/{proxy+}`, `OPTIONS /{proxy+}` | no | the browser's permission check before a cross-site request, which carries no token |
  | `POST /mcp` | no | external agents, with an API key the Lambda checks |
  | `POST /serve/{proxy+}` | no | callers of an exported model, with an API key |
  | `POST /stripe/webhook` | no | Stripe, with a signature the Lambda checks |

- **`aws_apigatewayv2_stage.default`**: publishes the routes, and limits traffic to 25 requests a second with bursts of 50.
  - Caveat: API Gateway cuts any request off at 30 seconds. That is why every model action is a job the page polls for.
  - Caveat: there are no access logs. Failed requests that never reach the Lambda leave no trace.
- **`aws_lambda_permission.api_gateway`**: allows API Gateway to call the Lambda.

### `worker.tf`: the GPU side

- **`local.table_actions`**: the list of DynamoDB actions, shared by the API and the worker.
- **Model cache**: the first worker start downloads the model from Hugging Face and copies it to `models/` in the bucket (about 53 GB a model, roughly $1.20 a month). Later starts read it from the bucket. The disk has 1,000 MB/s throughput so the copy is not held back by the default 125 MB/s.
  - Caveat: delete `models/<id>/` in the bucket to fetch a model again after it changes upstream.
- **`aws_ecr_repository.worker`** (ECR): stores the worker's container image. CI builds the image and pushes it here; GPU machines pull it from here.
  - Caveat: old images are never deleted. Each is several GB; clear them out now and then.
  - Caveat: the task always runs the tag `latest`, so a new push changes what the next lease runs.
- **`aws_ecs_cluster.main`** (ECS): the service that starts and stops worker containers. The cluster itself is free and owns no machines.
- **`aws_iam_role.gpu_instance`, its policy attachment, `aws_iam_instance_profile.gpu_instance`**: the identity of the GPU machine itself, with AWS's standard policy that lets a machine join an ECS cluster and pull images.
- **`data "aws_vpc" "default"`, `data "aws_subnets" "default"`**: use the network every AWS account starts with.
  - Caveat: this fails if the default VPC was deleted, and uses every subnet in it. The machines need a public address to reach Hugging Face and AWS, because there is no NAT gateway (which would cost money all month).
- **`aws_security_group.worker`**: the machine's firewall. Outbound is open, inbound is closed entirely.
- **`aws_launch_template.gpu`**: the recipe for a GPU machine.
  - `image_id`: AWS's ready-made system image with GPU drivers and the ECS agent, looked up fresh at each launch.
  - `user_data`: two lines that tell the agent which cluster to join and to expose the GPU.
  - `block_device_mappings`: a 250 GB encrypted disk for the image and the model files.
  - `metadata_options`: stops the worker container from reading the machine's own credentials.
  - Caveat: the model is downloaded again on every new machine, which adds minutes to the first experiment. Loading time is not billed to the user.
- **`aws_autoscaling_group.gpu`**: a group of 0 to 2 such machines. It starts at zero, so there is no GPU cost when nobody is working. `protect_from_scale_in` and the `AmazonECSManaged` tag hand control of the group to ECS. `ignore_changes` stops Terraform from fighting ECS over how many machines are running.
- **`aws_ecs_capacity_provider.gpu`**: the link that makes "a task is waiting" start a machine and "no task is running" stop it. This is what turns the first experiment into a running GPU.
  - Caveat: an empty machine is removed after about 15 minutes, not at once. You pay AWS for that tail; the user does not.
  - Caveat: starting from zero takes several minutes: machine boot, image pull, model download.
- **`aws_ecs_cluster_capacity_providers.main`**: attaches the capacity provider to the cluster.
- **`local.ecs_tasks_assume`, `aws_iam_role.worker_execution`, its policy attachment**: the role ECS uses to pull the image and write logs.
- **`aws_iam_role.worker_task`, `aws_iam_role_policy.worker_task`**: what the worker code itself may do: the one table, the one bucket, the one secret, and publishing one metric.
- **`aws_cloudwatch_log_group.worker`**: where the worker's output goes, kept for 30 days.
- **`aws_ecs_task_definition.worker`**: how to run the container: the image, one GPU, 8 GB of memory reserved, two minutes to shut down cleanly, and the names of the table, bucket and secret.
- **`aws_cloudwatch_metric_alarm.lease_age`** (CloudWatch): goes red when any lease has run for more than four hours, the sign of a worker that failed to shut itself down.
  - Caveat: it notifies nobody. It only changes colour in the console. To get an email, create an SNS topic and add `alarm_actions = [<topic arn>]`.

### `web.tf`: the web site

- **`aws_amplify_app.web`, `aws_amplify_branch.main`** (Amplify): hosting for the static pages in `web/`, with HTTPS and a CDN and no server to run. It is not connected to GitHub; CI uploads a zip.
  - Caveat: the address is an `amplifyapp.com` one. A custom domain is not set up.

### `github.tf`: deploying from GitHub

- **`aws_iam_openid_connect_provider.github`**: tells AWS to trust sign-ins from GitHub Actions, so no AWS keys are stored in GitHub.
  - Caveat: an account can have only one of these. If yours already has it, the apply fails; run `terraform import aws_iam_openid_connect_provider.github <its arn>` first.
- **`aws_iam_role.deploy`**: the role the deploy workflow takes on. Only workflows running on the `main` branch of the configured repository can assume it.
- **`aws_iam_role_policy_attachment.deploy`**: gives that role `AdministratorAccess`.
  - Caveat: this is the largest trade made for simplicity. Anyone who can push to `main` can do anything in the AWS account. Protect `main` (required reviews, no direct pushes), or use an AWS account that holds nothing but this project. The earlier version had a 180-line policy limited to this project's resources; it is in the git history if you want it back.

### `outputs.tf`: values other tools read

The deploy workflow reads `api_url`, `region`, `user_pool_client_id` and `cognito_endpoint` to write `web/config.js`, `ecr_repository_url` to push the image, and `amplify_app_id` and `amplify_branch` to upload the site. You read `deploy_role_arn`, `secret_id` and `web_url`.

## What was removed to get here

| Removed | Effect |
|---|---|
| 22 of 25 variables | Their values are now fixed in the code; change the code to change them |
| The scoped deploy policy | Replaced by `AdministratorAccess` (see above) |
| S3 public-access block, encryption, ownership and lifecycle resources | AWS defaults for new buckets already block public access and encrypt; unfinished uploads are no longer cleaned up |
| DynamoDB point-in-time recovery | No backups |
| Lambda and API Gateway log groups, API access logs | Lambda logs are kept for ever; no API access logs |
| ECR scan-on-push and lifecycle rule | Images are not scanned and pile up |
| Switch for the token check at API Gateway | It is always on |
| Custom VPC and subnet inputs | Always the default VPC |
| Alarm notification input | The alarm notifies nobody |
| Emulator endpoint settings | This Terraform can no longer be pointed at the local emulator; local testing uses `scripts/bootstrap_emulator.py`, which builds the same pieces without Terraform |
| Option to reuse an existing GitHub OIDC provider | Import it by hand if the account has one |

## What you supply

In AWS:

1. An account, and quota for one worker machine: 64 vCPUs of "Running On-Demand Standard instances" on CPU, or the G or P quota for your type on GPU.
2. A state bucket, created once:

   ```sh
   aws s3api create-bucket --bucket <state-bucket> --region us-east-1
   aws s3api put-bucket-versioning --bucket <state-bucket> --versioning-configuration Status=Enabled
   ```

3. After the first apply, the real values in the secret:

   ```sh
   aws secretsmanager put-secret-value --secret-id omp-dev/app --secret-string \
     '{"stripe_secret_key":"sk_...","stripe_webhook_secret":"whsec_...","hf_token":"hf_..."}'
   ```

   The Hugging Face token must have access to both model repositories in `docs/contracts.md`.

In Stripe: a webhook endpoint at `<api_url>stripe/webhook` with the events `checkout.session.completed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`. Its signing secret is `stripe_webhook_secret`. Turn on the Billing Portal, with cancelling and card changes allowed.

In GitHub, these repository variables (no secrets are needed):

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | Terraform output `deploy_role_arn` |
| `AWS_REGION` | Same as `aws_region` |
| `TF_STATE_BUCKET` | The state bucket |

## How to deploy

The first apply runs on your machine with administrator credentials, because the deploy role does not exist yet:

```sh
scripts/build_lambda.sh
cd infra/env/dev
terraform init \
  -backend-config="bucket=<state-bucket>" \
  -backend-config="key=omp/dev/terraform.tfstate" \
  -backend-config="region=us-east-1"
terraform apply
terraform output deploy_role_arn
```

Then set the GitHub variables and push to `main`. The workflow runs the tests, builds `build/api.zip`, applies Terraform, builds and pushes the worker image, writes `web/config.js` from the outputs and uploads `web/` to Amplify. The site is at the `web_url` output.

## Pricing and margin

A worker second costs the user 2 credits on CPU and 3 credits on GPU. The rates are in `api/omp_api/leases.py` (`RATES`) and the packs and the plan in `api/omp_api/stripe.py`. Settings shows users the price of an hour on each device.

| | CPU (`m7i.16xlarge`) | GPU (`p5.4xlarge`) |
|---|---|---|
| AWS price per hour, on demand, us-east-1, with the disk | about $3.25 | about $6.91 |
| Cost per billed hour, allowing 40% for time AWS bills and the user is not (boot, model load, the 15 minute tail) | about $4.55 | about $9.67 |
| Credits per hour | 7,200 | 10,800 |
| Cheapest way to buy (the small pack, $420.69 for 3,600) | $841.38 | $1,262.07 |
| Dearest way to buy (the plan, $67,420.69 a month for 18,000) | $26,968.28 | $40,452.41 |

The prices are a joke for the course demo, so every option sells far above cost. The packs are $420.69, $4,206.90 and $42,069.00.

- Caveat: the AWS prices come from third-party price lists, not from an AWS bill. Check them for your region.
- Caveat: the 40% allowance is an assumption. Short sessions cost more than that: a ten minute session still pays for boot, load and the tail. The 600 free sign-up credits are a pure cost.
- Caveat: `p5.4xlarge` is the cheapest AWS machine found with one GPU large enough. If you use another, redo the sum and change `RATES`.

## What it costs when idle

Close to nothing: DynamoDB, Lambda, API Gateway, Cognito and Amplify bill per use; S3 and ECR bill for stored bytes; the secret is about $0.40 a month. The worker machines are the cost, and only while a lease is running plus the roughly 15 minute tail.
