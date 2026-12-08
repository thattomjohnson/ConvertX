# convertx-gusgato

Tom's fork of [C4illin/ConvertX](https://github.com/C4illin/ConvertX) (AGPL-3.0) for gusgato.com.
Adds an admin dashboard and email (password reset, invites, "conversion ready").

## Branches

- `gusgato`: default branch, all fork work.
- `deploy`: what barad-dûr runs. Fast-forward it to a tested `gusgato` commit to deploy.
- `upstream` remote = C4illin/ConvertX. **Merge, never rebase**, release tags only.

## Rules for fork code

- Everything new lives in `src/gusgato/`. Upstream files get one-line hooks only, each marked `// gusgato fork hook`.
- Fork tables are prefixed `gx_` and versioned in `gx_meta`. Never alter upstream tables, never touch `PRAGMA user_version`.

## Upstream hook lines (the only edits to upstream files)

- `src/index.tsx`: `import { gusgato }` and `.use(gusgato)` before `.use(user)`.
- `src/services/user.ts`: `sessionGate()` in the `auth` macro (disabled accounts lose their session; temp passwords must be changed).

Everything else (Admin link, footer source link, temp-password banner) is inserted into upstream's HTML by
`src/gusgato/inject.ts`. If upstream markup changes, `tests/gusgato` fails rather than the page breaking.

## What the fork adds

- `/admin` (admin role only; behind Cloudflare Access): Overview, Users (role, disable/enable, temporary
  password, delete with files, create), Invites (single-use links, 7 days), Jobs & storage (all users, purge),
  Settings (read-only view of the env), Audit log.
- `/invite/<token>`: accept an invite and choose a password.
- `/forgot`, `/reset/<token>`: password reset by email.
- First start: if no admin exists, the oldest account becomes admin.

## Env added by the fork

| Var                  | Default | Meaning                                                         |
| -------------------- | ------- | --------------------------------------------------------------- |
| `ADMIN_EMAILS`       | unset   | Comma-separated; always admins                                  |
| `PUBLIC_URL`         | unset   | Base for invite/email links, e.g. `https://convert.gusgato.com` |
| `ADMIN_ACCESS_GUARD` | `true`  | Refuse `/admin` via Cloudflare without an Access JWT            |

## Image

`Dockerfile.gusgato` builds only the Bun binary and copies it over `ghcr.io/c4illin/convertx:<tag>`.
CI (`.github/workflows/gusgato-image.yml`) builds it for arm64 on every push to `gusgato` and publishes
`ghcr.io/thattomjohnson/convertx-gusgato:<upstream>-g<N>` (from `src/gusgato/version.ts`) plus `sha-<commit>`.
An existing version tag is never overwritten. Upstream's own workflows only run on `main`, so they stay idle here.

## Deploying

Portainer Git stack `convertx` on barad-dûr: ref `refs/heads/deploy`, compose path `deploy/compose.yaml`, polling 5m.
Bump the version, wait for CI to go green, set the same tag in `deploy/compose.yaml`, fast-forward `deploy`.

## Merging an upstream release

```zsh
echo "== fetch upstream tags"
git fetch upstream --tags
echo "== merge the release into gusgato"
git checkout gusgato && git merge --no-ff vX.Y.Z
echo "== regenerate the lockfile if it conflicted"
bun install
echo "== test"
bun test
```

Then bump `UPSTREAM_TAG` and `BUN_TAG` in `Dockerfile.gusgato` (match upstream's `Dockerfile`), reset N to 1 in the version and compose image tag, and fast-forward `deploy`.
