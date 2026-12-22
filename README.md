<div align="center">
<h1>@cyanheads/us-recreationgov-mcp-server</h1>
  <p><b>Find US federal campsites your rig fits, plus permits, tours, timed entry, and day passes, and see how early people booked last year, from Recreation.gov's RIDB via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/us-recreationgov-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/%40cyanheads%2Fus-recreationgov-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/us-recreationgov-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/us-recreationgov-mcp-server/releases/latest/download/us-recreationgov-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22us-recreationgov-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fus-recreationgov-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

The directory behind [Recreation.gov](https://www.recreation.gov): campgrounds, cabins, lookouts, permits, tours, and timed entry run by the Forest Service, Army Corps of Engineers, National Park Service, BLM, and other federal agencies. It answers questions such as:

- Which sites near here fit a 38 ft fifth wheel with 50-amp service?
- Which permit does this hike need, and how many people applied for each date last year?
- Which cave tours have 50 steps or fewer?
- How many days ahead did people book this campground for July?

It does not show live availability and cannot book anything. It has no current prices, closures, fire restrictions, or alerts. Results link to the Recreation.gov page, when there is one, where a person checks dates.

The server keeps its own copy of the data, built from Recreation.gov's daily export on [first run](#first-run). No API key is needed.

Data Source: [Recreation.gov](https://www.recreation.gov). This project is not affiliated with or endorsed by Recreation.gov or the Recreation Information Database (RIDB).

### Tools

| Tool | Description |
|:---|:---|
| `recreation_find_campgrounds` | Find campgrounds, cabins, lookouts, yurts, and group sites by place and by what their individual sites offer |
| `recreation_find_campsites` | List the individual sites in up to 10 campgrounds, with each site's limits and why it fits or doesn't |
| `recreation_find_facilities` | Find permits, timed entry, tour desks, day passes, tree permits, visitor centers, trailheads, and other places |
| `recreation_get_facilities` | Read full facility records: description, directions, fees, contacts, links, site summary |
| `recreation_find_permit_entries` | List the entry points, trailheads, zones, and launch segments under a permit |
| `recreation_find_tours` | Find ticketed tours by length, effort, walking distance, and number of steps |
| `recreation_find_areas` | Find national forests, parks, districts, refuges, and lake projects |
| `recreation_get_booking_history` | Read how a facility was booked in one past fiscal year: lead times and lottery demand |
| `recreation_list_reference` | Decode activities, agencies, kinds, site types, equipment, and attributes, and report coverage and build progress |

The [Recreation.gov guide](skills/us-recreationgov-guide/SKILL.md) covers where each ID comes from, how to read an unknown fit or an empty search, and worked sequences for rigs, permits, and low-step tours. It ships with plugin, npm, Docker, and MCPB installs and is served over MCP as `skill://us-recreationgov-guide/SKILL.md`.

## Will my rig fit?

With `rig`, each site gets one of three verdicts, and `fit_basis` states the number or rule that decided it.

| `fit` | Meaning |
|:---|:---|
| `yes` | The site's published limits admit the rig, or for a tent, its type or equipment list does. |
| `no` | The site's type, its equipment list, or a published limit rules the rig out. |
| `unknown` | The published data doesn't settle it: a limit is missing, or the numbers disagree. It is never a match. |

- For a trailer, fifth wheel, or pop-up, `rig.length_ft` is the towed unit alone. A `yes` then doesn't promise room for the tow vehicle. Pass `rig.combined_length_ft` to require that everything fits hitched.
- Agencies often publish too little to decide. For a given rig other than a tent, 14–25% of overnight sites are `unknown`, and 31–42% with a combined length (measured on the 2026-12-21 export).
- Only the site's own numbers are compared. Road length limits, low bridges, grades, slide-outs, and campground-wide rules are not.
- **Confirm with the campground before towing there**, above all for an `unknown`: ask the longest trailer the site takes, and whether that limit counts the truck.

## Examples

A 38 ft fifth wheel within 60 miles of Flagstaff. `recreation_find_campgrounds`:

```json
{ "near": { "latitude": 35.1983, "longitude": -111.6513, "radius_miles": 60 },
  "rig": { "type": "fifth_wheel", "length_ft": 38 }, "limit": 2 }
```

Output, trimmed to the first campground and part of the notice:

```text
## Campgrounds

**Shown:** 2 · **Total:** 11 · **Next offset:** 2
**Hidden as unlisted:** 0 · **Campgrounds with only unknown fit:** 7

### PINEGROVE

**Facility ID:** 232147 · **Agency:** FS · **Area:** Coconino National Forest Recreation (1092) · **States:** AZ · **State source:** coordinates
**Distance (miles):** 15.8 · **Latitude:** 35.03 · **Longitude:** -111.463333
**Reservable:** yes · **Listed:** yes · **Booking page:** [https://www.recreation.gov/camping/campgrounds/232147](<https://www.recreation.gov/camping/campgrounds/232147>) · **Bookings in the fiscal year:** 1512
**Sites:** 46 · **Matching:** 44 · **Unknown fit:** 0 · **By type:** standard 46 · **Electric:** 0 · **Longest matching limit (ft):** 42

…

**Bookings are for fiscal year:** 2025
**Sorted by:** `distance`
Data Source: Recreation.gov, https://www.recreation.gov
**Directory as of:** `2026-12-21`
**Notice:** 7 more campgrounds have sites whose fit RIDB doesn't settle. Repeat with include_unknown_fit: true to see them. Matches are for the trailer alone. Compare driveway_ft in recreation_find_campsites, or pass rig.combined_length_ft. …
```

How early Upper Pines in Yosemite was booked for July. `recreation_get_booking_history`:

```json
{ "facility_ids": ["232447"], "arrival_months": [7] }
```

Output, trimmed:

```text
**Fiscal year:** 2025 · **Arrivals from:** 2024-10-01 · **Arrivals to:** 2025-09-30

### Upper Pines Campground

| Type | Month | Bookings | Lead days p10 | p25 | p50 | p75 | p90 | Median nights | Busiest booking days (bookings) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CAMPING | 2025-07 | 5500 | 2 | 7 | 57 | 92 | 104 | 1 | 2025-05-15 (1741), 2025-04-15 (849), 2025-03-24 (639) |
```

## Capability reference

Every tool is read-only and answers from the local copy. The find tools and the reference list take `limit` (default 25, or 100 for the reference list; a value above 500 is lowered to 500 with a notice) and `offset`, and return `total` and `next_offset`. Records that are reservable but have no Recreation.gov page are left out of the campground, facility, permit-entry, and tour finders, counted in `hidden_unlisted`, and returned with `include_unlisted: true`; some are seasonal timed entry. An empty campground, facility, permit-entry, tour, or area search says which filter to change.

### `recreation_find_campgrounds` <sub>tool</sub>

- Filters: `query`, `near` (`latitude`, `longitude`, `radius_miles` default 50; no geocoding), `state`, `agency`, `area_id`, `activity`, `reservable`, `rig` (`type`: `tent`, `van`, `truck_camper`, `popup`, `trailer`, `fifth_wheel`, `motorhome`; `length_ft` required except for `tent`; `combined_length_ft`), `hookups` (`electric`, `water`, `sewer`, all required), `min_amps` (15, 20, 30, 50), `site_types`, `min_people`, `accessible`, `pets_allowed`, `usage` (`overnight` default, `day`, `any`)
- Each campground carries `site_count`, `matching_sites`, `unknown_fit_sites`, counts by site type, electric and amperage figures, `booking_url`, and `bookings_fy`. `include_unknown_fit` (default `false`) also returns campgrounds with no confirmed site; `unknown_fit_campgrounds` counts them either way
- Errors: `rig_length_missing`, `combined_length_too_short`, `unknown_state`, `unknown_agency`, `unknown_activity`

---

### `recreation_find_campsites` <sub>tool</sub>

- `facility_ids` (1–10, required), the site filters above (`rig`, `hookups`, `min_amps`, `site_types`, `min_people`, `accessible`, `pets_allowed`), plus `loop`, `fits` (default `yes` and `unknown`), and `include` (`attributes`, `equipment`). `usage` defaults to `any`
- Each site carries `fit`, `fit_basis`, length limits, driveway, clearance, hookups, amps, capacity, `accessible` (with `accessible_basis`; `flag_only` needs confirming), and `booking_url`. `per_facility` reports `found`, `site_count`, `matching`, and `unknown_fit` for each ID

---

### `recreation_find_facilities` <sub>tool</sub>

- Filters: `query`, `kinds` (`campground`, `permit`, `timed_entry`, `ticket`, `day_pass`, `tree_permit`, `venue`, `visitor_center`, `other`), `near`, `state`, `agency`, `area_id`, `activity`
- Returns `kind`, location, `entry_count`, `tour_count`, `booking_url`, and `bookings_fy`
- Some permits are filed as `campground`, `ticket`, or `timed_entry`; search again without `kinds` if one is missing. Trailheads, picnic areas, and boat ramps are `other`

---

### `recreation_get_facilities` <sub>tool</sub>

- `facility_ids` (1–50, required); `sections` (`description`, `directions`, `fees`, `accessibility`, `contact`, `activities`, `links`, `sites`), all by default
- Fees are the agency's own text and can be out of date. Email addresses on personal mail providers are withheld (`email_withheld`). IDs no facility has come back in `not_found`, with a notice saying what else the ID names

---

### `recreation_find_permit_entries` <sub>tool</sub>

- `facility_ids` (up to 10), `query`, or `state`; at least one is required (`scope_missing`)
- Returns each entry's type, zone, district, town, rules, directions, and parking. Most permits publish no entries; `per_facility` says so and links the permit's page

---

### `recreation_find_tours` <sub>tool</sub>

- Filters: `query`, `near`, `state`, `area_id`, `facility_ids` (up to 10), `tour_type`, `effort` (`easy`, `moderate`, `strenuous`), `max_minutes`, `max_distance_miles`, `max_steps`, `accessible`
- Returns duration, effort, distance, steps, and the tour's text. Many tours don't record every trait: those left out for that reason are counted in `left_out_unrecorded`. A tour marked accessible passes `max_steps` even with no step count, and the notice names it

---

### `recreation_find_areas` <sub>tool</sub>

- Filters: `query`, `area_ids` (up to 50), `near` (measured to the area's centre point), `state`, `agency`, `activity`; `include` (`description`, `contact`, `activities`, `links`)
- Returns `facility_counts` by kind. Pass an `area_id` to the campground, facility, or tour finder

---

### `recreation_get_booking_history` <sub>tool</sub>

- `facility_ids` (1–10, required), `arrival_months` (1–12), `order` for lottery dates (`date` default, `most`, `fewest`), `limit` (default 25) and `offset` over lottery dates
- Returns bookings by arrival month with lead-day percentiles and busiest booking days, lottery applications by month and first-choice date with permits issued, and early-access draws. It covers one federal fiscal year (`fiscal_year`; the packaged data is 2025, October 2024 to September 2025)
- A past record, not current dates or odds: permits issued include walk-ups and rebooked cancellations. Months with under 10 bookings give the count alone. It answers during the first build for facilities in the packaged history

---

### `recreation_list_reference` <sub>tool</sub>

- `topic` (required): `activities`, `agencies`, `facility_kinds`, `site_types`, `equipment`, `attributes`, `coverage`; `filter` by words in the name; `limit` defaults to 100
- `coverage` reports data dates, counts, gaps, and build progress. It, `facility_kinds`, `site_types`, and `equipment` answer during the first build

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Recreation.gov-specific:

- Queries run against a local SQLite + FTS5 copy of the RIDB daily export, with no API key or rate limit
- Hand-typed lengths, amps, and yes/no values are parsed; anything that can't be read counts as not stated
- States come from coordinates against Census Bureau boundaries, then from addresses
- One fiscal year of booking history is packaged, as counts, percentiles, and dates only
- A new export is built beside the old one and swapped in, so tools keep answering during a refresh

Agent-friendly output:

- Every response credits the source; answers from the local copy carry `data_as_of`, and a notice when it is more than 7 days old
- `applied_filters` and `sorted_by` echo how a search ran
- Unstated values are left absent, never filled in
- Typed error reasons with recovery hints, including `directory_not_ready` with `retryAfter` and download progress

## Getting started

Add it to Claude Code:

```sh
claude mcp add us-recreationgov-mcp-server -- npx -y @cyanheads/us-recreationgov-mcp-server
```

For other clients, add this to the MCP config file (`bunx` works in place of `npx -y`):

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

## First run

The package doesn't include the directory. The first time the server starts, it builds one.

| | |
|:---|:---|
| Download | About 171 MB from `ridb.recreation.gov`, the daily full export |
| Disk | About 190 MB, or 380 MB between two exports |
| Location | `us-recreationgov-mcp-server` inside `~/Library/Caches` (macOS), `$XDG_CACHE_HOME` or `~/.cache` (Linux), or `%LOCALAPPDATA%` (Windows). Set `RECREATION_MIRROR_DIR` to move it |
| Time | The download, which depends on your connection, then loading and indexing |

- Until the directory is ready, tools that need it return `directory_not_ready` with the progress and a `retryAfter`. Booking history for facilities in the packaged data, and the static reference topics, answer at once.
- After the directory is published, the server reads Recreation.gov's sitemaps to learn which records have a page. That takes about four minutes, because requests are 10 seconds apart. Until then a notice says the page list is incomplete.
- All your sessions share one copy. Over stdio, a build keeps running if the client session that started it closes.
- While it runs, and at startup, the server checks for a new export and new page lists when the last check is a day old. It downloads the export again only when it has changed.

### Build it ahead of time

`us-recreationgov-build` builds or refreshes the directory and reads the page lists, then exits:

```sh
npx -y -p @cyanheads/us-recreationgov-mcp-server us-recreationgov-build
# or
bunx -p @cyanheads/us-recreationgov-mcp-server us-recreationgov-build
```

If you set `RECREATION_MIRROR_DIR`, set it the same for the command and the server. With `RECREATION_AUTO_BUILD=false` the server never downloads anything, and you run this command on your own schedule. A new export much smaller than the current one is rejected; `--accept-shrink` accepts it.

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
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<server-package-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### From source

```sh
git clone https://github.com/cyanheads/us-recreationgov-mcp-server.git
cd us-recreationgov-mcp-server
bun install
bun run rebuild

# Optional: build the directory before the first start
bun dist/cli/build-directory.js

bun run start:stdio
# or
bun run start:http
```

Checks and tests:

```sh
bun run devcheck   # Lint, format, typecheck, security
bun run test       # Vitest
bun run lint:mcp   # Validate MCP definitions
```

### Docker

```sh
docker build -t us-recreationgov-mcp-server .

# Build the directory into a volume, once
docker run --rm -v recreation-data:/usr/src/app/.mirror us-recreationgov-mcp-server bun dist/cli/build-directory.js

# Serve Streamable HTTP on http://localhost:3010/mcp
docker run --rm -p 127.0.0.1:3010:3010 -v recreation-data:/usr/src/app/.mirror us-recreationgov-mcp-server
```

The published image is `ghcr.io/cyanheads/us-recreationgov-mcp-server`. It defaults to HTTP transport with stateless sessions and logs to `/var/log/us-recreationgov-mcp-server`. Mount a volume at `/usr/src/app/.mirror` to keep the directory across containers.

For stdio from an MCP client, use `"command": "docker"` with these arguments. Build the volume first: a build started inside a `--rm` container ends with the container.

```json
["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "-v", "recreation-data:/usr/src/app/.mirror", "ghcr.io/cyanheads/us-recreationgov-mcp-server"]
```

OpenTelemetry peer dependencies are installed by default; build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point; opens the directory and starts the refresh schedule. |
| `src/config` | Server-specific environment variables, validated with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and shared schemas and rendering. |
| `src/services/directory` | Download, parse, build, publish, and open the local directory; sitemap sync. |
| `src/services/query` | SQL and filtering behind each tool, including the fit rule. |
| `src/services/history` | The packaged booking history. |
| `src/cli` | `us-recreationgov-build`. |
| `assets` | Packaged booking history and state boundaries. |
| `scripts` | Build and maintenance scripts, including the two that regenerate `assets/`. |
| `skills` | Published guide for agents using the tools. |
| `tests` | Unit and integration tests. |

[`docs/design.md`](https://github.com/cyanheads/us-recreationgov-mcp-server/blob/main/docs/design.md) records the data rules, including the full fit rule, and why they are what they are.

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

Apache-2.0 — see [LICENSE](LICENSE).

Recreation.gov and RIDB data is a US government work. Your server downloads the export itself, under the terms on its [download page](https://ridb.recreation.gov/download). The state boundaries are from the US Census Bureau's cartographic boundary files, also public domain.
