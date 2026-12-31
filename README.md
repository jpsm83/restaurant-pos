# Restaurant POS

POS and management system monorepo: a Fastify/Mongoose backend API, a React/Vite
single-page frontend, and shared TypeScript contracts.

```
backend/    Fastify + Mongoose API
frontend/   React 19 + Vite SPA
packages/   shared enums, interfaces and zod schemas (restaurant-pos-packages)
docs/       product docs, ADRs, conventions, operations
```

## Getting started

Development is container-first: the Docker image owns the toolchain and
dependencies, and every project command runs inside the container. Do not run
`npm install`, tests or dev servers on the host.

1. Install Docker with Compose v2.
2. Copy the environment template and fill in values: `cp .env.example .env`.
3. Start the stack:

   ```sh
   docker compose up --build
   ```

   Frontend: `http://localhost:5173` — Backend: `http://localhost:4000`

Run commands in the container:

```sh
docker compose exec backend npm run test
docker compose exec backend npm run typecheck
docker compose exec frontend npm run lint
```

After dependency or Dockerfile changes, refresh the container dependencies:

```sh
docker compose down -v
docker compose up --build
```

The database is MongoDB Atlas and is shared by all developers; there is no
database container. Automated tests use an in-memory MongoDB and never touch
Atlas. See [`docs/operations/environments.md`](docs/operations/environments.md)
for guardrails and the full runbook.

## Branches and delivery

- `main` — integration branch; PRs run CI only, nothing deploys from it.
- `production` — protected release branch, advanced only by merging `main`;
  merging triggers checks, builds SHA-tagged production images, and deploys to
  the simulated production environment (`https://app.restaurant-pos.local`)
  through a local pull-based deploy agent.

See ADR-0021 and ADR-0022 for the pipeline and production topology.

## Documentation

- Development environment standard: [`docs/adr/0002-container-first-development-environment.md`](docs/adr/0002-container-first-development-environment.md)
- Branch model and CI/CD: [`docs/adr/0021-branch-model-and-cicd-pipeline.md`](docs/adr/0021-branch-model-and-cicd-pipeline.md)
- Production topology and simulated production: [`docs/adr/0022-production-topology-and-simulated-production.md`](docs/adr/0022-production-topology-and-simulated-production.md)
- Environments and delivery runbook: [`docs/operations/environments.md`](docs/operations/environments.md)
- Coding standards: [`docs/coding-standards.md`](docs/coding-standards.md)
- Project and product overview: [`docs/product/overview.md`](docs/product/overview.md)
- Domain vocabulary: [`GLOSSARY.md`](GLOSSARY.md)
- Backend workspace: [`backend/README.md`](backend/README.md)
- Frontend workspace: [`frontend/README.md`](frontend/README.md)
