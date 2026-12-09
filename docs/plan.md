# Plan

OpenModelPlayground is a web playground for changing how an open-weight model behaves without training it. The test model is Inkling 2 Mini; Caveling 2 Mini is the second model for merges.

A project holds a list of **edits** applied to the untouched original weights. Edits apply in a fixed order by type, so their order in the list does not matter. There are four edit types: direction, expert, structure and merge. **Probes** find directions. **Benchmarks** show what the edits did.

## What a person can do

**Login, sign up, reset**
- Create an account, sign in and reset a password on our own pages.

**Frame, on every page after login**
- Reach settings and see whether a worker is connected.

**Dashboard**
- List, create, open and delete projects.

**Settings**
- Buy credits or subscribe through Stripe Checkout.
- Create and revoke API keys.
- Set the idle timeout.
- Change name and password. Delete the account.

**Project, IDE mode**
- Side panel: the edits (switch each on and off), the probes and the benchmarks.
- Main panel: the editor for the selected edit or probe.
- Main panel also edits custom benchmarks, each in its own tab.
- Bottom panel: benchmark results, evals (kept prompts with the original and edited reply side by side) and search results.
- Tune a direction edit with an even sweep or TPE.
- Export the edited model to download or serve.

**Project, Trial mode**
- Chat with the original or the edited model.
- Run either as a basic agent with built-in tools.

**Served models**
- Call an export through a chat endpoint with an API key.

**MCP**
- Do everything above from an external agent, except buying credits, managing keys and deleting the account.

## Compute and billing

The first experiment takes a lease and starts a worker that holds the model. Workers run on a CPU machine by default; a GPU machine is one Terraform switch away. The user pays two credits per second on CPU and three on GPU, from the moment the model is loaded until the lease ends. Settings shows what an hour costs on each. The worker shuts itself down when idle, when credits run out, or when the user stops it. At most one lease runs at once on the default setup.

## AWS

S3, DynamoDB, Lambda, API Gateway, Cognito, ECS, ECR, Amplify, Secrets Manager, and one CloudWatch alarm. Terraform lives in `infra/env/dev`. GitHub Actions tests every push and deploys through OIDC.

## Testing

| Level | Runs on | Covers |
|---|---|---|
| Engine | CPU, tiny Inkling checkpoint | edits, probes, benchmarks, search, export |
| Services | AWS Emulator | every API route, leases, billing, Stripe webhook, MCP |
| End to end | AWS Emulator, local worker, headless browser | each line under "What a person can do" |
| Real run | a real AWS account | real Inkling numbers |

The shared contracts are in [contracts.md](contracts.md).
