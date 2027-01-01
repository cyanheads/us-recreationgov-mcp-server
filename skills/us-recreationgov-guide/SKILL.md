---
name: us-recreationgov-guide
description: Gates and identifier chains for the recreation_* tools over the Recreation.gov directory. Covers fitting a rig to a campsite, reading an unknown fit, finding a hike's or river's permit and its lottery demand, choosing a low-step tour, and what an empty search proves. Use before saying a site fits, a place needs no permit, a lottery has given odds, or a tour is step-free.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.4"
---

## Scope

The tools answer what exists and how it was booked in one past fiscal year, which can be more than a year back. They can't say whether a date is open, what a night costs now, or whether a road, trail, or campground is closed. Before someone travels, check elsewhere for closures and alerts, fire restrictions, river flow, and weather, and send them to `booking_url` for dates and fees.

Fees and seasons do appear inside descriptions. They are the agency's text and can be years old, so quote them as published, never as current.

For a past stay, use `nightly_rates` for the same site type. The estimate covers the whole fiscal year before tax, even if you select a single month. The fixed portion can combine charges. A missing estimate tells you nothing about whether the stay was free.

## Identifiers

| ID | Comes from | Goes to |
|:---|:-----------|:--------|
| `facility_id` | `recreation_find_campgrounds`, `recreation_find_facilities` | every tool that takes `facility_ids` |
| `campsite_id` | `recreation_find_campsites` | `campsite_ids` of `recreation_find_campsites`, to check one site again |
| `area_id` | `recreation_find_areas`, or `area` on a facility row | the campground, facility, and tour finders |
| `tour_id` | `recreation_find_tours` or historical products from `recreation_get_booking_history` | `tour_ids` of `recreation_find_tours`. Use the desk's `facility_id` for booking history |
| `entry_id` | `recreation_find_permit_entries` | `entry_ids` of `recreation_find_permit_entries`. Use the permit's `facility_id` for booking history |

- Campgrounds, permits, ticket desks, and day passes share one facility ID space, so an ID alone doesn't say what it is. Read `kind`.
- One place often has several permits. A lottery run in advance, a daily lottery, and each season can be separate facilities with separate history. Read every match before picking one.
- Some permits are filed under another kind: individual backcountry sites as `campground`, and some day-use and vehicle permits as `ticket` or `timed_entry`, with their trailheads as tours. If a permit is missing under kind `permit`, search again without `kinds`.

## Gates

**Before a rig search,** ask how long the rig is, and whether it has to fit with the tow vehicle attached. A trailer's own length and its hitched length give different answers.

**Never report `unknown` as fitting.** Read `fit_basis`. For a trailer, confirm the longest unit the site takes and whether that includes the truck. A `yes` without a combined length covers the trailer alone. For a tent longer than the published pad, confirm the dimensions and ask whether pitching off the pad is allowed.

**Use `party_size` for the actual group.** A site with capacity for 30 can require at least 15 people. A `min_people` search for six would still return it. Check `required_min_people` when comparing sites.

**An empty amp, hookup, driveway, or water search can mean silent data.** Many electric sites publish no amperage, many don't say whether they have water, and few say they are on a lake, river, or ocean. Read the notice, which counts the sites left out for that reason, before saying a campground has none.

**Before saying a place has no permit, timed entry, or tour,** search the surrounding park, forest, or wilderness by name too. A permit may cover a trail without naming it. Try the zone name on both the facility and permit entry finders. Read `hidden_unlisted` since a seasonal listing can lose its page out of season. If a full designation finds nothing, retry the suggested spelling with the same filters. Individual word counts can include hidden records. An empty search cannot establish that no permit is required.

**A zero `tour_count` can still mean there are tours.** Look up the facility in `recreation_find_tours` and check `tours_without_details`. These pages have no recorded traits. Read the page before drawing any conclusion about steps or wheelchair access.

**Never turn applications per permit into odds.** Permits issued include walk-ups and rebooked cancellations, and one application can name several dates. The ratio compares months or permits with each other, and that is all.

**Present the lottery window as that fiscal year's.** The dates are when people applied then, in UTC, so a deadline can read a day late. Below 10 applications in a month or early-access draw, the history withholds `first_applied` and `last_applied`. Check the booking page for the current window. A draw under `early_access_lotteries` gives a time to book: apply in the draw's window, then book in the slot. Winning guarantees no permit or site.

**An absent value is not a zero.** A tour without `steps` may have hundreds. A month without `permits_issued` has no permit rows in the source. `accessible: false` means not marked.

## Workflows

### Rig to site to how early it fills

1. Get coordinates for the place, then search campgrounds with the rig, group size and hookups. If nothing matches, check which filter the notice suggests relaxing and how many matches that would restore.
2. List the sites at the best one or two with the same filters, and `usage: overnight`, since `recreation_find_campsites` lists day-use sites too. Compare `driveway_ft` with the hitched length, and give the loop and site names.
3. Read booking history for those campgrounds and the arrival month. `lead_days.p50` is how far ahead half had booked. When `busiest_booking_dates` cluster on one or two days about the same distance before the month, bookings probably opened then, and the sites went to people who were ready that day.
   To look up one cabin or numbered site, pass the parent ID and the name or label as `query` to `recreation_find_campsites`. A match for an amenity on the campground can come from another site. Check the individual site’s attributes.
4. Read the campground's description for limits no site record carries: road length limits, low bridges, grades.

### Hike or river to permit to demand

1. Search for the trail, peak, or river and separately for its surrounding park, forest, or wilderness. Try each with kind `permit`, then without `kinds`. Overnight and day use can be separate permits filed under different kinds. Include the lottery and non-lottery versions.
2. List its entry points. Most permits publish none, so look for them on the permit's own page; some have none there either. For a permit filed as a ticket, `recreation_find_tours` lists its trailheads.
3. Read booking history for each permit. Compare months by applications against permits issued. For quieter dates inside the chosen month, read `dates_without_applications` in its row, then the lottery dates in order of fewest applications. The first list holds dates nobody put first, and the source doesn't say whether they were offered, so have the person check them on the booking page.
4. If it has `early_access_lotteries`, plan for two dates: applying in the draw's window, then booking from `booking_from` on, at the time a winner is given. Anyone else books once booking opens to everyone.
5. With neither kind of lottery on record, the lead days say how early to be ready. The booking page has the current rules.

### Tour for someone who can't manage many steps

1. Search tours by place with a step limit. Tours marked accessible come back even without a step count. A row without `steps` has none on record; it didn't pass the limit. Tour mileage may include travel by boat or vehicle. Check the walking requirements separately.
2. Read `accessibility_text`, `important_information`, and `description` for each before recommending it; a search narrowed to the basics leaves all three out. A recorded count can leave out optional stairs, and an accessible tour can require a companion or a vehicle to reach the entrance.
3. If the step limit leaves little, search once more without it and read the texts of the easy tours, since many record no count.
4. Read booking history for the tour's `facility_id` with `by_tour` set to true. Match both `facility_id` and `tour_id` in the separate `tours` list. A desk’s median can be weeks off for one tour. The product ID is historical and may no longer have a matching page.
