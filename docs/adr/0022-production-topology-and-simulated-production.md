# ADR-0022: Production topology and simulated production

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

There is no production address or infrastructure yet, but the release pipeline
(ADR-0021) must deploy somewhere that genuinely exercises production flows so
that moving to real production later requires only small configuration changes,
not a redesign. All development and the simulated production environment run on
local machines. The existing Atlas database is shared by everyone until a
dedicated production database is created.

## Decision

### Baseline production architecture

The baseline target is a **single-host container deployment** with a reverse
proxy and the two production images. It is portable later to a VPS, a managed
container platform, or an orchestrator without changing the application code —
only the deploy target changes. No cloud- or orchestrator-specific design is in
scope now.

### Production images

- A multi-stage production Dockerfile builds the workspace inside the image,
  compiles the backend to JavaScript (the backend gets a `build` script in the
  implementation ticket), builds the frontend with Vite, and produces a runtime
  image containing production dependencies only — no dev dependencies, no
  `tsx`, no watch mode.
- The production stack runs the immutable SHA-tagged images pulled from GHCR
  (ADR-0021): no source bind mounts, no building on the host, restart policy
  (`unless-stopped`), healthchecks, and logs to stdout.
- Configuration is injected at runtime through environment variables; secrets
  are never baked into layers.

### Single-origin reverse proxy

Production is **one origin** behind a reverse proxy (Caddy or nginx):

- the proxy serves the built frontend static files and proxies `/api` and the
  live WebSocket endpoint to the backend container;
- the proxy honours the committed `frontend/public/_headers` requirements (or
  an equivalent host rule), including `Cross-Origin-Opener-Policy:
  same-origin-allow-popups` on the HTML response, as the frontend README
  requires for Google sign-in;
- only the proxy publishes ports; the backend is internal to the compose
  network;
- TLS terminates at the proxy, so production cookies (`NODE_ENV=production`,
  `secure`) and same-origin requests behave as in the real deployment;
- the backend must honor `X-Forwarded-*` headers (Fastify `trustProxy`) so
  client address, protocol and redirects are correct behind the proxy — a code
  ticket tracked separately.

This is a production architecture, not a simulation shortcut: the frontend
already uses a relative API base URL, so no CORS or cross-origin cookie setup is
needed. Splitting the frontend to a separate origin/CDN later would be a new
decision with its own CORS work.

### Simulated production environment

- The simulated production stack runs on **one designated local machine** using
  `docker-compose.prod.yml`, its own compose project name and reserved ports,
  separate from every developer's dev stack.
- It is reached at `https://app.restaurant-pos.local`. Each developer machine
  maps that hostname to the designated machine's LAN IP via a hosts entry (or
  local DNS) and trusts the proxy's local CA once (Caddy internal CA or
  mkcert). Hostname and CA setup are simulation-only configuration; the real
  domain and certificate later replace them without touching the app or
  pipeline.
- If LAN access proves impractical (machines on different networks), the
  fallback is host-local access on the designated machine using the same
  hostname and CA setup.
- The production compose stack shares the existing Atlas database for now. Dev
  and production environment configurations are already separate, so creating
  a dedicated production database later is an environment-value change only —
  no code change. Until then the operations documentation states this temporary
  shared-database state explicitly.

### Production realism bar

The simulated production must exercise:

1. **TLS at the proxy** with a real hostname and a locally trusted certificate,
   so secure cookies, redirects and WebSocket upgrades behave like the real
   edge.
2. **Proxy header handling** — `trustProxy`/`X-Forwarded-*` correctness.
3. **Post-deploy smoke verification** — the health endpoint and the frontend
   entry through the proxy; failure triggers automatic rollback (ADR-0021).
4. **Same artifact** — the exact SHA-tagged images built in CI are pulled and
   run, with production env and no dev tooling.
5. **Restart and rollback practice** — deploys replace containers cleanly and
   rollback is a documented, repeatable operation.

### Release hook

Database release steps follow the policy in ADR-0021: an optional release hook
run before traffic is switched, idempotent and forward-only, failure blocks the
deploy, and destructive operations are never automatic.

## Consequences

**Positive**

- The simulation exercises real production concerns (TLS, proxy headers,
  secure cookies, immutable artifacts, smoke-and-rollback) instead of a
  simplified localhost setup.
- The same production images and compose baseline move to real production with
  configuration-only changes.
- Same-origin proxy keeps CORS and cookie handling simple and matches the
  frontend's existing relative API base URL.

**Negative / costs**

- The designated machine must be running for the simulated production to be
  available, and its LAN IP is an operational dependency.
- Hosts entries and locally trusted CA setup must be done once per developer
  machine.
- Production currently shares the existing Atlas database; until a dedicated
  production database exists, production actions can mutate shared dev data.
- Backend `trustProxy` handling and a backend production build script are
  required code tickets before the simulation reaches the stated realism bar.

## Alternatives considered

- **Split frontend and backend origins now.** Rejected: adds CORS, cookie and
  multi-target deployment complexity that is not needed and would be the
  effortful direction to undo later.
- **Plain HTTP for the simulation.** Rejected: would skip secure-cookie and
  TLS-terminated proxy behaviour, exactly the flows most likely to break at
  cutover.
- **Tunneled public URL from the designated machine.** Rejected for now:
  introduces a third-party dependency and public exposure for marginal gain
  over LAN access; can be revisited.
- **Kubernetes or a cloud-specific deployment now.** Rejected: overkill for a
  single-host app and not simulatable locally without adding systems the app
  doesn't need.
- **Bake production `.env` into the image.** Rejected: leaks secrets and
  prevents configuration changes without rebuilding.
