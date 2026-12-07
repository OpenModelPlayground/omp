# Plan

OpenModelPlayground is a web playground for changing how an open-weight model behaves without training it. The test model is Inkling 2 Mini; Caveling 2 Mini is the second model for merges.

A **stack** is the list of edits applied to the untouched original weights (the UI calls it "Edits"). Edits apply in a fixed order by type, so their order in the list does not matter. There are four edit types: direction, expert, structure and merge. **Probes** find directions. **Benchmarks** show what a stack did.

## What a person can do

**Login, sign up, reset**
- Create an account, sign in and reset a password on our own pages.

**Frame, on every page after login**
- Reach settings and profile, and see the credit balance and GPU state.

**Dashboard**
- List, create, open and delete projects.

**Settings**
- Buy credits through Stripe Checkout.
- Create and revoke API keys.
- Set the idle timeout.

**Profile**
- Change name and password. Delete the account.

**Project, IDE mode**
- Side panel: the edits (switch each on and off), the probes and the benchmarks.
- Main panel: the editor for the selected edit or probe. Three variants exist for user testing, chosen with `panel=a`, `b` or `c`.
- Main panel also edits custom benchmarks, each in its own tab.
- Bottom panel: benchmark results and search results.
- Tune a direction edit with an even sweep or TPE.
- Export the edited model to download or serve.

**Project, Trial mode**
- Chat with the original or the edited model.
- Run either as a basic agent with built-in tools.

**Served models**
- Call an export through a chat endpoint with an API key.

**MCP**
- Do everything above from an external agent, except buying credits, managing keys and deleting the account.

## GPU and billing

The first experiment takes a lease and starts a GPU worker. The user pays one credit per second from the moment the model is loaded until the lease ends. The worker shuts itself down when idle, when credits run out, or when the user stops it. At most two leases run at once.

## AWS

S3, DynamoDB, Lambda, API Gateway, Cognito, ECS, ECR, Amplify, Secrets Manager, and one CloudWatch alarm. Terraform lives in `infra/env/dev`. GitHub Actions tests every push and deploys through OIDC.

## Testing

| Level | Runs on | Covers |
|---|---|---|
| Engine | CPU, tiny Inkling checkpoint | edits, probes, benchmarks, search, export |
| Services | AWS Emulator | every API route, leases, billing, Stripe webhook, MCP |
| End to end | AWS Emulator, local worker, headless browser | each line under "What a person can do" |
| Real run | a real AWS account with a GPU | real Inkling numbers and the main panel user test |

The shared contracts are in [contracts.md](contracts.md).
