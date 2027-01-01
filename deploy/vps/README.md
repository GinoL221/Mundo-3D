# Self-managed VPS deployment (Docker + Caddy)

Runs the production backend image on a shared VPS where Caddy owns ports 80/443 and the
external Docker network `web`. The backend publishes no ports; Caddy reaches it as
`mundo-3d-backend:10000`. The database and mail stay on their managed services. Uploaded
images live in a separate Garage stack on the same VPS, which this directory does not define;
see `media-backup/` for its backup. Cloudflare Pages keeps proxying `/api/*` through
`BACKEND_API_URL`.

| File                   | Purpose                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| `compose.yaml`         | Backend service: pinned image, `.env`, `web` network, 30s stop grace, 768 MiB limit, log rotation. |
| `backend.env.template` | Every runtime variable with placeholders. Copy to `.env` on the VPS.                               |
| `Caddyfile.snippet`    | Site block for `mundo3d-api.ginolencina.com.ar`.                                                   |

## First start

These existing commands apply only before the restricted interface is installed. After any
separately approved installation, use its [canonical Compose context](restricted-deploy/README.md#canonical-manual-compose-context-after-installation) instead; plain Compose can restore an old image pin.

1. Copy the files: `scp -r deploy/vps vps-hostgator:~/stacks/mundo-3d`.
2. On the VPS, in `~/stacks/mundo-3d`:
   - `cp backend.env.template .env && chmod 600 .env`, then fill in real values with an editor.
     Keep `DEMO_SANDBOX_ENABLED=false` and `DEMO_SANDBOX_RECOVER_ON_BOOT=false` until cutover.
   - Set `MUNDO3D_BACKEND_IMAGE` in `.env` to an immutable digest, e.g.
     `docker.io/<user>/mundo-3d-backend@sha256:<digest>`. Compose reads `.env` for this
     interpolation, so the pin survives later `docker compose` runs.
   - `docker compose pull && docker compose up -d`.
3. Check readiness from inside the container, before any DNS or Caddy change:
   `docker compose exec mundo-3d-backend node -e "fetch('http://127.0.0.1:10000/health/ready').then(r => { console.log(r.status); process.exit(r.ok ? 0 : 1); })"`.
4. Only then add the DNS-only record and append `Caddyfile.snippet` to `~/stacks/caddy/Caddyfile`,
   run `docker compose restart` in `~/stacks/caddy`, and smoke test from the workstation:
   `SMOKE_TEST_BASE_URL=https://mundo3d-api.ginolencina.com.ar pnpm --filter backend deploy:smoke-test`.

## Editing .env

Do not re-run `cp` over an existing `.env`; edit it in place. Quote multi-line PEMs
with double quotes. Before restricted-interface installation, validate with `docker compose config`
before `docker compose up`; treat its output as secret. After installation use the restricted
interface's canonical context and do not print Compose config or logs. Stop the container if it
enters a crash loop: each restart re-runs migrations.

## Restricted deployment preparation

A proposed bounded SSH deployment interface and its local-only tests are documented in
[`restricted-deploy/README.md`](restricted-deploy/README.md). It is not installed or approved
for production. Installation, digest approval, backup confirmation, and real host
validation each remain human-controlled. After installation, the nonsecret persistent pin and
canonical Compose context replace the legacy manual image-interpolation procedure below.

## Updates and rollback

Before restricted-interface installation, publish a new immutable image, change
`MUNDO3D_BACKEND_IMAGE` in `.env` to its digest and run `docker compose up -d`; rollback uses
the previous digest. After installation, use the restricted deployment procedure and its
persistent pin; do not use the legacy command or runtime-file pin. Recovery and rollback
require separate human authorization. Migrations run on start (`deploy:start`), so only roll
back across compatible migrations (expand/contract, see `docs/RUNBOOKS.md`).

## Demo sandbox rule

Never run the sandbox scheduler on two hosts against the same slots. To move it: set
`DEMO_SANDBOX_ENABLED=false` on the old host, wait until that deploy is live, then enable it
here. Use `DEMO_SANDBOX_RECOVER_ON_BOOT=true` only while this VPS is the single instance; once it is the sole instance, it is safe to enable.

## Shutdown

`docker compose stop` sends SIGTERM to the image's supervisor (PID 1), which forwards it to the
server for its graceful drain. `init: true` is deliberately not used: tini would deliver the
signal to the supervisor during migrations and stop it mid-migration. After
restricted-interface installation the behavior is the same, but run it through the
[canonical Compose context](restricted-deploy/README.md#canonical-manual-compose-context-after-installation).
