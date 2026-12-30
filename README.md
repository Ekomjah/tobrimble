# Brimble Converter

Convert a **Render `render.yaml`** or a **Vercel `vercel.json`** into a Brimble **`brimble.toml`** — in your browser, for free.
[Try the sample conversion](#run-it) and read the report: everything converted, everything that needs you,
and everything with no Brimble equivalent, named out loud instead of silently dropped.

An independent migration helper; not affiliated with Brimble or Render.

## Why

Brimble has config-as-code (`brimble.toml`) and an S3 bucket migration, but no app migration path
from other platforms. This tool is the missing first step: paste a `render.yaml`, get a schema-checked
`brimble.toml` plus a `WARNINGS.md` report to read before deploying.

## What it converts (v1)

- Render **web services**: build/start/pre-deploy commands, health check, root dir, repo/branch,
  plan → `resources` (with clamping to Brimble limits), `numInstances`/`scaling`, disk → volume,
  custom domains, maintenance mode.
- Render **static sites**: build command + publish path → `type = "static"`, mappable headers.
- Render **Postgres databases**: engine/version, plan sizing, disk (10–50 GB range), PgBouncer,
  IP allowlist → `allow_ips` / `public = false`.
- **Env vars**: literal values stay values; `fromDatabase`/`fromService` become Brimble
  `{{@…}}` references (which also link the service to its database);
  `sync: false`, `generateValue: true` and secret-looking values become **`secrets.required`
  names only** — values are never copied into the TOML or the report.
- **Vercel projects** (`vercel.json`, static subset): `buildCommand`/`installCommand`/
  `outputDirectory` → static service build; mappable `headers` (frame/nosniff/robots/hsts)
  and domain-level `redirects`. Functions, crons, rewrites and path redirects become named
  warnings — static sites have no runtime, edge functions or path router on Brimble.

## What it refuses to guess

Unsupported settings produce named warnings, never silent drops: read replicas, high availability
(multi-region, plan-gated), path-based redirects/rewrites, env var groups, custom maintenance URLs,
Render-only knobs (shutdown delay, deploy hooks, registry credentials, previews, build filters) —
and whole service types not yet supported (workers, cron, Key Value, private services, workflows).

Conversion is refused only when the output would be a lie: unparseable YAML, nothing convertible,
or name collisions after slugification. Every emitted file passes Brimble's published JSON schema
(`brimble.io/schema/brimble.json`, vendored in `src/core/brimble.schema.json`) before it is shown.

**Honest limit:** “schema-checked” ≠ “deploy-tested”. Schema validation can't prove a Postgres
major version or region is offered, and Brimble's free plan hosts static sites only — corrected
web/database configs need a paid plan to run. Static conversions are free-plan testable.

## Privacy

All parsing happens in the browser. Your `render.yaml` is never uploaded anywhere.

## Run it

```bash
npm install
npm run dev     # local dev
npm test        # converter test suite (golden fixtures + schema checks)
npm run build   # static build in dist/ — host it anywhere static, incl. Brimble free
```

## Layout

- `src/core/` — pure converter (no React): `render.ts` (Render → model + report), `emit.ts`
  (deterministic TOML, schema fields only), `types.ts`, `brimble.schema.json` (pinned snapshot).
- `src/App.tsx` — thin one-page UI: paste/upload, region picker (defaults to Lagos `afr-west` —
  Render has no African region), grouped report, downloads for `brimble.toml` + `WARNINGS.md`.

Roadmap: Docker Compose input, then maybe a CLI wrapper
around the same core.
