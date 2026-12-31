# ADR-0002: Container-first development environment

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

Developers need the same toolchain and native dependencies regardless of their
host machine, while each developer needs an isolated runtime so two working
copies or worktrees never fight over processes, ports, or container names. The
database is MongoDB Atlas — a shared source of truth in the cloud — so data
sharing is a deliberate choice rather than something Docker should solve with a
local database volume. A prior setup installed and ran everything on the host,
which left Node versions, `node_modules` (including native `bcrypt`), and
environment setup to drift between machines.

## Decision

Development is **container-first**:

- The Docker image is the authoritative toolchain. Dependencies are installed
  in the image from the root lockfile (`npm ci`); the repository root is
  bind-mounted for hot reload, and host `node_modules` is never mounted into
  the container. The host is for editing source only.
- Every command — dev servers, tests, lint, typecheck, seed and script runs —
  runs inside the container. Host runtime commands are not a supported path;
  the host Node version from `.nvmrc` / `engines.node` exists only for editors.
- One development image serves `backend`, `frontend`, tests and CI. Services
  differ only by the command compose gives them. The Node base image is pinned
  (explicit minor version or digest) so the shared environment cannot drift
  silently.
- Editors use a `devcontainer.json` so the TypeScript server and linters resolve
  the container's `node_modules`. If an editor runs on the host instead, it must
  use the `.nvmrc` Node version and must not run project commands.
- Each developer (and each clone or worktree) gets an isolated runtime: its own
  compose project name and env-overridable ports (defaults `4000` backend,
  `5173` frontend), published to `127.0.0.1` only.
- Atlas remains the single dev database; there is no database container and no
  data volume. Shared-database guardrails:
  - automated tests never touch the shared Atlas database — backend tests use
    `mongodb-memory-server`, and any future integration test must use a
    throwaway database name dropped after the run;
  - seed and backfill scripts must be idempotent and re-runnable;
  - schema/backfill scripts are forward-only and coordinated before running
    against shared data; destructive resets are explicit, never casual;
  - a snapshot/restore path is documented so shared data can be recovered.
  - If shared mutable data becomes a real source of conflict, the escape hatch
    is a per-developer database name on the same Atlas cluster cloned from a
    snapshot — not a local Docker data volume.
- CI runs the same image and the same commands as development, so tests and
  builds cannot pass in a different environment than developers use.

Linux userland parity is the goal, not host identity: containers share the host
kernel, so filesystem permissions, bind-mount performance, file watching and
native architecture (`arm64` vs `amd64`) still depend on the host. Native
modules are compiled for the container's Linux userland and host CPU
architecture; strict byte-identical images across architectures require an
explicit target platform. On Linux hosts, containers must not leave root-owned
files in the bind mount (run with matching UID/GID where needed).

## Consequences

**Positive**

- One image defines the environment for every developer, worktree and CI run.
- Native dependencies and filesystem case-sensitivity match Linux everywhere,
  including macOS and Windows hosts.
- Each developer's runtime is isolated; shared Atlas data stays visible to
  everyone.
- Host edits hot-reload in the containers, keeping the fast feedback loop.

**Negative / costs**

- Dependency changes require an image rebuild and container/volume recreation;
  this must be documented and habitual.
- The shared Atlas database remains shared mutable state; the guardrails above
  are process rules, not technical enforcement.
- CPU architecture differences mean locally built native modules are not
  byte-identical across Apple Silicon and `amd64` machines.
- Docker tooling overhead (image builds, bind-mount permissions, file watching)
  compared with a plain host setup.

## Alternatives considered

- **Build and run on the host.** Rejected: reproduces on one machine only and
  lets Node, native modules and OS behaviour drift.
- **Local MongoDB container with a data volume.** Rejected: a volume lives on
  one host and cannot carry data between machines, creating a divergent second
  database instead of the shared source of truth.
- **Bind-mount host `node_modules` into the container.** Rejected: host
  platform-specific modules (notably `bcrypt`) break inside Linux containers.
- **One image per workspace.** Rejected: extra images drift; a single image
  with different commands keeps backend, frontend, tests and CI identical.
- **Keep host and container as two equally supported workflows.** Rejected:
  two paths drift; container-first is the supported path.
