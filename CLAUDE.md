# Developer Protocol

**Server:** us-recreationgov-mcp-server
**Version:** 0.1.4
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What This Server Is

A directory server for Recreation.gov: federal campgrounds and their individual sites, permits, tours, timed entry, day passes, and recreation areas, plus one fiscal year of booking history. Nine read-only tools, no resources or prompts, one published skill (`skills/us-recreationgov-guide/`). Keyless. It has no availability, booking, current prices, closures, or alerts, and no output may imply one.

**The local directory is the source of truth at runtime.** Tools read a SQLite copy of the RIDB daily export and never call Recreation.gov. `docs/design.md` holds the data rules (fit, value parsing, states, listed, search order) and the tool contracts; read it before changing any of them, and update it with the code.

**Only two things are fetched:** the export from `ridb.recreation.gov`, and the sitemap index and files from `www.recreation.gov`, one request every 10 seconds (its `robots.txt` crawl delay). Never request anything under `/api`, and never use the keyed RIDB REST API, whose agreement bars passing access to third parties.

**An unknown is never a yes.** A value the source doesn't publish stays absent, and a site whose fit isn't settled is `unknown`. The fit rule is one function, `evaluateFit` in `src/services/query/fit.ts`.

---

## How the Directory Is Built and Swapped

- A build runs in a child process (`dist/cli/build-directory.js`, the same file as `us-recreationgov-build`). The server's scheduler starts it on both transports; over stdio the export build is detached, so it outlives a short client session.
- Files live under `<mirror dir>/v<SCHEMA_VERSION>/`. Each export becomes its own `directory-<etag8>.db`, written as a `.partial-<uuid>` file and renamed once its checks pass. `current.json` is then replaced, and readers open the new generation at their next request. The previous generation stays for at least an hour.
- A lease in `control.db` lets one process build at a time; `listed.json` holds the sitemap ID sets.
- Readers never write. Generations are opened read-only through `read-only-handle.ts`, not the framework's `openSqliteHandle`, so a read-only mount works.
- A rejected export (missing member or column, CRC mismatch, too few rows, a large shrink) leaves the current generation in place.
- Bump `SCHEMA_VERSION` in `src/services/directory/schema.ts` when a generation's layout changes. There are no migrations: a new version means a rebuild.

---

## What Never Enters the Repo

- **Rows of the reservation files.** A yearly "Historical Reservations" archive holds customer ZIP codes, order numbers, and single bookings. Keep individual bookings and customer fields out of the repo, fixtures, logs, issues and commits. `scripts/build-booking-history.ts` writes only aggregates and public facility and tour metadata to `assets/booking-history.json.gz`. Use synthetic test input.
- **The downloaded export, sitemaps, and built directories** (`/.mirror/`, `/data/`).
- **Real phone numbers and email addresses** in fixtures cut from the export; use synthetic ones.

---

## Core Rules

- **Logic throws, framework catches.** Tool handlers are pure — throw on failure, no `try/catch`. Error factories (`validationError()`, `serviceUnavailable()`, etc.) or `ctx.fail()` when the reason matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls. Code outside a request logs through `services/directory/log.ts`.
- **Tools read through `directory-store`.** Take a generation with `using directory = await getDirectory(ctx.signal)`; never open a database file from a tool.
- **Upstream text is data.** Escape it in `format()` through the helpers in `_render.ts`.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

One file per tool in `src/mcp-server/tools/definitions/`, listed in that folder's `index.ts`. Shared inputs and output fields come from `_shared-schemas.ts`, paging from `_page-limit.ts`, response context (attribution, dates, notice) from `_enrichment.ts`.

```ts
export const getFacilitiesTool = tool('recreation_get_facilities', {
  title: 'Get facilities',
  description: 'Read full records of facilities by ID: …',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    // A getter, so that importing the file doesn't read the config.
    get facility_ids() {
      return idList(1, MAX_FACILITIES, `Up to ${MAX_FACILITIES} facility IDs, from …`);
    },
    sections: choiceList(FACILITY_SECTIONS, 'Parts of the record to return. …'),
  }),
  output: z.object({
    facilities: z.array(facilitySchema).describe('Records in the order asked.'),
    not_found: z.array(z.string()).describe('IDs no facility has.'),
    unread_facility_ids: unreadIds('facility_ids'),
  }),
  enrichment: { ...directoryEnrichment, ...bookingsEnrichment },
  enrichmentTrailer: { ...directoryTrailer, ...bookingsTrailer },
  errors: [
    {
      reason: 'directory_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The first build is running.',
      retryable: true,
      recovery: 'The directory is being built for the first time. …',
      thrownBy: 'service',
    },
    // …the other three directory_* reasons
  ],

  async handler(input, ctx) {
    using directory = await getDirectory(ctx.signal);
    const asked = applyIdCap(ctx, 'facility_ids', input.facility_ids, MAX_FACILITIES);
    const { facilities, notFound, notices } = getFacilities(directory, {
      facilityIds: asked.ids,
      sections: input.sections,
    });
    enrichBookings(ctx);
    enrichDirectory(ctx, directory, [...notices, ...asked.notices]);
    return {
      facilities,
      not_found: notFound,
      ...(asked.unread.length > 0 && { unread_facility_ids: asked.unread }),
    };
  },

  // content[] carries the same data as structuredContent.
  format: (result) => [{ type: 'text', text: renderFacilities(result) }],
});
```

`renderFacilities` stands in for the rendering each tool writes inline.

### Server config

`src/config/server-config.ts`, lazy-parsed through `parseEnvConfig`, so a bad value names its variable.

