# us-recreationgov-mcp-server - Directory Structure

Generated on: 2027-01-01 05:04:23

```text
us-recreationgov-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── assets/
│   ├── booking-history.json.gz
│   └── us-states.json.gz
├── changelog/
│   ├── 0.1.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── _deterministic-gzip.ts
│   ├── build-booking-history.ts
│   ├── build-changelog.ts
│   ├── build-state-boundaries.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── us-recreationgov-guide/
│       └── SKILL.md
├── src/
│   ├── cli/
│   │   ├── _run-build.ts
│   │   └── build-directory.ts
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _enrichment.ts
│   │           ├── _order.ts
│   │           ├── _page-limit.ts
│   │           ├── _render.ts
│   │           ├── _shared-schemas.ts
│   │           ├── find-areas.tool.ts
│   │           ├── find-campgrounds.tool.ts
│   │           ├── find-campsites.tool.ts
│   │           ├── find-facilities.tool.ts
│   │           ├── find-permit-entries.tool.ts
│   │           ├── find-tours.tool.ts
│   │           ├── get-booking-history.tool.ts
│   │           ├── get-facilities.tool.ts
│   │           ├── index.ts
│   │           └── list-reference.tool.ts
│   ├── services/
│   │   ├── directory/
│   │   │   ├── build-errors.ts
│   │   │   ├── campsite-loader.ts
│   │   │   ├── control-db.ts
│   │   │   ├── csv-parser.ts
│   │   │   ├── current-files.ts
│   │   │   ├── directory-builder.ts
│   │   │   ├── directory-store.ts
│   │   │   ├── export-tables.ts
│   │   │   ├── export-zip.ts
│   │   │   ├── generation.ts
│   │   │   ├── html-entities.ts
│   │   │   ├── html-markdown.ts
│   │   │   ├── http-client.ts
│   │   │   ├── insert.ts
│   │   │   ├── job-runner.ts
│   │   │   ├── listed-index.ts
│   │   │   ├── loader.ts
│   │   │   ├── log.ts
│   │   │   ├── parse-values.ts
│   │   │   ├── read-only-handle.ts
│   │   │   ├── recorded-time.ts
│   │   │   ├── refresh-scheduler.ts
│   │   │   ├── schema.ts
│   │   │   ├── site-attributes.ts
│   │   │   ├── site-columns.ts
│   │   │   ├── site-pairs.ts
│   │   │   ├── site-types.ts
│   │   │   ├── sitemap-sync.ts
│   │   │   ├── state-locator.ts
│   │   │   └── types.ts
│   │   ├── history/
│   │   │   └── booking-history.ts
│   │   └── query/
│   │       ├── area-query.ts
│   │       ├── campground-query.ts
│   │       ├── campsite-query.ts
│   │       ├── entity-details.ts
│   │       ├── facility-fields.ts
│   │       ├── facility-ids.ts
│   │       ├── facility-query.ts
│   │       ├── filters.ts
│   │       ├── finder-page.ts
│   │       ├── fit.ts
│   │       ├── fts-query.ts
│   │       ├── history-query.ts
│   │       ├── page-url.ts
│   │       ├── permit-entry-query.ts
│   │       ├── phrasing.ts
│   │       ├── present.ts
│   │       ├── reference-query.ts
│   │       ├── relevance.ts
│   │       ├── site-filters.ts
│   │       ├── site-label.ts
│   │       ├── spelling.ts
│   │       ├── tour-pages.ts
│   │       ├── tour-query.ts
│   │       └── zero-hit.ts
│   └── index.ts
├── tests/
│   ├── assets/
│   │   └── packaged-assets.test.ts
│   ├── cli/
│   │   ├── build-child.ts
│   │   ├── build-process.test.ts
│   │   ├── loopback-host.ts
│   │   ├── processes.ts
│   │   ├── run-build.test.ts
│   │   ├── server-child.ts
│   │   ├── server-lifetime.test.ts
│   │   └── source-hooks.ts
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── ridb-export/
│   │   │   ├── Activities_API_v1.csv
│   │   │   ├── CampsiteAttributes_API_v1.csv
│   │   │   ├── Campsites_API_v1.csv
│   │   │   ├── EntityActivities_API_v1.csv
│   │   │   ├── Events_API_v1.csv
│   │   │   ├── Facilities_API_v1.csv
│   │   │   ├── FacilityAddresses_API_v1.csv
│   │   │   ├── Links_API_v1.csv
│   │   │   ├── Media_API_v1.csv
│   │   │   ├── MemberTours_API_v1.csv
│   │   │   ├── Organizations_API_v1.csv
│   │   │   ├── OrgEntities_API_v1.csv
│   │   │   ├── PermitEntranceAttributes_API_v1.csv
│   │   │   ├── PermitEntrances_API_v1.csv
│   │   │   ├── PermitEntranceZones_API_v1.csv
│   │   │   ├── PermittedEquipment_API_v1.csv
│   │   │   ├── RecAreaAddresses_API_v1.csv
│   │   │   ├── RecAreaFacilities_API_v1.csv
│   │   │   ├── RecAreas_API_v1.csv
│   │   │   ├── TourAttributes_API_v1.csv
│   │   │   └── Tours_API_v1.csv
│   │   ├── build-bench.ts
│   │   ├── export-fixture.ts
│   │   ├── export-host.ts
│   │   ├── lease-contender.ts
│   │   ├── temp-dir.ts
│   │   └── zip-archive.ts
│   ├── fuzz/
│   │   ├── fit.fuzz.test.ts
│   │   └── tools.fuzz.test.ts
│   ├── integration/
│   │   ├── server.int.test.ts
│   │   └── surface.int.test.ts
│   ├── scripts/
│   │   ├── build-booking-history.test.ts
│   │   ├── build-state-boundaries.test.ts
│   │   └── script-tree.ts
│   ├── services/
│   │   ├── directory/
│   │   │   ├── control-db.test.ts
│   │   │   ├── csv-parser.test.ts
│   │   │   ├── current-files.test.ts
│   │   │   ├── directory-builder.test.ts
│   │   │   ├── directory-store.test.ts
│   │   │   ├── export-tables.test.ts
│   │   │   ├── export-zip.test.ts
│   │   │   ├── html-entities.test.ts
│   │   │   ├── html-markdown.test.ts
│   │   │   ├── http-client.test.ts
│   │   │   ├── http-redirects.test.ts
│   │   │   ├── job-runner.test.ts
│   │   │   ├── job-takeover.test.ts
│   │   │   ├── listed-index.test.ts
│   │   │   ├── loader.test.ts
│   │   │   ├── log.test.ts
│   │   │   ├── parse-values.test.ts
│   │   │   ├── read-only-handle.test.ts
│   │   │   ├── refresh-scheduler.test.ts
│   │   │   ├── regex-steps.ts
│   │   │   ├── schema-versions.test.ts
│   │   │   ├── search.test.ts
│   │   │   ├── site-columns.test.ts
│   │   │   ├── site-pairs.test.ts
│   │   │   ├── site-types.test.ts
│   │   │   ├── sitemap-index.xml
│   │   │   ├── sitemap-sync.test.ts
│   │   │   ├── state-locator.test.ts
│   │   │   └── text-cost.test.ts
│   │   ├── history/
│   │   │   └── booking-history.test.ts
│   │   └── query/
│   │       ├── fit-sites/
│   │       │   ├── CampsiteAttributes.csv
│   │       │   ├── Campsites.csv
│   │       │   ├── Facilities.csv
│   │       │   └── PermittedEquipment.csv
│   │       ├── facility-fields.test.ts
│   │       ├── filters.test.ts
│   │       ├── fit-real-sites.test.ts
│   │       ├── fit.test.ts
│   │       ├── fts-query.test.ts
│   │       ├── page-url.test.ts
│   │       ├── phrasing.test.ts
│   │       ├── site-columns.ts
│   │       ├── site-filters.test.ts
│   │       └── zero-hit.test.ts
│   ├── skills/
│   │   └── us-recreationgov-guide.test.ts
│   ├── smoke/
│   │   └── definitions.smoke.test.ts
│   └── tools/
│       ├── more-records/
│       │   ├── CampsiteAttributes.csv
│       │   ├── Campsites.csv
│       │   ├── EntityActivities.csv
│       │   ├── Facilities.csv
│       │   ├── FacilityAddresses.csv
│       │   ├── Links.csv
│       │   ├── OrgEntities.csv
│       │   ├── PermitEntranceAttributes.csv
│       │   ├── PermitEntrances.csv
│       │   ├── RecAreaAddresses.csv
│       │   ├── RecAreaFacilities.csv
│       │   ├── RecAreas.csv
│       │   ├── TourAttributes.csv
│       │   └── Tours.csv
│       ├── activity-names.test.ts
│       ├── booking-links.test.ts
│       ├── clamp-limits.test.ts
│       ├── directory-errors.test.ts
│       ├── directory-states.test.ts
│       ├── enrichment.test.ts
│       ├── find-areas.tool.test.ts
│       ├── find-campgrounds.tool.test.ts
│       ├── find-campsites.tool.test.ts
│       ├── find-facilities.tool.test.ts
│       ├── find-permit-entries.tool.test.ts
│       ├── find-tours.tool.test.ts
│       ├── get-booking-history.tool.test.ts
│       ├── get-facilities.tool.test.ts
│       ├── harness.ts
│       ├── list-reference.tool.test.ts
│       ├── map-links.test.ts
│       ├── more-records.ts
│       ├── render.test.ts
│       ├── search-campsites.test.ts
│       ├── search-order.test.ts
│       ├── search-words.test.ts
│       ├── search-zones.test.ts
│       ├── shared-schemas.test.ts
│       ├── tour-pages.test.ts
│       └── vehicle-permits.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
