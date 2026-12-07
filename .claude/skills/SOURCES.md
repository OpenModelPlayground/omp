# Vendored agent skills: sources

Vendored on 2026-12-07. Each directory below is a copy of upstream files at the commit listed.
No file content was modified. Licence files were copied from the upstream skill folder, or from
the upstream repository root where the skill folder has none (noted per entry).

Skill content is third-party text. Project rules in CLAUDE.md take precedence over anything a
skill says.

| Directory | Upstream repository | Upstream path | Commit | Commit date | Licence |
|---|---|---|---|---|---|
| `rust-skills/` | https://github.com/leonardomso/rust-skills | `SKILL.md`, `rules/`, `references/`, `LICENSE` (repository root) | `0e94a9e517cb2539bfd30694f5d785f610c27374` | 2026-11-26 | MIT (Copyright (c) 2025 Leonardo Maldonado) |
| `terraform-style-guide/` | https://github.com/hashicorp/agent-skills | `plugins/terraform/skills/terraform-style-guide/` | `5e30fa5c867ba6777c37e4206babfd08049c396f` | 2026-11-03 | MPL-2.0 |
| `api-gateway/` | https://github.com/awslabs/agent-plugins | `plugins/aws-serverless/skills/api-gateway/` | `2c504df556df2a32a940dc3db7fa4e45e1630660` | 2026-12-07 | Apache-2.0 |
| `frontend-design/` | https://github.com/anthropics/skills | `skills/frontend-design/` | `c82f95bc9d46711013adb11f692bcd915f559ce0` | 2026-12-04 | Apache-2.0 |
| `frontend-design-deslop/` | https://github.com/samber/cc-skills | `skills/frontend-design-deslop/` | `e5d716ee487337a59875121469094e8fa0e84fbe` | 2026-12-01 | MIT (Copyright (c) 2026 Samuel Berthe) |

## Notes per skill

### rust-skills

- 268 rule files in 26 categories, plus `references/pragmatic-rust-guidelines.md`.
- Not copied: the upstream `checks/` directory (a development tool that compiles the rule
  examples; its README says it is not part of the published skill), `README.md`, `CHANGELOG.md`,
  `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`, `.github/`.
- `SKILL.md` says to fetch a rule from raw.githubusercontent.com if `rules/` is missing. `rules/`
  is vendored here, so that fallback does not apply.

### terraform-style-guide

- Files: `SKILL.md`, `SECURITY.md`.
- `LICENSE` was copied from the upstream repository root (the skill folder has no licence file).
- MPL-2.0 is a file-level copyleft licence: changes to these files must stay under MPL-2.0.

### api-gateway

- Files: `SKILL.md` and `references/` (18 files).
- `LICENSE` and `NOTICE` were copied from the upstream repository root.
- The skill's infrastructure examples use SAM and CloudFormation, not Terraform. Use it for
  API Gateway behaviour, limits, authorizers and pitfalls; write the infrastructure in Terraform.
- The rest of the upstream `aws-serverless` plugin (MCP server configuration, hooks, the
  `aws-lambda` skill) was not copied.

### frontend-design

- Files: `SKILL.md`, `LICENSE.txt` (both from the upstream skill folder).

### frontend-design-deslop

- Files: `SKILL.md`, `references/` (20 files), `evals/evals.json`.
- `LICENSE` was copied from the upstream repository root.
- The skill's front matter allows WebSearch and WebFetch, which it uses to look up design
  references.

## Review

Each vendored skill was read and searched for instructions to send data elsewhere, download or
run remote code, or act outside its stated purpose. None was found in the files listed above.

Candidates reviewed and not vendored:

- `pbakaus/impeccable` (Apache-2.0): its `SKILL.md` setup step runs a launcher script that
  downloads and executes a native engine binary (checksum-pinned), and it offers a detector hook that runs after UI edits.
- `Leonxlnx/taste-skill` (MIT): about 40 MB of assets, registers a Stop hook that runs Node
  scripts, and targets marketing sites.
- `actionbook/rust-skills`: no licence file in the repository (MIT is stated only in the README
  and plugin manifest), ships a prompt-submit hook and browser-automation support skills.
- `awslabs/agent-plugins` `aws-lambda` skill (Apache-2.0): defaults to TypeScript and CDK, depends
  on an MCP server configured with write access, and tells the agent to run
  `aws sts get-caller-identity` against real AWS.
- `lennney/anti-ai-slop`: repository not reachable at that path (clone asked for credentials).
