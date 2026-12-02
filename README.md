# github-actions-cicd-lab

A minimalist, production-oriented **GitHub Actions CI/CD Runbook and Reference Repository**.

This repository pairs a zero-dependency Node.js + TypeScript HTTP service with three progressive GitHub Actions workflows, a multi-stage production `Dockerfile`, and an Nginx reverse proxy configuration—structured as a 6-module engineering reference from basic CI to automated SSH container deployment.

---

## 1. Repository Architecture & Folder Structure

```text
github-actions-cicd-lab/
├── .github/
│   └── workflows/
│       ├── 01-basic-ci.yml              # Modules 1–3: Triggers, caching, fail-fast CI
│       ├── 02-multi-job-artifacts.yml   # Module 4: Parallel jobs, `needs`, artifacts
│       └── 03-docker-ghcr-nginx-cd.yml  # Modules 5–6: Docker/GHCR build & SSH deploy
├── nginx/
│   └── default.conf                     # Reference Nginx reverse proxy (port 80 -> 127.0.0.1:3000)
├── src/
│   ├── index.ts                         # Native `node:http` server on port 3000 (`/health`)
│   └── index.test.ts                    # Unit tests using `node:test` and `node:assert/strict`
├── .dockerignore                        # Excludes local files/metadata from Docker build context
├── .gitignore                           # Ignores `node_modules/`, `dist/`, logs, and `.env`
├── Dockerfile                           # Multi-stage Node 22 Alpine build (non-root runner)
├── eslint.config.js                     # ESLint v9 flat config with TypeScript support
├── package.json                         # Scripts: dev, build, start, lint, typecheck, test
├── tsconfig.json                        # Strict TypeScript ESM config (`NodeNext`)
└── README.md                            # This engineering runbook
```

### Runtime Architecture (CD Target)

```text
Internet (:80)
   │
   ▼
Nginx Reverse Proxy (nginx/default.conf)
   │  proxy_pass http://127.0.0.1:3000
   ▼
Docker Container (github-actions-cicd-lab, bound to 127.0.0.1:3000:3000)
   │  runs as non-root `node` user
   ▼
Node.js HTTP Server (dist/index.js) ──► GET /health -> 200 {"status":"ok","timestamp":"..."}
```

Binding the container to `127.0.0.1:3000:3000` prevents direct external access to port `3000`, ensuring all public traffic passes through Nginx.

---

## 2. Local Development & Verification

Requires **Node.js >= 20** (Node 22 LTS recommended).

```bash
# Install dependencies deterministically
npm ci

# Run quality gates locally
npm run lint        # ESLint
npm run typecheck   # TypeScript compiler check (no emit)
npm test            # Native node:test suite via tsx

# Build and run compiled output
npm run build
npm start

# Verify health endpoint in another terminal
curl -s http://127.0.0.1:3000/health
```

---

## 3. Module-by-Module Breakdown

### Module 1: Workflow Anatomy (`01-basic-ci.yml`)
Every workflow under `.github/workflows/*.yml` consists of:
- **`on` (Triggers):** Events that start the workflow (`push`, `pull_request` targeting `main`, and manual `workflow_dispatch`).
- **`jobs`:** Isolated execution units that run on fresh, ephemeral virtual machines (`runs-on: ubuntu-latest`).
- **`steps`:** Sequential actions (`uses:`) or shell commands (`run:`) executed inside a job's workspace.

### Module 2: Contexts, Expressions & Secrets
GitHub Actions injects runtime metadata through `${{ <expression> }}` contexts:
- **`github` context:** Repository metadata such as `${{ github.repository }}`, `${{ github.actor }}`, and `${{ github.sha }}` (used to tag immutable Docker images).
- **`secrets` context:** Encrypted credentials injected at runtime and automatically masked in logs:
  - `${{ secrets.GITHUB_TOKEN }}` — automatically provisioned per workflow run; scoped via `permissions:`.
  - Custom repository secrets (`SERVER_HOST`, `SERVER_USER`, `SSH_PRIVATE_KEY`) for external SSH deployment.
- **`env` & `needs` contexts:** Share constants (`${{ env.REGISTRY }}`) and job outputs (`${{ needs.build-and-push.outputs.image_name }}`) across jobs.

### Module 3: CI Caching & Fail-Fast Behavior (`01-basic-ci.yml`)
- **Dependency Caching:** `actions/setup-node@v4` with `cache: 'npm'` caches the npm cache directory keyed on `package-lock.json`, speeding up subsequent `npm ci` runs.
- **Deterministic Installs:** `npm ci` installs exact versions from `package-lock.json` and fails if the lockfile is out of sync.
- **Fail-Fast Gates:** Steps run sequentially (`lint` -> `typecheck` -> `test`). If any step exits non-zero, the job halts immediately and marks the check as failed.

### Module 4: Multi-Job `needs` & Artifacts (`02-multi-job-artifacts.yml`)
Each job runs on its own clean runner—files created in one job do not exist in another unless explicitly transferred:
- **Parallel Fan-Out:** `lint` and `test` have no `needs:` key, so they run concurrently to reduce total wall-clock time.
- **Fan-In Dependency:** `build` declares `needs: [lint, test]`, running only if both upstream jobs succeed.
- **Artifacts:** `build` compiles `src/` into `dist/` and uploads it with `actions/upload-artifact@v4`. The downstream `verify-artifact` job (`needs: [build]`) downloads `dist/` via `actions/download-artifact@v4` and validates `dist/index.js`.

