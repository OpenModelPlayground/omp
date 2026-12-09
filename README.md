# omp
The Open Model Editor

### Team Name
- Team 2

### Group Members
- Matthew Davis (mjd237@pitt.edu)
- Rafayel Amirkhanyan (rafayel.amirkhanyan@pitt.edu)
- Daniel Soleymani (das551@pitt.edu)

### Repository URL
[https://github.com/OpenModelPlayground/omp](https://github.com/OpenModelPlayground/omp)

---

### Architecture Diagram
![OMPArchitectureDiagram](./assets/omp_architecture_diagram.png)

### Component Descriptions

| Component | AWS service | What it does |
|---|---|---|
| Web site | Amplify | Static pages in `web/`: sign-in, dashboard, settings, and the project page with its IDE and Trial modes |
| Accounts | Cognito | Sign-up, sign-in and password reset by email |
| API | API Gateway and Lambda | One function in `api/` behind an HTTP API: projects, edits, probes, benchmarks, jobs, leases, credits, API keys, MCP, served models and the Stripe webhook |
| Data | DynamoDB | One table for accounts, projects, jobs, leases, credits and keys |
| Files | S3 | Probe directions and exported models |
| Secrets | Secrets Manager | Stripe keys and the Hugging Face token |
| Worker | ECS on EC2, image in ECR | The process in `worker/` that loads the model and runs jobs with the engine in `engine/`. CPU machine by default, GPU by a Terraform switch |
| Alarm | CloudWatch | Goes red when a lease has run for more than four hours |
| Deploy | GitHub Actions with OIDC, Terraform | Tests every push; a push to `main` applies `infra/env/dev`, pushes the worker image and uploads the site |

More detail: [docs/plan.md](docs/plan.md) (what a person can do), [docs/contracts.md](docs/contracts.md) (data shapes and routes), [infra/README.md](infra/README.md) (every Terraform block, pricing and what to set up).

### Requests Flow

1. The browser loads the pages from Amplify and signs in with Cognito, which returns a token.
2. Every API call carries the token to API Gateway, which checks it and passes the call to the Lambda. The Lambda checks it again and reads or writes DynamoDB and S3.
3. The first experiment in a session creates a lease. The Lambda asks ECS to start a worker; ECS starts a machine if none is running.
4. The worker loads the model, marks the lease ready, and from then on bills the user's credits every 15 seconds.
5. Each experiment (probe, benchmark, chat, tune, export) is a job the Lambda writes to DynamoDB. The worker picks it up within 300 ms, runs it, and writes progress and the result back. The browser polls the job until it is done.
6. The worker shuts itself down when it has been idle for the user's timeout, when credits run out, or when the user disconnects. ECS then removes the machine.
7. Credits are bought through Stripe Checkout; Stripe calls the webhook route, which adds the credits.
8. External agents use the same operations through `POST /mcp` with an API key, and exported models are called through `POST /serve/...` with an API key.

### Running it locally

```sh
uv venv .venv
uv pip install --index-url https://download.pytorch.org/whl/cpu "torch>=2.15"
uv pip install -r pyproject.toml --extra engine --extra worker --extra dev
.venv/bin/python scripts/dev.py --worker fake
```

It needs the AWS Emulator installed (the steps are in `.github/workflows/ci.yml`). The last command starts the emulator, the API, the pages on `http://127.0.0.1:8000` and a stand-in worker. `--worker real` runs the real worker on a tiny test model. `scripts/test_all.sh` runs every test suite.
