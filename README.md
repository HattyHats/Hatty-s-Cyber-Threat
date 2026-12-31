# ThreatSphere 3D — Reported Cyber Incident Tracker

ThreatSphere 3D is an interactive, browser-based globe for exploring **publicly reported cyber incidents**. Select a location or a report to read what its source published, compare related coverage, and inspect source links and timestamps. No simulated attacks are generated. Version 2.7 retains the 18 public-reporting feeds and adds one official regulator disclosure source, an investigation timeline and optional exact-source Hatty’s News navigation. Live Watch, bandwidth-efficient refresh, installable app and representative country land anchors remain. The direct publisher checks and independent Activity and Alerts views remain available.

**[Open ThreatSphere 3D](https://hattyhats.github.io/Hatty-s-Cyber-Threat/)**

## What the data means

- **Public report** means a publisher or public monitor reported the incident. It is not independent verification by ThreatSphere.
- **Unverified ransomware claim** means a public ransomware-claim monitor mirrored an alleged victim listing. Such a claim does not establish that an attack happened or that information was stolen.
- **Official regulator notice** is an entity-submitted record published by the Washington State Attorney General’s Office. A calendar submission day is not an incident date or publication timestamp. The affected-resident count is as filed, not independently verified.
- **Reported at** is the date and time supplied by the source, when usable. Missing or invalid publication times stay unknown; **first seen** is when the tracker first collected the record. Neither is necessarily the incident's start time.
- Globe markers represent approximate affected locations found in source country metadata or inferred conservatively from report wording. Map markers use representative land points in supported affected countries, not a city, infrastructure location, precise address or attacker origin. Place names are source context only. Reports without usable location evidence remain in the feed.
- Each record is a report, not a unique incident or a complete census of attacks. Different publishers may cover the same event, and related reports do not automatically prove each other's claims. The dashboard summarizes the retained archive, not worldwide attack volume.
- The published archive retains up to 700 public-report records plus up to 20 official regulator notices (720 combined). Supported browser-direct report entries are additionally available during the visitor’s session; they are not written back to the published archive. Search and filters operate on the available records. Report time filters and trends exclude unknown publication dates.
- Machine translation, when available, is labeled; original wording remains available. Translation and location inference may be incomplete or wrong. Read the linked source for context.
- The parser uses conservative headline filtering; coverage is necessarily incomplete and a public report may be incorrect or later amended. Connected, stale, degraded and unavailable source states are shown separately.

## Sources

ThreatSphere collects these public feeds directly from their publishers:

| Public source | Category |
| --- | --- |
| [Ransomware.live](https://www.ransomware.live/) victim claims | Unverified claim listings |
| [Ransomware.live](https://ransomware.live/cyberattacks.xml) cyberattack monitor | Public reports |
| [BleepingComputer](https://www.bleepingcomputer.com/) | Cybersecurity news |
| [The Record](https://therecord.media/) | Cybersecurity news |
| [DataBreaches.net](https://databreaches.net/) | Cybersecurity news |
| [CyberScoop](https://cyberscoop.com/) | Cybersecurity news |
| [Dark Reading](https://www.darkreading.com/) | Cybersecurity news |
| [SecurityWeek](https://www.securityweek.com/) | Cybersecurity news |
| [Cybersecurity Dive](https://www.cybersecuritydive.com/) | Cybersecurity news |
| [The Register Security](https://www.theregister.com/security/) | Security news |
| [TechCrunch Security](https://techcrunch.com/category/security/) | Global technology incident reporting |
| [iTnews Australia](https://www.itnews.com.au/rss) | Australian technology and security reporting |
| [The Hacker News](https://thehackernews.com/) | Global cybersecurity reporting |
| [Infosecurity Magazine](https://www.infosecurity-magazine.com/news/) | UK and international cybersecurity |
| [Security NEXT](https://www.security-next.com/) | Japanese security reporting |
| [Computer Weekly IT Security](https://www.computerweekly.com/news/IT-security) | Enterprise and UK security reporting |
| [Ars Technica Security](https://arstechnica.com/security/) | Technology incident reporting |
| [KrebsOnSecurity](https://krebsonsecurity.com/) | Independent security investigations |
| [Washington State Attorney General breach notices](https://data.wa.gov/d/sb4j-ca4h) | Official regulator filings (Cyberattack category only; every six hours) |

The eight new publishers use conservative incident-headline selection and only link to verified publisher article hosts. They retain source headline metadata and dates rather than republishing article descriptions. Publisher text marked AI-generated remains omitted. Japanese reporting is screened for incident language and can use the existing labeled translation workflow; undocumented countries stay unknown. Existing sources are checked at their original 1–3-minute intervals while the collector runs. New feeds use 3–10-minute intervals to respect publication frequency and avoid excessive traffic. A successful feed retrieval can contain zero qualifying new reports.

The Washington AG dataset provides notifying entity, submission day, reported Washington residents affected (when available), and a stable public record ID. Only rows explicitly categorized as Cyberattack are collected. The server checks the bounded 20-row query about every six hours; notices are not counted as newly published attacks, and their source-health freshness window reflects that cadence.

Source status shows the most recent poll attempt and successful response. Public feeds may change, be delayed, or become unavailable. The tracker preserves previously collected records when a feed fails and shows the resulting source state.

## Global Observatory: Activity and Alerts

The **Reports** tab preserves the existing report filters and charts. **Activity** is an independent daily aggregate from [SANS Internet Storm Center / DShield](https://isc.sans.edu/data/), with the provider’s UTC reporting window, last check and last successful refresh. Daily packets reported and distinct IP counts are not confirmed breaches, unique people, or a count of all cyberattacks. No unidentified traffic is plotted as a geographic incident. The feed is queried at most hourly, subject to provider availability and scheduled build delays. Data attribution and license information are shown in the panel.

The **Alerts** tab presents official defensive intelligence from the [CISA Known Exploited Vulnerabilities Catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog). Its aggregate catalog count and publication dates are distinct from incident counts. It links to official guidance and recommends routine protective actions for systems users administer. It attempts catalog refresh about every six hours.

Supplemental source outages retain the last valid dated summaries. Missing values remain unavailable, never fabricated. These additional panels do not change report markers, reported incident counts, or source-health totals.

## Investigation timeline and Hatty’s News

The dossier displays possible related reports in publication-time order, with same-source URL repeats, source-described updates and unverified claims clearly labeled. Calendar-only regulator filings are listed separately. Shared geography or attacker name alone cannot establish a match, and related coverage is not independent corroboration.

For public publisher reports, **Check Hatty’s News coverage** opens Hatty’s News using the exact original article URL and headline. Existing News deep-link logic opens the exact article if it is present, otherwise it shows a clearly labeled shared headline and original-source fallback. No additional background News requests or Netlify functions are introduced. The original evidence link always remains available.

## Install ThreatSphere as an app

On supported versions of Chrome, the site can be installed as a standalone app from the in-site install control or the browser's install menu. The app uses the same public site and data sources as the browser version, with its own home-screen icon and standalone window. Installation is optional and does not require an account. Live reports and source status still require a connection.

## Run a private local preview

Node.js 22–24 is supported (no npm dependencies are required):

```sh
node server.mjs
```

Open **http://127.0.0.1:8090/**. The local server polls the public feeds and serves the same snapshot shape that the published website uses. Network access is needed for feeds and browser-hosted 3D dependencies.

The optional Bun commands `bun run start` and `bun run update` are also defined.

## Validate changes

```sh
npm test
```

The automated tests use non-public synthetic regression fixtures and do not publish or represent sample data as real-world reports.

To generate a local static snapshot from live public sources:

```sh
node scripts/update-data.mjs --output data/snapshot.json
```

The updater merges source-scoped report corrections with the previous snapshot, preserves first-observed timestamps and claim provenance, and writes the snapshot atomically. Invalid prior snapshots or total feed failure with no existing reports stop publication.

## GitHub Pages deployment

The workflow at `.github/workflows/update-site.yml` builds the website and refreshes its snapshot. It runs after a push to the configured main branch, by manual dispatch, or on its scheduled interval. A scheduled run may start late or be interrupted by GitHub; the browser refreshes the latest successfully published snapshot rather than connecting to an instantaneous attack stream.

The static website checks for newer snapshots while visible. The Record also permits direct browser requests to its public feed, so the tracker can check it between snapshot builds while the page is visible. Direct source health is shown separately, and the original source and publication time remain linked; a failed direct fetch does not erase the archive. A direct report appears only when published and accepted by the incident filter; unavailable location data remains unknown. This is a hybrid best-effort update system, not an instantaneous or comprehensive global attack stream. There is no requirement for a hosted relay or always-on user computer.

## Optional Render free-plan trial

The existing GitHub Pages website continues to show its last published archive.
A separate Node web service can collect new publicly reported incidents while it is
running. On Render's free plan the service can sleep after inactivity; the next
visitor may wait for it to start. At startup it attempts to recover the latest public
GitHub Pages archive and independently refresh publisher feeds. Reports published
while sleeping may be missed; no missing data is simulated.

To create the service manually after the update is committed to your repository:
1. In your Render dashboard choose **New → Web Service**, connect the
   `HattyHats/Hatty-s-Cyber-Threat` repository and select its main branch.
2. Choose Node runtime and the **Free** instance type. Set the build command
   to `npm test` (the project has no npm dependencies), start command to
   `node server.mjs`, and health check path to `/api/health`.
3. Set environment variable `HOST=0.0.0.0`. Render supplies `PORT`.
   Select a supported Node version (22–24; project tested on 24).
4. Once the service has a verified HTTPS address, test
   `/api/health` and `/data/snapshot.json` on that address. Do not use an
   invented service hostname or change the GitHub site until the actual endpoint
   responds safely.
5. Enter the verified endpoint with exact `/data/snapshot.json` path in
   `LIVE_COLLECTOR_URL` in `src/config.js`. Publish that configuration via
   your normal GitHub update. Leaving it blank keeps the existing site working.
   The Render service itself can also be opened directly; its website uses
   its own same-origin report endpoint.

For local development only, a loopback preview can use a query parameter
`?collector=http://127.0.0.1:4234/data/snapshot.json`. This override is ignored
on public websites. No cookies or API tokens are sent to the collector.
The visitor-facing archive and browser-direct publisher feed remain independent
when the collector is starting, unavailable or delayed. The collector supports an
optional versioned incremental sync protocol on the existing snapshot endpoint.
After a full initial inventory, a visible browser checks for new or corrected reports,
explicit removals and current source status approximately once per minute by default. Optional Live Watch checks the incremental collector every 15 seconds while visible, once the collector is ready; the upstream source schedule and publication times still apply. Hidden tabs pause collection checks. An unchanged
inventory returns metadata instead of all report records; older or restarted collectors
can fall back to a full snapshot. This reduces repeated data transfers without claiming
that polling time is incident publication time. Actual bandwidth depends on visit
duration, traffic, report changes and hosting usage. Never use scheduled
artificial requests to prevent idle sleep. Check Render's current free usage
limits and paid-plan options in its dashboard before enabling anything billable.

## License

The repository is published under the MIT License. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for license information. Third-party feeds, images and linked source articles retain their publishers' own rights.