### Module 5: GHCR Docker Publishing (`03-docker-ghcr-nginx-cd.yml` & `Dockerfile`)
- **Multi-Stage `Dockerfile`:**
  - `builder` stage (`node:22-alpine`) runs `npm ci` and compiles TypeScript to `dist/`.
  - `runner` stage (`node:22-alpine`) copies only `package.json` and `dist/` with `--chown=node:node`, switches to `USER node`, and starts `node dist/index.js`. No devDependencies or source files ship in the final image.
- **Least-Privilege `GITHUB_TOKEN`:** The `build-and-push` job declares `permissions: { contents: read, packages: write }`.
- **Dual Tagging:** Pushes both `:latest` (for rolling deployment) and `:${{ github.sha }}` (for immutable traceability and rollbacks) to `ghcr.io/<owner>/<repo>`.

### Module 6: SSH + Nginx Continuous Deployment (`03-docker-ghcr-nginx-cd.yml` & `nginx/default.conf`)
- **Manual Deploy Gate (`workflow_dispatch`):** By default, the `deploy` job is gated with `if: github.event_name == 'workflow_dispatch'`. This lets `test` and `build-and-push` run automatically on every push to `main` without failing with `Error: missing server host` before `SERVER_HOST`, `SERVER_USER`, and `SSH_PRIVATE_KEY` secrets are configured. Trigger a deployment manually from the **Actions** tab once your server secrets are in place (or remove the `if:` condition for automatic deployment on every push).
- **Automated Deployment:** After `build-and-push` succeeds, the `deploy` job connects to the target Linux host via `appleboy/ssh-action@v1.0.3`.
- **Safe Container Replacement:**
  1. Authenticates to `ghcr.io` using `GITHUB_TOKEN` (works for both public and private packages).
  2. Pulls the newly published `:latest` image.
  3. Stops and removes the existing container safely (`docker stop ... || true && docker rm ... || true`) so first-time deployments never fail.
  4. Starts the new container with `--restart unless-stopped` bound to `127.0.0.1:3000:3000`.
  5. Reclaims disk space with `docker image prune -f`.
- **Nginx Reverse Proxy:** `nginx/default.conf` listens on port `80` and forwards requests to `http://127.0.0.1:3000` while preserving client headers (`Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`).

---

## 4. GitHub & Server Setup Guide

### A. Generate a Dedicated SSH Deploy Key (on your local machine or server)
```bash
ssh-keygen -t ed25519 -C "github-actions-deploy" -f ~/.ssh/gha_deploy_key -N ""
```
1. Append the **public key** (`~/.ssh/gha_deploy_key.pub`) to `~/.ssh/authorized_keys` for the deploy user on your target server.
2. Ensure the deploy user has permission to run Docker commands (`sudo usermod -aG docker <SERVER_USER>`).
3. Copy the **private key** (`~/.ssh/gha_deploy_key`) for the GitHub Secret below.

### B. Configure GitHub Repository Secrets
In your GitHub repository, go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret Name | Value | Example |
| :--- | :--- | :--- |
| `SERVER_HOST` | Public IP or hostname of your Linux server | `203.0.113.10` |
| `SERVER_USER` | SSH username on the target server | `deploy` |
| `SSH_PRIVATE_KEY` | Full contents of the private SSH key (including `BEGIN`/`END` lines) | `-----BEGIN OPENSSH PRIVATE KEY-----...` |

> **Note:** `GITHUB_TOKEN` is created automatically by GitHub Actions—do not add it manually.

### C. Configure Nginx on the Target Server
```bash
sudo cp nginx/default.conf /etc/nginx/sites-available/github-actions-cicd-lab
sudo ln -sf /etc/nginx/sites-available/github-actions-cicd-lab /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

### D. Enable Branch Protection Rules on `main`
To prevent broken code from being merged into `main`:
1. Go to **Settings → Branches** (or **Settings → Rules → Rulesets**).
2. Add a rule targeting `main`.
3. Enable **Require a pull request before merging**.
4. Enable **Require status checks to pass before merging** and select:
   - `Lint, Typecheck & Test` (from `01-basic-ci.yml`)
   - `Lint & Typecheck`, `Unit Tests`, `Build Application`, `Verify Build Artifact` (from `02-multi-job-artifacts.yml`)
5. Enable **Require branches to be up to date before merging** and save.

---

## 5. Verification & Troubleshooting

Run these commands on the target server to verify or debug a deployment:

```bash
# 1. Confirm the container is running and bound to 127.0.0.1:3000
docker ps --filter "name=github-actions-cicd-lab"

# 2. Inspect container stdout/stderr logs
docker logs --tail 50 github-actions-cicd-lab

# 3. Test the application directly on loopback
curl -i http://127.0.0.1:3000/health

# 4. Validate Nginx configuration syntax
sudo nginx -t

# 5. Test through the Nginx reverse proxy on port 80
curl -i http://127.0.0.1/health

# 6. Check Nginx error logs if 502 Bad Gateway occurs
sudo tail -n 50 /var/log/nginx/error.log
```

### Common Issues
- **`502 Bad Gateway` from Nginx:** The container is not running or failed to bind to port `3000`. Check `docker ps -a` and `docker logs github-actions-cicd-lab`.
- **`permission denied while trying to connect to the Docker daemon socket`:** Add `SERVER_USER` to the `docker` group (`sudo usermod -aG docker $USER`) and start a new SSH session.
- **GHCR `denied: permission_denied`:** Confirm the workflow job has `packages: write` (build) or `packages: read` (deploy), and verify under **Repository Settings → Actions → General → Workflow permissions** that `GITHUB_TOKEN` permissions are enabled.
- **SSH authentication failure:** Verify `SSH_PRIVATE_KEY` has no truncated lines, `authorized_keys` has `600` permissions, and port `22` is reachable from GitHub-hosted runners.
