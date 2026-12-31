# Environments and delivery runbook

Practical commands for development, CI/CD and the simulated production
environment. The decisions and rationale live in ADR-0002 (development
environment), ADR-0021 (branch model and CI/CD) and ADR-0022 (production
topology and simulated production).

Some items below are the agreed target and are still being implemented; the
[Implementation status](#implementation-status) section lists the pending
tickets. Commands marked **(pending)** work only after the corresponding ticket
lands.

## Environments

| Environment | Runtime | URL | Database |
|---|---|---|---|
| Development | Each developer's own Docker Compose stack | `http://localhost:5173` (frontend), `http://localhost:4000` (backend) | Shared Atlas dev database |
| Simulated production | Production compose stack on one designated machine | `https://app.restaurant-pos.local` | Same existing Atlas database until a dedicated production database is created |
| Future production | Single-host container deployment using the same images | Real domain | Dedicated production database |

## Development (container-first)

Every project command runs inside the container. Do not run `npm install`,
tests, lint, typecheck or dev servers on the host; the host is for editing
source only (use a devcontainer so the editor's TypeScript server resolves the
container's `node_modules`).

### First run

1. Install Docker with Compose v2.
2. Copy the environment template and fill in values:

   ```sh
   cp .env.example .env
   ```

3. Start the stack:

   ```sh
   docker compose up --build
   ```

   Frontend: `http://localhost:5173`, backend: `http://localhost:4000`.
   The root `.env` is read at runtime through the bind mount; it is never baked
   into the image.

### Running commands

```sh
docker compose exec backend npm run test
docker compose exec backend npm run typecheck
docker compose exec frontend npm run lint
docker compose run --rm backend npm run seed:dummy
```

Backend tests use `mongodb-memory-server` and never touch Atlas.

### Dependency and Dockerfile changes

Dependencies are installed in the image from `package-lock.json`. After
changing dependencies or the Dockerfile, rebuild and recreate the containers so
the container-owned `node_modules` volumes are refreshed:

```sh
docker compose down -v
docker compose up --build
```

### Ports and multiple working copies **(pending)**

Every clone or worktree gets its own compose project name and env-overridable
ports, published to `127.0.0.1` only:

```sh
COMPOSE_PROJECT_NAME=restaurant-pos-feat-x \
BACKEND_PORT=4100 FRONTEND_PORT=5273 \
docker compose up -d
```

Defaults: backend `4000`, frontend `5173`. Until the port-override ticket lands,
compose uses the fixed defaults, so run only one dev stack per machine at a
time.

### Shared Atlas guardrails

The dev database is shared by the whole team. Rules:

- Never run tests against it. Tests must use the in-memory MongoDB or a
  throwaway database name dropped after the run.
- Seed and backfill scripts must be idempotent and safe to re-run.
- Schema/data scripts are forward-only and coordinated before execution;
  destructive resets require explicit agreement.
- Take a snapshot before risky data work:

  ```sh
  mongodump --uri "$MONGODB_URI" --archive=backup-$(date +%Y%m%d-%H%M).archive --gzip
  mongorestore --uri "$MONGODB_URI" --archive=backup-<stamp>.archive --gzip --drop
  ```

If shared data becomes a real source of conflict, a per-developer database name
on the same Atlas cluster cloned from a snapshot is the escape hatch.

## Branches and CI/CD

- **`main`** — integration branch, protected; PRs require the CI checks
  (typecheck, lint, tests, frontend production build, production image build).
  Nothing is deployed from `main`.
- **`production`** — protected release branch, source only; advanced only by
  merging `main`. Merging triggers the full pipeline automatically: repeat
  checks → build multi-stage production images → push SHA-tagged images to GHCR
  → the local deploy agent on the designated machine pulls and deploys them.
- CI runs on GitHub-hosted Actions runners only. Because the repository is
  public, no self-hosted runner runs on a developer machine.
- Images are tagged by git SHA; `latest` is never deployed.

## Simulated production

### Host and access

One designated machine runs `docker-compose.prod.yml` in its own compose
project and reserved ports, separate from dev stacks. The rest of the team
reaches the same URL:

```sh
# Once per developer machine: map the simulated hostname to the designated
# machine's LAN IP.
echo "<DESIGNATED_MACHINE_LAN_IP> app.restaurant-pos.local" | sudo tee -a /etc/hosts
```

Trust the proxy's local CA once per developer machine (Caddy internal CA or
mkcert; exact export/install command is defined by the proxy setup ticket). The
site is then available at `https://app.restaurant-pos.local`.

If LAN access is impractical, the fallback is accessing the same URL locally on
the designated machine.

### Production configuration and secrets

- GitHub `production` Environment is the source of truth for production
  secrets. Images never contain secrets.
- The designated host has its own production env file (outside the repository,
  readable only by the deploy operator). No Actions job runs on the host, so
  this file is provisioned and updated by the designated operator from the
  GitHub environment secrets.
- Rotating a secret: update the GitHub `production` Environment secret, update
  the host production env file, then redeploy/restart the production stack
  through the deploy agent.
- Never commit production values or copy them into an image.

### Deploying

1. Merge the change into `main` through a PR; CI must pass.
2. Merge `main` into `production`; this is the release action.
3. The pipeline re-runs checks, builds and pushes SHA-tagged images to GHCR.
4. The local deploy agent picks up the newest successful `production` build,
   pulls the images, runs `docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`, then runs the smoke check
   (backend health endpoint and frontend entry through the proxy).
5. If the smoke check fails, the agent automatically redeploys the previous
   recorded SHA tag and marks the deploy failed.

Release steps: an optional release hook (`npm run release --workspace backend`
— **(pending)**) runs before traffic is switched. Release scripts must be
idempotent, forward-only and logged; a failure blocks the deploy. Destructive
operations are never automatic pipeline steps.

### Rollback

- **Normal:** revert the offending change on `main`, merge to `production`, let
  the pipeline deploy the revert.
- **Emergency:** use the deploy agent's rollback entry point to redeploy the
  previously recorded SHA-tagged images; the agent records active and prior
  SHAs for exactly this case.

## Production database

Until a dedicated production database exists, the simulated production stack
points at the existing shared Atlas database. Dev and production environment
configurations are already separate (`production` environment values vs local
dev `.env`). Creating the production database later is an environment-value
change only — update the GitHub `production` Environment secret and the host
production env file, then redeploy. No code change is needed.

Because production currently shares dev data: coordinate before running any
data-shaping script, keep scripts idempotent and forward-only, and take a
snapshot first.

## Implementation status

The following are the agreed target and still need tickets/code:

- GitHub Actions workflows on GitHub-hosted runners: `main` checks, `production`
  build + GHCR push.
- Protected-branch rules for `main` and `production`; GitHub `production`
  Environment secrets.
- Multi-stage production Dockerfile, backend `build` script, reverse proxy
  (TLS, proxy headers, required COOP/`_headers` rules), `docker-compose.prod.yml`.
- Local pull-based deploy agent with SHA tracking, smoke check and automatic
  rollback.
- Backend `trustProxy` / `X-Forwarded-*` handling.
- Development-environment refinements: `devcontainer.json`, pinned Node base
  image, one shared image build, loopback-only publishing, overridable ports
  and per-clone compose project names, container-command wrappers if desired.
- Optional backend release-hook workspace script.
