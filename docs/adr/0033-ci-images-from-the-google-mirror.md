# 0033. CI pulls its container images from Google's Docker Hub mirror

- Status: implemented
- Date: 2026-12-16
- Related: failing run https://github.com/Djabx/LifeLog/actions/runs/49897756982 (PR #336)

## Context

The `server` and `server-postgres` jobs start a `postgres:16` service container. Docker Hub limits anonymous pulls per IP address, and GitHub-hosted runners share addresses, so jobs failed at "Initialize containers" with `429 Too Many Requests` from `auth.docker.io`.

## Decision

Pull the image from `mirror.gcr.io/library/postgres:16`, Google's public mirror of Docker Hub official images. No account, token or secret is needed.

## Options considered

- Docker Hub login with a read-only token stored as a secret: works, but needs an account and a secret to maintain.
- `ghcr.io`: no official PostgreSQL image there.
- Caching the image between runs: more moving parts than a changed image name.

## How

`image:` of both services in `.github/workflows/ci.yml`, and `docs/docker-compose.yml` (a local setup, unchanged: it pulls rarely). README notes it.

## Consequences

The mirror only caches popular official images and can lag Docker Hub by a few hours for a new tag; `postgres:16` is stable. If the mirror ever fails, switch to the Docker Hub login option.

## Progress

- [x] Workflow changed
