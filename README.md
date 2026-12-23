<div align="center">
  <h1>@cyanheads/us-recreationgov-mcp-server</h1>
  <p><b>Find US federal campsites that fit your tent or RV, look up permits, tours, and timed entry, and check past booking lead times and lottery demand, using Recreation.gov data via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/us-recreationgov-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/us-recreationgov-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/us-recreationgov-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/us-recreationgov-mcp-server/releases/latest/download/us-recreationgov-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22us-recreationgov-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fus-recreationgov-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://us-recreationgov.caseyjhand.com/mcp](https://us-recreationgov.caseyjhand.com/mcp)

</div>

---

## Overview

Campgrounds, permits, tours, timed entry, and day passes from [Recreation.gov](https://www.recreation.gov), the booking site for US federal lands and waters. Match a tent, trailer, or motorhome to individual campsites by the limits each site publishes, find the permit a hike or river trip needs, pick a tour by length and number of steps, and see how far ahead people booked in one past fiscal year. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above. No API key is needed: the server answers from its own copy of the daily data export, which it downloads on [first run](#first-run).

It can't show whether a date is open, and it can't book. It has no current prices, closures, fire restrictions, or alerts. Results link to the record's Recreation.gov page, when it has one, to check dates. A fit is judged from a site's published numbers alone, so confirm with the campground before towing there.

Ships the `us-recreationgov-guide` agent skill (`skill://us-recreationgov-guide/SKILL.md`), which MCP clients read for where each ID comes from, how to read an unknown fit or an empty search, and worked sequences for rigs, permits, and low-step tours.

Data Source: [Recreation.gov](https://www.recreation.gov). This project is not affiliated with or endorsed by Recreation.gov or its Recreation Information Database (RIDB).

### Tools

| Tool | Description |
|:---|:---|
| `recreation_find_campgrounds` | Find campgrounds, cabins, lookouts, yurts, and group sites by place and by what their individual sites offer |
| `recreation_find_campsites` | List the individual sites in up to 10 campgrounds, or look up sites by ID, with each site's limits and why it fits or doesn't |
| `recreation_find_facilities` | Find permits, timed entry, tour desks, day passes, tree permits, visitor centers, trailheads, and other places |
| `recreation_get_facilities` | Read full facility records: description, directions, fees, contacts, links, site summary |
| `recreation_find_permit_entries` | List the entry points, trailheads, zones, and launch segments under a permit |
| `recreation_find_tours` | Find ticketed tours by length, effort, walking distance, and number of steps |
| `recreation_find_areas` | Find national forests, parks, districts, refuges, and lake projects |
| `recreation_get_booking_history` | Read how a facility was booked in one past fiscal year: lead times and lottery demand |
| `recreation_list_reference` | Decode activities, agencies, kinds, site types, equipment, and attributes, and report coverage and build progress |

## Capability reference

### `recreation_find_campgrounds` <sub>tool</sub>

- Place filters: `query`, `near` (`latitude`, `longitude`, `radius_miles` default 50), `state`, `agency`, `area_id`, `activity`, `reservable`. It doesn't geocode, so look up a place's coordinates first
- Site filters: `rig`, `hookups` (`electric`, `water`, `sewer`; all listed are required), `min_amps` (15, 20, 30, 50), `site_types`, `driveway_entry` (`back_in`, `pull_through`, `parallel`), `water_proximity` (`lakefront`, `riverfront`, `oceanfront`, `island`, `springs`; few sites state it), `min_people`, `accessible`, `pets_allowed`, `usage` (`overnight` default, `day`, `any`). `rig.type` is `tent`, `van`, `truck_camper`, `popup`, `trailer`, `fifth_wheel`, or `motorhome`; all but `tent` need `rig.length_ft`, which for a towed rig is the trailer alone. Add `rig.combined_length_ft` to require that everything fits hitched
- Each campground counts its `matching_sites` and, with a rig, its `unknown_fit_sites`. `unknown_fit_campgrounds` counts the campgrounds with no confirmed site but some unknown ones, and `include_unknown_fit: true` returns them
- `order: most_booked` puts the most bookings in the packaged fiscal year first. It doesn't say how full a campground was

---

### `recreation_find_campsites` <sub>tool</sub>

- Up to 10 `facility_ids`, or up to 500 `campsite_ids` to check single sites; at least one is required (`scope_missing`). The same site filters (`usage` defaults to `any`), plus `loop`, `fits` (default `yes` and `unknown`, or all three with `campsite_ids`), and `include` (`attributes`, `equipment`)
- A named site that is left out is listed in the notice with the reason
- With a rig, each site's `fit` is `yes`, `no`, or `unknown`, and `fit_basis` names the number or rule that decided. `unknown` means the published data doesn't settle it, and it never counts as a match. Road limits, low bridges, and campground-wide rules aren't compared; when published, they are in the description from `recreation_get_facilities`
- Also returns length limits, driveway, clearance, hookups, amps, and `accessible_basis` (`flag_only` needs confirming). `per_facility` reports `found`, `listed`, and the site counts for each ID

---

### `recreation_find_facilities` <sub>tool</sub>

- Filters: `query`, `kinds` (`campground`, `permit`, `timed_entry`, `ticket`, `day_pass`, `tree_permit`, `venue`, `visitor_center`, `other`), `near`, `state`, `agency`, `area_id`, `activity`; `order: most_booked` puts the highest `bookings_fy` first
- Returns `kind`, location, `entry_count`, `tour_count`, `booking_url`, and `bookings_fy` (bookings in the packaged fiscal year)
- Some permits are filed as `campground`, `ticket`, or `timed_entry`; search again without `kinds` if one is missing. Trailheads, picnic areas, and boat ramps are `other`

---

### `recreation_get_facilities` <sub>tool</sub>

- `facility_ids` (1–50, required); `sections` (`description`, `directions`, `fees`, `accessibility`, `contact`, `activities`, `links`, `sites`), all by default
- Fees are the agency's own text and can be out of date. Email addresses on personal mail providers are withheld (`email_withheld`). IDs no facility has come back in `not_found`, with a notice saying what else the ID names

---

### `recreation_find_permit_entries` <sub>tool</sub>

- `facility_ids` (up to 10), `query`, or `state`; at least one is required (`scope_missing`)
- Returns each entry's type, zone, district, town, rules, directions, and parking. Most permits publish no entries: `per_facility` gives `entries_published` and the `booking_url` for each ID
- `sections` (`basics`, `description`, `important_information`, `directions`, `parking`), all by default; `basics` alone leaves the long texts out

---

### `recreation_find_tours` <sub>tool</sub>

- Filters: `query`, `near`, `state`, `area_id`, `facility_ids` (up to 10), `tour_type`, `effort` (`easy`, `moderate`, `strenuous`), `max_minutes`, `max_distance_miles`, `max_steps`, `accessible`
- Returns duration, effort, distance, steps, the facility's coordinates, and the tour's text. Many tours don't record every trait: those left out for that reason are counted in `left_out_unrecorded`. A tour marked accessible passes `max_steps` even with no step count, and the notice names it
- `sections` (`basics`, `description`, `important_information`, `accessibility`, `amenities`, `directions`, `hours`), all by default; `basics` alone leaves the long texts out

---

### `recreation_find_areas` <sub>tool</sub>

- Filters: `query`, `area_ids` (up to 50), `near` (measured to the area's centre point), `state`, `agency`, `activity`; `include` (`description`, `contact`, `activities`, `links`)
- Returns `facility_counts` by kind. Pass an `area_id` to the campground, facility, or tour finder

---

### `recreation_get_booking_history` <sub>tool</sub>

- `facility_ids` (1–10, required), `arrival_months` (any of 1 to 12), and `order` for lottery dates (`date` default, `most`, `fewest`); `limit` and `offset` page the lottery dates at each facility
- Returns bookings by arrival month with lead-day percentiles and the busiest booking days, lottery applications by month and first-choice date with permits issued, and early-access draws. A month with under 10 bookings gives only the count
- Covers one federal fiscal year, named in `fiscal_year` (2025: arrivals from October 2024 to September 2025). `permits_issued` includes walk-ups and rebooked cancellations, so applications divided by permits isn't the odds of winning

---

### `recreation_list_reference` <sub>tool</sub>

- `topic` (required): `activities`, `agencies`, `facility_kinds`, `site_types`, `equipment`, `attributes`, `coverage`; `filter` by words in the name; `limit` defaults to 100
- `attributes` lists what RIDB records about campsites and says which site filter reads each
- `coverage` reports data dates, counts, gaps, and build progress. It, `facility_kinds`, `site_types`, and `equipment` answer during the first build

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Recreation.gov-specific:

- Queries run against a local SQLite + FTS5 copy of the RIDB daily export, so no tool call waits on Recreation.gov or uses up a rate limit
- A new export is built beside the old one and swapped in, so tools keep answering during a refresh
- Agencies type lengths, amps, and yes/no values by hand; the server parses them, and one it can't read counts as not stated
- States come from coordinates against Census Bureau boundaries, then from addresses or the parent area; `state_source` says which
- One fiscal year of booking history ships in the package as counts, percentiles, and dates, with no individual bookings

Agent-friendly output:

- Provenance: every response credits the source, and answers from the local copy carry `data_as_of`, with a notice once it is more than 7 days old. The finders echo `applied_filters`
- Paging: lists take `limit` (default 25, or 100 on `recreation_list_reference`) and `offset`, and return `next_offset`. A `limit` above 500 is lowered to 500 with a notice
- Left-out records are counted. A reservable record without a Recreation.gov page is hidden, counted in `hidden_unlisted`, and returned with `include_unlisted: true`; most are retired, but timed entry can lose its page out of season
- A search that matches nothing says which filter to change, and with `near`, how far away the nearest match is. When no match is called what the query says, the notice may suggest a spelling, and the results stay those of the words typed
- A value the source doesn't publish is absent, never filled in. Failures carry a typed reason and a recovery hint; `directory_not_ready` adds `retryAfter` and the download progress

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http us-recreationgov-mcp-server https://us-recreationgov.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add us-recreationgov-mcp-server -- npx -y @cyanheads/us-recreationgov-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "us-recreationgov-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/us-recreationgov-mcp-server"]
    }
  }
}
```

Requires Node.js 24 or later, or Bun 1.4.4 or later. For Docker or a source build, see [Running the server](#running-the-server).

### First run

The package doesn't include the directory, the server's local copy of Recreation.gov's data. On its first start the server downloads about 171 MB from `ridb.recreation.gov` and builds one in your cache folder (`~/Library/Caches`, `$XDG_CACHE_HOME` or `~/.cache`, or `%LOCALAPPDATA%`). It takes about 190 MB of disk, or 380 MB between two exports, and all your sessions share it.

- Until the directory is ready, tools that need it fail with `directory_not_ready`. Booking history for facilities in the packaged data and the `coverage`, `facility_kinds`, `site_types`, and `equipment` topics answer at once; `coverage` shows the build's progress.
- The server also reads Recreation.gov's sitemaps to learn which records have a page. That takes about four minutes, because requests are 10 seconds apart. Until it finishes, a notice says the page list is incomplete.
- After that it checks for changes once a day, and downloads the export again only when it has changed. A server update that changes the directory's layout downloads and builds it again on its first start.

To build or refresh the directory ahead of time:

```sh
npx -y -p @cyanheads/us-recreationgov-mcp-server us-recreationgov-build
```

With `RECREATION_AUTO_BUILD=false` the server never downloads the data itself, and you run this command on your own schedule. If you set `RECREATION_MIRROR_DIR`, set it for both. An export much smaller than the current one is rejected unless you add `--accept-shrink`.

## Configuration

All variables are optional.

| Variable | Description | Default |
|:---|:---|:---|
| `RECREATION_MIRROR_DIR` | Folder that holds the local Recreation.gov directory, shared by every session. | this server's folder in your cache folder |
| `RECREATION_AUTO_BUILD` | Download the directory when it is missing and refresh it daily. On first start the server downloads about 171 MB and stores about 190 MB, or 380 MB between two exports. Set to `false` to run `us-recreationgov-build` yourself. | `true` |
| `RECREATION_CLAMP_LIMITS` | Lower a `limit` above 500 to 500 and say so. Set to `false` to reject it instead. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | Host for the HTTP server. | `127.0.0.1` |
| `MCP_HTTP_PORT` | Port for the HTTP server. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/us-recreationgov-mcp-server.git
  cd us-recreationgov-mcp-server && bun install
  cp .env.example .env   # optional: every setting has a default
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Optional: build the directory before the first start
  bun dist/cli/build-directory.js

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:

  ```sh
  bun run devcheck   # Lints, formats, type-checks, and more
  bun run test       # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 -v recreation-data:/usr/src/app/.mirror ghcr.io/cyanheads/us-recreationgov-mcp-server:latest
