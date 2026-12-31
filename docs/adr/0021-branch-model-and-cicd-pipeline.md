# ADR-0021: Branch model and CI/CD pipeline

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

The repository has a single `main` branch and no CI pipeline. We want automated
verification on `main` and automated deployment to production whenever the
project is released, initially against a simulated production environment
(see ADR-0022). The repository is public, so running a self-hosted GitHub
Actions runner on a developer machine would expose that machine to untrusted
workflows. The pipeline must also avoid depending on the real production host
that does not exist yet.

## Decision

### Branches

- **`main`** is the integration branch: protected, changes land through pull
  requests, and CI runs on every pull request and push but never deploys.
- **`production`** is the release branch: protected, source only (no build
  artifacts, tags or version bumps committed by CI), and advanced **only** by
  merging `main` into it. Direct pushes and direct hotfix commits are not
  allowed. Merging into `production` triggers the full pipeline and deploys
  automatically — there is no extra manual approval gate; the protected merge
  is the approval.
- Stale branches not part of this model are removed as discovered.

### CI on `main`

CI runs on GitHub-hosted Actions runners in the same development image
(ADR-0002) and runs, for every workspace:

- `npm ci` from the root lockfile;
- typecheck, lint and tests;
- the frontend production build as a smoke check;
- a production image build to catch build breakage early.

These checks are required status checks on `main` pull requests. Nothing is
published from `main`.

### Release pipeline on `production`

Pushing the merge to `production` runs the same checks again, then:

1. builds the multi-stage production images (ADR-0022) for that commit;
2. tags them with the git SHA (never `latest`, so every deploy is pinned to an
   immutable artifact) and pushes them to GitHub Container Registry (GHCR);
3. records the successful build for that SHA.

Checks are repeated on `production` rather than trusting a prior run on `main`.

### Deployment without a self-hosted runner

Because the repository is public, no GitHub Actions job executes on the
development/production-simulation machine. Instead, a **local pull-based
deploy agent** runs on the designated host with a read-only token for GHCR and
the GitHub API:

- it watches for the newest successful build of the protected `production`
  branch;
- it pulls the SHA-tagged images and runs the production compose stack
  (`docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`) in its own compose project and reserved ports;
- it records the newly deployed SHA and the previously deployed SHA;
- it runs the post-deploy smoke check — backend health endpoint and frontend
  entry through the reverse proxy;
- if the smoke check fails, it automatically redeploys the previous SHA-tagged
  images, marks the deploy failed, and leaves the prior version serving.

No runner registration or Actions credentials live on the machine.

### Secrets

- GitHub `production` Environment is the source of truth for production secrets.
- Images never contain secrets; no `.env` is baked into any layer.
- Because no CI job executes on the host, the host's production environment
  file is provisioned and rotated out-of-band by the designated operator
  following the documented runbook. Changing a secret is an explicit operator
  action, not part of the image build.
- Development `.env` stays local and untracked; `.env.example` in the
  repository documents every variable.

### Database release steps

The repo has no migration framework. The pipeline defines an optional release
hook (for backend scripts, exposed as a workspace script in the implementation
ticket) run against the production stack before traffic is switched:

- release scripts must be idempotent, forward-only and logged;
- a failed release step blocks the deploy;
- destructive or ad-hoc data operations are never automatic pipeline steps —
  they are explicit, reviewed tickets and operator actions.

### Rollback

- Primary: revert the offending change on `main`, merge to `production`, and
  let the pipeline redeploy.
- Emergency: the deploy agent redeploys a previously recorded SHA-tagged image.
  Both paths are documented in the operations runbook.

### Documentation

Architecture decision records are living documents: a changed decision edits
the record in place (or replaces it) rather than leaving superseded or
historical stubs. Decisions here and in ADR-0002 and ADR-0022 are the current
truth.

## Consequences

**Positive**

- Every merge to `production` is built once, verified and deployed
  automatically as an immutable SHA-tagged artifact.
- No Actions job ever runs on a developer machine and no self-hosted runner
  credentials exist, which closes the public-repository runner risk.
- Rollback is deterministic because every deploy pins an image SHA.
- Release checks and secret handling are explicit.

**Negative / costs**

- Host env changes are a documented operator runbook rather than CI-managed.
- A local pull-based deploy agent is a small piece of custom infrastructure to
  write and maintain (implementation ticket).
- A designated machine must be running the agent for deployments to land.
- CI repeats checks on `production` after they passed on `main` (cost of not
  trusting cached runs across branches).

## Alternatives considered

- **Self-hosted GitHub Actions runner on a developer machine.** Rejected: the
  repository is public and a runner is effectively shell (plus the Docker
  socket) on that machine for any workflow scheduled to it.
- **GitHub-hosted runner deploying directly.** Rejected for the simulation: a
  GitHub-hosted runner is ephemeral and cannot reach the local production
  stack without exposing it.
- **Deploy automatically on `main`.** Rejected: `main` is integration; release
  must be an explicit branch merge.
- **Manual deployment only.** Rejected: contradicts the requirement that
  updating `production` deploys automatically.
- **Store build artifacts or version bumps on `production`.** Rejected:
  artifacts belong in GHCR keyed by SHA; the branch stays source-only.