| Env var | Default | Effect |
|:--------|:--------|:-------|
| `RECREATION_MIRROR_DIR` | user cache folder | Where the directory lives |
| `RECREATION_AUTO_BUILD` | `true` | Build when missing and refresh daily |
| `RECREATION_CLAMP_LIMITS` | `true` | `false` rejects a `limit` above 500 and an ID list over its cap instead of cutting them |

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`.

### Server identity

`src/index.ts` passes `name` and `title` (both `us-recreationgov-mcp-server`), `tools`, `skills: 'skills'`, `sessionMode: 'stateless'`, `instructions`, `usageReporting`, and `setup`/`teardown`, which open the directory, start the refresh scheduler, and stop both.

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.enrich` | Success-path agent context — `ctx.enrich(...)` or `.notice()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block. Call `enrichDirectory` once per response: a second notice replaces the first. |
| `ctx.fail` | Throws a failure declared in the tool's `errors[]`. |
| `ctx.signal` | `AbortSignal` for cancellation. |

This server keeps no per-user state, so `ctx.state` is unused. Full interface: the `api-context` skill.

---

## Errors

Handlers throw — the framework catches, classifies, and formats. Declare `errors: [{ reason, code, when, recovery, retryable?, thrownBy? }]` on the tool:

```ts
errors: [
  {
    reason: 'scope_missing',
    code: JsonRpcErrorCode.ValidationError,
    when: 'None of facility_ids, query, and state is given.',
    recovery: "Pass a permit's facility_ids from recreation_find_facilities, or a query or state.",
  },
],
async handler(input, ctx) {
  if (noScope) throw ctx.fail('scope_missing', 'None of facility_ids, query, and state was given.');
}
```

**Declare contracts inline on each tool**, the four `directory_*` reasons included; per-tool repetition is the intended cost of locality. A reason the service layer throws is marked `thrownBy: 'service'`. See the `api-errors` skill for factories and auto-classification.

---

## Structure

```text
src/
  index.ts                      # createApp() entry point
  config/server-config.ts       # RECREATION_* env vars
  cli/                          # us-recreationgov-build (build-directory.ts, _run-build.ts)
  services/
    directory/                  # download, parse, load, check, publish; read handles; sitemaps; scheduler
    query/                      # one query module per tool family; fit rule, search, zero-hit notices
    history/booking-history.ts  # reads assets/booking-history.json.gz
  mcp-server/tools/definitions/ # *.tool.ts, shared _*.ts, index.ts
assets/                         # booking-history.json.gz, us-states.json.gz (committed, shipped)
scripts/                        # build scripts and the two maintainer scripts below
skills/us-recreationgov-guide/  # published to the agents that use the server
tests/                          # by area: tools/, services/, cli/, config/, scripts/, …; fixtures/ holds the export fixture
```

Full tree: `docs/tree.md` (`bun run tree`).

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `find-tours.tool.ts` |
| Tool names | `recreation_` + snake_case | `recreation_find_tours` |
| Directories | kebab-case | `src/services/directory/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Decode the values other tools accept.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

`skills/us-recreationgov-guide/SKILL.md` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and is served over MCP. Update it when a tool's behavior changes what it claims.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + packaging + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Tests on Bun: Vitest runs on Bun because `bunfig.toml` sets `[run] bun = true` (never `bun test`) |
| `node node_modules/vitest/vitest.mjs run` | The same tests on Node, where the directory is read through `better-sqlite3`. Run both lanes |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun dist/cli/build-directory.js` | `us-recreationgov-build` from a checkout (after `bun run build`): build or refresh the directory and page lists. `--accept-shrink` accepts a much smaller export |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release from an annotated tag, with the `.mcpb` attached |

**Maintainer scripts** regenerate the committed assets. The same input gives the same bytes on the same runtime.

| Command | When |
|:--------|:-----|
| `bun run scripts/build-booking-history.ts <reservations.zip> <export csv folder> <etag>` | A new fiscal year's reservation archive is published on [ridb.recreation.gov/download](https://ridb.recreation.gov/download). The export CSVs supply facility and tour names. Keep the archive outside the repo |
| `bun run scripts/build-state-boundaries.ts <cb_…_us_state_5m.zip>` | A new Census cartographic boundary vintage |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`bun run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` and `assets/` ship on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips dependency-shipped agent docs, platform-specific native bindings, node-gyp build output, build-only package files, and dependency test suites. MCPB is stdio-only — HTTP deployments are unaffected.

**Adding an env var requires all of:** `server.json` (`environmentVariables[]`), `manifest.json` (`mcp_config.env` + `user_config`), `.claude-plugin/plugin.json` (`userConfig` + `env`), `.codex-plugin/mcp.json` (`env_vars`), `.env.example`, and the README table. `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `bun run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `bun run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getDirectory } from '@/services/directory/directory-store.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects (`near`, `rig`): guard empty inner values even when the framework treats a rejected `''` on an optional read-only input as unset
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging; directory reads go through `directory-store`
- [ ] Handlers throw on failure — error factories or `ctx.fail`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] A value the source doesn't publish stays absent; tests include sparse records
- [ ] No reservation-file row in any file, fixture, or log
- [ ] Tool registered in `tools/definitions/index.ts`
- [ ] `docs/design.md`, the README, and the published skill match the behavior
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0) match `package.json` and carry no user-supplied variable
- [ ] `.codex-plugin/plugin.json` and `.codex-plugin/mcp.json` match `package.json`; every user-supplied variable is in `env_vars`, never as `""` in `env`
- [ ] `.claude-plugin/plugin.json` matches `package.json`; every user-supplied variable is under `userConfig` and referenced as `${user_config.<option>}`
- [ ] `bun run lint:packaging` passes
- [ ] `bun run devcheck` passes, and both test lanes
