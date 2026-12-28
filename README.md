# ThreatSphere 3D — Reported Cyber Incident Tracker

ThreatSphere 3D is an interactive, browser-based globe for exploring **publicly reported cyber incidents**. Select a location or a report to read what its source published, compare related coverage, and inspect source links and timestamps. No simulated attacks are generated.

**[Open ThreatSphere 3D](https://hattyhats.github.io/Hatty-s-Cyber-Threat/)**

## What the data means

- **Public report** means a publisher or public monitor reported the incident. It is not independent verification by ThreatSphere.
- **Unverified ransomware claim** means a public ransomware-claim monitor mirrored an alleged victim listing. Such a claim does not establish that an attack happened or that information was stolen.
- **Reported at** is the date and time supplied by the source, when usable. Missing or invalid publication times stay unknown; **first seen** is when the tracker first collected the record. Neither is necessarily the incident's start time.
- Globe markers represent approximate affected locations found in source country metadata or inferred conservatively from report wording. Country and region markers use country centroids—not infrastructure locations, precise addresses, or attacker origins. Reports without usable location evidence remain in the feed.
- Each record is a report, not a unique incident or a complete census of attacks. Different publishers may cover the same event, and related reports do not automatically prove each other's claims. The dashboard summarizes the retained archive, not worldwide attack volume.
- Only the 700 most recent retained reports are stored. Search and filters operate on that archive. Report time filters and trends exclude unknown publication dates.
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

Source status shows the most recent poll attempt and successful response. Public feeds may change, be delayed, or become unavailable. The tracker preserves previously collected records when a feed fails and shows the resulting source state.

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

The static website checks for newer snapshots while visible, and distinguishes data freshness from the browser's ability to connect. There is no requirement for a hosted relay or always-on user computer.

## License

The repository is published under the MIT License. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for license information. Third-party feeds, images and linked source articles retain their publishers' own rights.
