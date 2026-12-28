# dsh-rate-limiter

> [English](README.md) | [中文](README.zh.md)

A **proactive rate limiter** plugin for DeepSeek Harness (`dsh`): it controls the request rate **per provider** (token bucket) **before** model requests are issued, and **queues the request with a delay** instead of failing when the limit is exceeded — avoiding upstream 429s.

It complements the official `dsh-llm-retry` (exponential backoff after failure): rate limiting comes first (prevention), backoff comes last (safety net); the two do not interfere with each other.

## About this fork

This repository is a fork of [Xidong-AI/dsh-rate-limiter](https://github.com/Xidong-AI/dsh-rate-limiter), published as `@denvor/dsh-rate-limiter` to make the plugin work on DSH 0.4. The upstream MIT license and copyright are kept. Changes on top of upstream 0.3.4:

| Area | Upstream 0.3.4 | This fork |
| --- | --- | --- |
| Package name | `@xidong-ai/dsh-rate-limiter` | `@denvor/dsh-rate-limiter` |
| `engines.dsh` | `>=0.1.0-rc.7 <0.3.0` — on 0.4 the bundle is skipped outright (`incompatible-version`) | `>=0.1.0-rc.7 <0.5.0` |
| `dsh.client.inject` | `dsh-client-runtime`, `dsh-client-ui-settings-plugins` | `dsh-client-store`, `dsh-client-ui-plugin-manager` (renamed in 0.4) |
| Browser module id, config seats | `settings.plugin.item`, `settings.plugins.tab` | `plugins.bundle.config` (key `@denvor/dsh-rate-limiter`), `plugins.row.config` (key `@denvor/dsh-rate-limiter#rate-limiter`) — the old seats no longer exist on 0.4 |
| Remote service keys | `remote.llm`, `remote.settings` | `remote:llm`, `remote:settings` |
| Configuration source | limiter cached at activation, rebuilt on notifications | read lazily on every `agent/request`; the bucket is rebuilt only when the resolved value actually changes |
| `react` peer | `^18.2.0` | `^18.2.0 \|\| ^19.3.1` |
| `zustand` / `immer` | arrived transitively through `dsh-client-runtime` | declared in `devDependencies` (the store needs both but does not declare them) |

**Why the lazy read matters.** Rebuilding the bucket at activation is timing-sensitive on 0.4: when the entry is activated before the profile's own config lands, the bucket stays empty and every request passes through — with no error at all. The per-request read costs one `JSON.stringify` of a small object, and an unchanged signature reuses the existing instance, so a queue already in flight is never reset. Measured with `rate: 0.1, burst: 1`: a request reserved a token at `12:43:56.367`; the next one entered `wait()` at `12:44:00.215` and was released at `12:44:06.381` after `6166 ms` — the 10-second boundary exactly.

## Features

- Per-provider token bucket, enforced **before** the request is sent (proactive prevention)
- Over-limit requests are queued with a delay instead of rejected (no 429s, no lost requests)
- Unconfigured providers pass through untouched (zero intrusion)
- Queued waits honor the abort signal: stopping the user interrupts the wait immediately
- Hand-written reservation-based token bucket (concurrency-safe), zero third-party rate-limiting dependencies
- Mounts on `agent/request`, coexists naturally with `dsh-llm-retry`

## Installation

Install from GitHub — this fork is **not published to npm** (no Trusted Publisher is configured for the scope yet):

```shell
dsh plugin --profile web add github:denvor/dsh-rate-limiter#v0.5.1
```

Drop the `#v0.5.1` fragment to track the default branch. Re-installing the exact same spec only answers `already-installed`; to move to another tag, remove the bundle first and then install it.

When updating a profile that previously used the upstream package, rename the row's `name` assertion **after** installing this bundle:

```yaml
- id: rate-limiter
  name: "@denvor/dsh-rate-limiter"
```

A profile row that carries `id` without `insert` takes effect only when it matches an existing row. If it matches nothing, the loader warns and skips it, the entry silently falls back to the bundle's own `providers: {}`, and rate limiting is simply off — install first, adjust the assertion second.

For local development, add the checkout directly:

```shell
dsh plugin --profile web add .
```

After installing, `dsh --profile web --dump-config` should show the plugin entry:

```yaml
- id: rate-limiter
  name: @denvor/dsh-rate-limiter
  config:
    enabled: true
    providers: {}
```

## Configuration

Configure the token bucket per provider in the profile's `cordis.patch.yml` (or this plugin's `cordis.patch.yml`):

```yaml
- id: rate-limiter
  config:
    enabled: true
    providers:
      nvidia:
        rate: 0.5        # tokens/second (long-term average QPS)
        burst: 1         # bucket capacity (allowed burst requests)
      sensenova:
        rate: 0.02778
        burst: 1
```

- `rate`: refill rate (tokens/second), i.e. the long-term average request rate.
- `burst`: bucket capacity, the number of burst requests allowed.
- **Providers not listed are not rate-limited**; requests pass through untouched (zero intrusion).
- `enabled: false` disables the plugin entirely.

## How It Works

The plugin hooks onto the `agent/request` waterfall: it `await next()` first to obtain the call config (which carries the provider), then performs a per-provider token bucket check; when tokens are insufficient, it queues the request with a delay (interrupted immediately by the abort signal when the user stops), then returns the config unchanged — it never modifies request content, never changes routing, never swallows errors. It only controls *when* a request is issued.

The rate-limiting algorithm is a hand-written reservation-based token bucket (concurrency-safe), with zero third-party rate-limiting dependencies.

## Relationship with dsh-llm-retry

| Plugin | Timing | Behavior |
| --- | --- | --- |
| `dsh-rate-limiter` | Before the request is issued | Queue with a delay when over the limit (prevents 429s) |
| `dsh-llm-retry` | After the request fails | Exponential backoff retry (safety net) |

They mount at different points (`agent/request` vs `agent/request-error`) and coexist naturally.

## Compatibility

Runtime feature detection lets one build run on both dsh 0.1.x and 0.2.x
hosts. On 0.2.x the settings form now saves without the
`has no volatile fields` error, and the card is registered on the bundle and
plugin-row config seats. Available since 0.3.3.

This fork is verified on DSH Desktop **0.4.0-rc.1** (Windows): the bundle loads, both config seats register, the gateway endpoint is claimed (HTTP 401 without authentication), and the bucket honors the configured rate.

The 0.1.x / 0.2.x catalog and settings channel has **not** been re-verified here, and is a known limitation: this card injects the 0.4 `remote:*` service keys, while 0.1.2 – 0.2.x expose the namespaces as `remote.llm` / `remote.settings` and no longer carry `connection.api`, so neither data path is satisfied there. Host-side limiting itself does not depend on the client card and is unaffected.

## Uninstall

```shell
dsh plugin --profile web remove @denvor/dsh-rate-limiter
```

## Development

```shell
npm install
npm run typecheck   # tsc --noEmit
npm run test        # vitest run
npm run build       # esbuild transpiles lib/*.ts → lib/*.js
```

`lib/client.js` has no `.ts` counterpart: it is maintained by hand, and `npm run build` only transpiles `index` / `limiter` / `config` / `settings` / `gateway`. esbuild emits LF while the checkout is normalized to CRLF by `core.autocrlf`, so a build can leave `git status` reporting modified files whose `git diff` is empty; `git checkout -- lib` clears them.

## Acknowledgements

Thanks to the [Linux.do](https://linux.do) community for support.
