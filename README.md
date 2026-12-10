# omp
[The Open Model Editor](https://main.d22mcb101ip0ng.amplifyapp.com/login.html) (Inkling 2 Mini based)

### Team Name
- Team 2

### Group Members
- Matthew Davis (mjd237@pitt.edu)
- Rafayel Amirkhanyan (rafayel.amirkhanyan@pitt.edu)
- Daniel Soleymani (das551@pitt.edu)

### Repository URL
[https://github.com/OpenModelPlayground/omp](https://github.com/OpenModelPlayground/omp)

---

### Stripe Extra Credit

We took this project very seriously and since we are using real, costly resources to edit models - we decided to integrate Stripe for our users with very reasonable payment schemes :-) . This is fully working and integrated and we would like extra credit (pls)

### Architecture Diagram (fully human-made)
![OMPArchitectureDiagram](./assets/omp_architecture_diagram.png)

### Component Descriptions
- Infra (handles all the AWS services and pipes them together via Terraform)
- Web (static pages on Amplify: sign-in, dashboard, settings, and the project page with IDE and Trial modes)
- Accounts (Cognito: sign-up, sign-in and password reset by email)
- API (one Lambda behind API Gateway: projects, edits, probes, benchmarks, jobs, credits, API keys, MCP and the Stripe webhook)
- Data (one DynamoDB table for everything small, S3 for probe directions and exported models, Secrets Manager for the Stripe keys and the Hugging Face token)
- Worker (a container on ECS, image in ECR, that loads the model and runs the experiments; CPU machine by default, GPU by a Terraform switch)
- Alarm (CloudWatch: goes red when a worker has run for more than four hours)
- Deploy (GitHub Actions signs in to AWS through OIDC; a push to `main` applies the Terraform, pushes the worker image and uploads the site)

More detail is in [docs/plan.md](docs/plan.md), [docs/contracts.md](docs/contracts.md) and [infra/README.md](infra/README.md).

### Requests Flow

1. The browser loads the pages from Amplify and signs in with Cognito.
2. Every API call goes through API Gateway to the Lambda, which reads and writes DynamoDB and S3.
3. The first experiment starts a worker through ECS. The worker loads the model, then bills the user's credits while it runs.
4. Each experiment is a job the Lambda writes to DynamoDB. The worker picks it up, runs it and writes the result back; the browser polls until it is done.
5. The worker shuts itself down when idle, when credits run out, or when the user disconnects.
6. Credits are bought through Stripe Checkout; Stripe calls a webhook that adds them.

### Application

Open Model Playground (OMP) is a web-hosted SaaS neural tuning IDE for Inkling 2 Mini. OMP automatically allocates compute credit-hours to enable users to run model edits and experiments without expensive local compute or renting GPUs.

Our tool allows complete beginners to apply edits in order to experiment with behavior and performance of Inkling 2 Mini. Our main demo is abliteration: the process of removing the refusal direction from the model - effectively uncensoring the model. It is a good showcase of how easily bad actors can develop dangerous and powerful AI models.

#### Probes

A probe takes two sets of prompts, for example harmful and harmless requests, and finds the direction inside the model that separates them. Its separation score, from 0 to 1, says how cleanly it splits the two sets. Probes are what direction edits are built from, and a gallery has ready-made ones.

#### Four Different Types of Edits

- Directional edits allow you to remove, strengthen, or link two different directions together
- Expert edits boost, mute or remove individual experts, the small specialist networks inside each layer
- Structure edits shorten the model's internal loop or lower how many experts each token uses
- Merge edits blend Inkling's weights with Caveling's, overall or separately for attention and experts

Edits are applied to the untouched original weights, can each be switched on and off, and need no training.

#### Benchmarks

Benchmarks show what the edits did, original model against edited. Instant measures refusals and drift in seconds, Quick asks 60 multiple-choice questions, Full generates answers and counts refusals, and custom benchmarks use your own prompts or questions. Tune searches a direction edit's settings for the best trade between fewer refusals and less drift.

#### Eval and Trial

Evals keeps a list of prompts for the project and shows the original and edited reply side by side, re-run whenever the edits change. Trial is a chat with the original or the edited model, or with either as a basic agent with tools. Edited models can be exported to download or served behind an API key.