```

The volume keeps the directory across containers. The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/us-recreationgov-mcp-server`. To build locally, `docker build -t us-recreationgov-mcp-server .`; OpenTelemetry peer dependencies are installed by default, and `--build-arg OTEL_ENABLED=false` omits them.

To run it over stdio from an MCP client, fill the volume first, because a build started inside a `--rm` container ends with the container:

```sh
docker run --rm -v recreation-data:/usr/src/app/.mirror ghcr.io/cyanheads/us-recreationgov-mcp-server:latest bun dist/cli/build-directory.js
```

Then use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "-v", "recreation-data:/usr/src/app/.mirror", "ghcr.io/cyanheads/us-recreationgov-mcp-server:latest"]`.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point. Opens the directory and starts the refresh schedule. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`), with shared schemas and rendering. |
| `src/services/directory` | Downloads, parses, builds, publishes, and opens the local directory; reads the sitemaps. |
| `src/services/query` | SQL and filtering behind each tool, including the fit rule. |
| `src/services/history` | Reads the packaged booking history. |
| `src/cli` | The `us-recreationgov-build` command. |
| `src/config` | Server-specific environment variables, validated with Zod. |
| `assets/` | Packaged booking history and state boundaries. |
| `scripts/` | Build and maintenance scripts, including the two that regenerate `assets/`. |
| `skills/` | The published `us-recreationgov-guide` agent skill, served over MCP and shipped in the package, the `.mcpb` bundle, and the Docker image. |
| `tests/` | Unit and integration tests. |

[`docs/design.md`](https://github.com/cyanheads/us-recreationgov-mcp-server/blob/main/docs/design.md) records the data rules, the full fit rule among them, and the reasons behind them.

## Development guide

See [`CLAUDE.md`/`AGENTS.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging
- Register new tools in `src/mcp-server/tools/definitions/index.ts`
- A value the source doesn't publish stays absent; never fill it in
- Rows from the reservation files never enter the repo

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

Recreation.gov data is a US government work. Your server downloads the export itself, under the terms on its [download page](https://ridb.recreation.gov/download). The state boundaries come from the US Census Bureau and are public domain.
