<div align="center">
  <h1>@cyanheads/us-recreationgov-mcp-server</h1>
  <p><b>Find US federal campsites that fit your tent or RV, look up permits, tours, and timed entry, and check past booking lead times and lottery demand, using Recreation.gov data via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.4-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/us-recreationgov-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/us-recreationgov-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/us-recreationgov-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

Campgrounds, permits, and tours on US federal land, from [Recreation.gov](https://www.recreation.gov). Find a campsite that fits your trailer and has the hookups you need, the permit for a hike, or a tour with few steps, and see how far ahead people booked. No API key needed.

It can't show whether a date is open, and it can't book. Results link to the Recreation.gov page where you can check.

### Tools

| Tool | Description |
|:---|:---|
| `recreation_find_campgrounds` | Find campgrounds, cabins, lookouts, yurts, and group sites by place and by what their individual sites offer |
| `recreation_find_campsites` | List sites in up to 10 campgrounds, find a site by label or ID, and check limits and rig fit |
| `recreation_find_facilities` | Find permits, timed entry, tour desks, day passes, tree permits, visitor centers, trailheads, and other places |
| `recreation_get_facilities` | Read full records: description, directions, fees, contacts, links, and a summary of sites |
| `recreation_find_permit_entries` | List the entry points, trailheads, zones, and launch segments under a permit |
| `recreation_find_tours` | Find ticketed tours by duration, effort, tour distance, and number of steps |
| `recreation_find_areas` | Find national forests, parks, refuges, BLM districts, and lake projects, with counts of what each contains |
| `recreation_get_booking_history` | Compare past booking lead times by facility or tour, estimate historical campsite rates, and look up lottery demand |
| `recreation_list_reference` | Look up activities, agencies, site types, and other accepted values, and see how current the data is |

Ships the [`us-recreationgov-guide`](./skills/us-recreationgov-guide/SKILL.md) agent skill (`skill://us-recreationgov-guide/SKILL.md`): how to read an unknown fit or an empty search, and worked sequences for rigs, permits, and low-step tours.

## Capability reference

The finders share these inputs; each entry says which it takes:

- `query` matches all search terms. In place searches, try abbreviations such as `NRA`, `NM`, `Natl`, `TH` or `TR`. Check the notice for another spelling even when there are results. A state name or trailing uppercase code can match a record’s location as well as its text. `NM` can also mean National Monument. In longer queries `IN` is a stop word. Use `state` to restrict the results to one state
- The campground and facility finders also search distinctive site and loop names and amenities recorded at individual sites. A search for `accessible` can find “accessible by boat”. Check the accessibility filter and the site or tour details before relying on it
- `near`: `latitude`, `longitude`, and `radius_miles` (default 50). The server doesn't geocode, so look up a place's coordinates first
- `state` and `agency` take a name or a code. Get `area_id` from `recreation_find_areas`
- `activity` takes an exact ID or a full name. Names ignore case, punctuation and spacing. For example, `Star Gazing` and `Stargazing` find the same places. When several IDs match, `applied_filters.activity_ids` lists them
- `include_unlisted`: also return reservable records without a Recreation.gov page, which are otherwise only counted in `hidden_unlisted`. Most are retired, but timed entry can lose its page out of season
- `limit` (default 25, at most 500) and `offset`: pass the returned `next_offset` to continue

Each ID list has its own limit. Send the remaining IDs in another call. They come back in `unread_facility_ids`, `unread_area_ids`, `unread_campsite_ids`, `unread_entry_ids` or `unread_tour_ids`.

### `recreation_find_campgrounds` <sub>tool</sub>

- All the shared inputs, plus `reservable` and the site filters below. `order: most_booked` puts the campgrounds with the most bookings first, which doesn't say how full they were
- A hit for `dump station` means the campground text or a site record mentions it. Check the individual site's attributes. The site that matched your rig may be different
- `rig`: a `type` (`tent`, `van`, `truck_camper`, `popup`, `trailer`, `fifth_wheel`, `motorhome`) and its `length_ft`, required for all but `tent`. For a towed rig that is the trailer alone; add `combined_length_ft` to require that everything fits hitched
- `hookups` (`electric`, `water`, `sewer`; all listed are required), `min_amps` (15, 20, 30, 50), `pets_allowed`, `accessible`, and `usage` (`overnight` by default, `day`, `any`)
- `party_size` checks both occupancy limits. A site needs a stated maximum that fits the group and a minimum no higher than the group size, if one is published. `min_people` checks maximum capacity alone. Both filters apply when supplied together
- `site_types` such as `cabin`, `lookout`, or `boat_in`; `driveway_entry` such as `pull_through`; `water_proximity` such as `lakefront`, which few sites state
- Each campground counts its `matching_sites` and, with a rig, its `unknown_fit_sites`. `include_unknown_fit: true` adds campgrounds where no site is a confirmed fit but some might be
- Electric sites for a 30 ft trailer within 50 miles of Knoxville: `{ "near": { "latitude": 35.96, "longitude": -83.92 }, "rig": { "type": "trailer", "length_ft": 30 }, "hookups": ["electric"] }`

---

### `recreation_find_campsites` <sub>tool</sub>

- Up to 10 `facility_ids`, or up to 500 `campsite_ids` to check single sites; at least one is required. Also takes `rig` and the other site filters above (`usage` defaults to `any`), `query`, `loop`, `limit`, and `offset`
- `query` matches whole words in the site name and loop. `site 12` finds `012`, while `A12` finds `A-012` or `A 12`. `Loop A 005` finds site `005` in loop A. Use `loop` for a whole loop name. For a named cabin, find the parent first, then try `{ "facility_ids": ["234629"], "query": "North Frazer" }`
- With a rig, `fit` is `yes`, `no`, or `unknown`, and `fit_basis` names the number or rule that decided. `unknown` means the published numbers don't settle it, and it never counts as a match
- `fits` picks the verdicts to return: `yes` and `unknown` by default, all three with `campsite_ids`
- A tent longer than both stated sides of its pad gets `unknown` where it would otherwise fit. Ask the campground whether you can pitch off the pad
- Site rows include `required_min_people` and `max_people` when published
- Fit covers the site's own numbers. Road limits, low bridges, and campground-wide rules appear only in the text from `recreation_get_facilities`, if at all, so confirm with the campground before towing there
- Returns length limits, driveway, overhead clearance, hookups, amps, and `booking_url`. `include` adds every raw attribute (`attributes`) or the full list of allowed `equipment`

---

### `recreation_find_facilities` <sub>tool</sub>

- All the shared inputs, `order: most_booked`, and `kinds`: `campground`, `permit`, `timed_entry`, `ticket`, `day_pass`, `tree_permit`, `venue`, `visitor_center`, `other`
- Some permits are filed as `campground`, `ticket`, or `timed_entry`, so search again without `kinds` if one is missing. Trailheads, picnic areas, and boat ramps are `other`; find them by name
- Search by a permit zone such as `Red Cones` to find the parent facility. If a trail name misses, search its surrounding park or forest too
- Vehicle permits missing from the export can appear under `permit` with `raw_type: "Vehicle Permit"` from the reservation archive. Check the booking page for current rules
- Returns `kind`, location, `booking_url`, `entry_count`, `tour_count`, and `bookings_fy`, the bookings in fiscal year 2025. `tour_count` counts recorded tours, including unlisted ones

---

### `recreation_get_facilities` <sub>tool</sub>

- `facility_ids` (1 to 50, required). `sections` picks from `description`, `directions`, `fees`, `accessibility`, `contact`, `activities`, `links`, and `sites`; all by default, which can run to several thousand words a record
- Fees are the agency's own text and can be out of date. The `links` section includes the agency map when published
- Unknown IDs come back in `not_found`. An email address on a personal mail provider is withheld (`email_withheld`)

---

### `recreation_find_permit_entries` <sub>tool</sub>

- Supply at least one of `facility_ids` (up to 10), `entry_ids` (up to 500), `query` or `state`. The filters intersect. Search by zone name or entry code, then use `entry_ids` to read selected records. Also takes `include_unlisted`, `limit` and `offset`
- Returns each entry's type, zone, district, town, rules, directions, and parking
- Most permits publish no entries. `per_facility` gives `entries_published` and the `booking_url` for each requested facility ID
- `sections: ["basics"]` leaves out the long texts

---

### `recreation_find_tours` <sub>tool</sub>

- The shared inputs except `agency` and `activity`, plus `facility_ids` (up to 10), `tour_ids` (up to 500), `tour_type`, `effort` (`easy`, `moderate`, `strenuous`), `max_minutes`, `max_distance_miles`, `max_steps`, and `accessible`
- Use `tour_ids` to revisit a shortlist with the other filters still applied. `max_distance_miles` limits tour distance, including travel by boat or vehicle. Read the `description` and `accessibility` sections for walking requirements
- Many tours don't record every trait. Those left out for that reason are counted in `left_out_unrecorded`
- A tour can have a page without a RIDB record. With IDs or a place, `tours_without_details` lists these pages separately, even when their traits are unknown. They do not count toward `total` and repeat on every page. With neither scope, the notice gives a count
- A tour marked accessible passes `max_steps` even without a step count, and the notice names it
- `sections: ["basics"]` leaves out the long texts
- Cave tours in Kentucky with at most 50 steps: `{ "query": "cave", "state": "KY", "max_steps": 50 }`

---

### `recreation_find_areas` <sub>tool</sub>

- The shared inputs except `area_id` and `include_unlisted`, plus up to 50 `area_ids` to read known areas
- `near` measures to an area's center point, so a large forest can begin much closer
- Returns `facility_counts` by kind. `include` adds `description`, `contact`, `activities`, or `links`. Links include published map addresses
- With `description`, `last_updated` gives the RIDB record date when available. Bulk updates can change that date without a fee review

---

### `recreation_get_booking_history` <sub>tool</sub>

- `facility_ids` (1 to 10, required) and `arrival_months` (1 to 12). Lottery dates come in `order` of `date` (default), `most`, or `fewest` applications, paged with `limit` and `offset`
- Covers fiscal year 2025: arrivals from October 2024 to September 2025
- Per arrival month: bookings, how many days ahead they were made (percentiles), and the busiest booking days. A month with under 10 bookings gives only the count
- For June at Mammoth Cave, try `{ "facility_ids": ["234640"], "arrival_months": [6], "by_tour": true }`. Match `facility_id` and `tour_id` in the top-level `tours` list. The bookings are already in the facility totals, which can also include bookings without a specific ticket product. A historical ID may have no current record or page
- `nightly_rates` estimates the nightly and fixed per-stay amounts in US dollars before tax by site type. These use the most common totals for one-, two- and three-night stays across the fiscal year, regardless of `arrival_months`. A fixed amount can combine several charges. Check the booking page for current and seasonal prices
- Per lottery: applications by month and first-choice date, the days people applied, and `permits_issued`, which includes walk-ups and rebooked cancellations and so doesn't give the odds of winning
- A lottery month or early-access draw with fewer than 10 applications omits `first_applied` and `last_applied`. The application count stays visible
- `dates_without_applications` lists the days of each month that nobody put first. The source doesn't say whether they were offered
- `early_access_lotteries` are draws for an early time to book. Winning one grants no permit or site
- How far ahead July stays at Yosemite's Upper Pines were booked: `{ "facility_ids": ["232447"], "arrival_months": [7] }`
- The least requested June and September dates in Washington's Enchantments lottery: `{ "facility_ids": ["233273"], "arrival_months": [6, 9], "order": "fewest" }`

---

### `recreation_list_reference` <sub>tool</sub>

- `topic` (required) is `activities`, `agencies`, `facility_kinds`, `site_types`, `equipment`, `attributes`, or `coverage`. `filter` matches words in any order across names, IDs and aliases. Activity labels ignore case, punctuation and spacing. `limit` defaults to 100
- `attributes` lists what is recorded about campsites and which site filter reads each
- `coverage` reports data dates, counts, gaps, and the progress of a download

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Recreation.gov-specific:

- About 15,500 facilities and 120,000 overnight campsites run by the Forest Service, Army Corps of Engineers, National Park Service, BLM, Fish and Wildlife Service, and other agencies
- No current prices, closures, fire restrictions, or alerts
- Searches run on a local SQLite copy of RIDB, the public database behind Recreation.gov, so no tool call waits on the site or uses up a rate limit
- Daily refreshes keep serving the previous copy. A directory schema change requires a fresh build on first start
- Agencies type lengths, amps, and yes/no values by hand. The server parses them, and one it can't read counts as not stated
- Booking history ships as aggregates and facility metadata, without individual bookings

Agent-friendly output:

- Provenance: every response credits the source, and answers from the local copy carry `data_as_of`, with a notice once it is more than 7 days old. The finders echo `applied_filters`
- Counted gaps: sites that match otherwise but don't state their amps, hookups, or pet rule are left out, and the notice says how many
- Empty searches suggest a filter to change or a spelling to try when one helps. Individual word counts cover the full index, including hidden records and all campground usages. Spelling suggestions say when a count leaves out your filters
- A value the source doesn't publish is absent, never filled in. Failures carry a typed `reason` and a recovery hint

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

Running it locally needs Node.js 24 or later, or Bun 1.5.0 or later, and downloads about 171 MB on the [first run](#first-run). For Docker or a source build, see [Running the server](#running-the-server).

### First run

On its first start a local server downloads Recreation.gov's data from `ridb.recreation.gov` in the background and builds its own copy, called the directory, in your cache folder. All your sessions share it. It takes about 190 MB of disk, or 380 MB while the previous copy is kept after a refresh.

Upgrading from 0.1.4 or earlier starts a new directory build for the search index, maps and vehicle permits. If automatic builds are off, run `us-recreationgov-build` before querying the directory.

- Until the directory is ready, tools that need it fail with `directory_not_ready`, which says how long to wait. `recreation_list_reference` with topic `coverage` shows the progress, and booking history already works for places with bookings on record.
- Learning which records have a Recreation.gov page takes about four minutes, because requests are 10 seconds apart. Until then a notice says the page list is incomplete.
- After that the server checks once a day and downloads the data again if it has changed. The export is published daily, so that can mean 171 MB a day.

To build or refresh the directory yourself:

```sh
npx -y -p @cyanheads/us-recreationgov-mcp-server us-recreationgov-build
```

Set `RECREATION_AUTO_BUILD=false` to have the server never download the data, and run this command on your own schedule. If you set `RECREATION_MIRROR_DIR`, set it for both.

## Configuration

All variables are optional.

| Variable | Description | Default |
|:---|:---|:---|
| `RECREATION_MIRROR_DIR` | Folder that holds the local Recreation.gov directory. The cache folder is `~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux, and `%LOCALAPPDATA%` on Windows. | `us-recreationgov-mcp-server` in your cache folder |
| `RECREATION_AUTO_BUILD` | Download the directory when it is missing and refresh it daily. Set to `false` to run `us-recreationgov-build` yourself. See [First run](#first-run). | `true` |
| `RECREATION_CLAMP_LIMITS` | Lower a `limit` above 500 to 500, read only the first IDs of a list that is too long, and say so. Set to `false` to reject both instead. | `true` |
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

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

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

Data Source: [Recreation.gov](https://www.recreation.gov). The data is a US government work; a local server downloads it under the terms on the [download page](https://ridb.recreation.gov/download). State boundaries come from the US Census Bureau and are public domain.

This project is not affiliated with or endorsed by Recreation.gov or RIDB.
