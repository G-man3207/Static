# Static — Privacy Policy

**Last updated:** December 14, 2026

Static is a Chrome and Firefox extension that blocks websites from fingerprinting which browser extensions you have installed, and blocks known client-side fingerprinting / anti-bot vendor endpoints at the network layer. Since 2.8 it defaults to **per-site protection**: an observe-only scout watches each page, Static recommends whether masking that site is worth it, and masks it only after you choose.

This policy describes exactly what information Static processes on your machine, what it does **not** access, and how any data you choose to export is handled.

## The short version

- Static has **no remote server**. There is no account to create; there is nothing to log into.
- Static **never transmits any data anywhere.** No telemetry, no analytics, no crash reporting, no usage stats.
- Static stores a small local record of which extension IDs each website has probed you for, and — in per-site mode — a small local record of what each site did: extension checks, fingerprint vendors, device readbacks, replay SDKs, and auth/checkout/bot-check signals.
- Static stores your site decisions, paused origins, compatibility warnings, preferences, and a random secret for generating personas locally in `chrome.storage.local`. Static does not sync them.
- Optional QA diagnostics record recent Static actions. If you copy an [issue report](#copy-issue-report), review it before sharing: it hashes site and extension labels but can include exact counts, extension-resource paths, and adaptive signals.
- If Replay poisoning is enabled, Static can redact or perturb event data only for detected session-replay listeners. It does not store form contents and does not send fake traffic.
- If you manually export the log through the log viewer, the file is saved to your computer. Static does not send the export anywhere.

## What Static stores locally

Static keeps the following records in `chrome.storage.local` in your browser profile. It never writes to `chrome.storage.sync`. Where available, it also caches the packaged vendor lists in `chrome.storage.session`. That temporary cache contains no site choices or browsing data.

### Settings and rule state

**Clear log** keeps these records. You can change your settings in the popup and manage site decisions and pauses on the sites page.

- **Protection mode** (`protection_mode`) — per-site (`per_site`, the default) or Every site (`always`).
- **Site decisions** (`site_decisions`) — each site's state (`on` or `off`), decision time, source (popup or sites page), and, for sites left off, the probe count at that time. A decision covers every subdomain, scheme, and port of the registrable domain, or the literal host for an IP address, `localhost`, or a single-label host. No entry means undecided. Static keeps the newest 250 decisions of each state.
- **Paused origins** (`disabled_origins`) — in Every site mode, pausing adds an entry `{ [origin]: true }`, with no path or timestamp. Resuming removes matching entries (for ordinary HTTP and HTTPS origins, the same scheme and host across ports). Static sets no entry cap beyond the browser's storage limits. Switching modes does not delete the pause list.
- **Onboarding** (`onboarding_dismissed`) — whether you dismissed the popup's onboarding card.
- **Network lists** (`ruleset_prefs`) — whether the fingerprinting and CAPTCHA vendor lists are enabled. Static initially reads these choices from the browser's ruleset API so they survive a protection-mode change.
- **Network list setup** (`ruleset_prefs_captured`) — whether Static has saved those choices.
- **Noise mode** (`noise_enabled`) — whether to use extension decoys.
- **Replay poisoning** (`replay_mode`) — `off`, `mask`, `noise`, or `chaos`.
- **Device signal poisoning** (`fingerprint_mode`) — `off` or `mask`.
- **Research logging** (`research_logging`) — whether to observe adaptive behavior signals.
- **QA diagnostics** (`diagnostics_mode`) — whether to record recent Static actions for compatibility testing.
- **Header rules** (`header_rules`) — rule IDs, synthetic User-Agent strings, and last-used times for up to 300 sites or origins, plus the global rule and its paused-host exclusions in Every site mode. Static uses these records to match the browser's active rules after a background restart. They contain no page URLs.
- **Header rule mode** (`header_rules_mode`) — `per_site` for site keys or `always` for origin keys, so a mode switch can rebuild the rules.

### What Clear log removes

**Clear log** in the log viewer removes all of the following, including compatibility warnings and the secret used to generate personas:

- **Probe log** (`probe_log`) — per-origin extension IDs, counts, last update time, and extension-resource paths learned for Noise decoys (for example `/inpage.js`, not website URLs). Capped at 100 origins × 2,000 IDs per origin × 8 paths per ID. Each origin's playbook keeps the latest 10 weekly summaries: totals, counts by probe vector, resource path kind and ID, and first- and last-seen times.
- **Probe counter** (`cumulative`) — total extension-enumeration probes blocked since installation or the last clear.
- **Replay detection log** (`replay_log`) — counts of likely session-replay SDK signals, such as known globals or script matches, plus a total and last update time per origin. Capped at 100 origins × 50 signals per origin. It contains no form values or page content.
- **Adaptive behavior log** (`adaptive_log`) — per-origin summaries of possible fingerprinting, replay, or anti-bot activity: totals, category counts, maximum score, last update time, and counts by reason, source label, and endpoint origin/path. Static keeps up to 100 origins and up to 50 reasons, 50 sources, and 50 endpoints per origin. It does not record request bodies, form values, cookies, or website storage.
- **Compatibility warnings** (`compat_log`) — for each of the 50 most recently updated origins, a warning count (`total`), a timestamp (`lastUpdated`), and counts by warning kind (`kinds`), extension-resource path kind (`pathKinds`), and probe vector (`vectors`). Each count map holds up to 20 labels, truncated to 64 characters for kinds, 32 for path kinds, and 48 for vectors. The warning stops displaying after 30 minutes without an update, but the record stays until evicted or cleared. This log does not require QA diagnostics.
- **QA diagnostic log** (`diagnostic_log`) — when enabled, per-origin totals by event type, last update time, and up to 120 recent events for each of 25 origins. Events include time, type, and action. Probes include the vector, extension-resource path and kind, and extension ID; replay events include the signal; adaptive events include category, score, reasons, source, and endpoint; compatibility events include warning kind, path kind, and vector.
- **Scout evidence** (`site_evidence:<site>`) — one [behavior summary](#what-the-scout-stores) per site, up to 200 sites. `<site>` is the same site key used for decisions. In per-site mode Static can also initialize probe counts from the existing probe log. Every site mode runs no scout.
- **Legacy scout evidence** (`site_evidence`) — on upgrade, Static moves the old summaries to the per-site keys above and removes the old map. No extra history is retained.
- **Per-tab scout counters** (`tab_seen`) — the tab ID, timestamp, observed total, and up to 10 extension IDs with counts for each of the 30 most recent tabs. This keeps badge and popup counts across background restarts. An entry is dropped when its tab closes or navigates. Both sites-page clear actions also empty these counters.
- **User secret** (`user_secret`) — a random 256-bit value for this installation. Static generates it with `crypto.getRandomValues` when it first needs a persona. It seeds both the weekly rotation and selection of per-origin Noise decoys and the stable fingerprint/device persona. The latter supplies the User-Agent and Client Hints used in JavaScript and request headers on protected sites, even with Noise and device signal poisoning off. It varies by site in per-site mode and by origin in Every site mode, which also uses a global header persona. The secret itself is never displayed, exported, or transmitted. After clearing, Static generates a new secret on next use.

## What the scout stores

The scout is the observe-only script that runs on every page in per-site mode, in every frame, at `document_start`, on sites you have not protected. It does not block, rewrite, or send anything; it watches the page and reports a small local summary.

It observes five categories of behavior:

- **Extension probes** — requests to extension-scheme URLs (`chrome-extension://`, `moz-extension://`, and equivalents) through the page's many probe vectors: `fetch`, XHR, image/script/link/iframe objects, workers, beacons, `EventSource`, CSSOM, markup sinks, and the rest.
- **Fingerprint vendors** — resource URLs (matched against host suffixes and host/path prefixes, never arbitrary substrings) and vendor globals matching a fixed local catalog of fingerprinting, bot-management, and CAPTCHA vendor names.
- **Device readbacks** — counted calls to the high-entropy surfaces a fingerprinting script reads: canvas readback, WebGL parameters, audio processing, font enumeration, CPU/RAM, screen, timezone, languages, Client Hints, storage, battery, WebRTC, media devices, permissions, and similar browser surfaces.
- **Replay SDKs** — script/source URLs, vendor hosts, or SDK globals matching the local session-replay catalog.
- **Auth, checkout, and bot-check signals** — the presence (not the value) of password, email, or card fields; sign-in, checkout, OAuth, and payment path keywords; WebAuthn and `PaymentRequest`; Trusted Types; embedded cross-origin frames; CAPTCHA markup, bot-check and CAPTCHA frames/scripts; and how often the page reads the user agent.

For each site it stores only:

- first-seen and last-seen timestamps, and a count of top-frame page loads that produced evidence (clamped);
- the number of extension probes, up to 300 distinct extension IDs, up to 24 probe-vector names, and up to 20 coarse extension-resource path kinds;
- fixed catalog keys and counters for fingerprint vendors (up to 40), device readbacks (up to 30), replay SDKs (up to 20), and auth/checkout/bot-check signals (up to 24), with counts clamped;
- the number of times the page read the user agent (clamped).

The recommendation's "this defence is off" notes are **derived**, not stored: Static reads the same counts plus your current feature settings when it renders the card. Nothing is enabled or disabled automatically. The scout never changes a site decision, the protection mode, or a feature switch; only you do that from the popup or the sites page, and a left-off site's badge stays quiet rather than nagging.

The extension ID in a probe entry has the same shape (and validation) as the ID the older probe log stores. The probe URL is reduced to extension ID + coarse path kind before storage; the sanitized path is used only to classify the kind, and the raw URL is not persisted. The only page strings the scout reads are the attribute or URL it is already classifying (to test for an extension URL), the text of a `<style>` or `<script>` element it scans for such a URL, an `input` element's `type`, `autocomplete`, `name`, and `id` attributes (to classify a field), and the current path (to classify a flow as sign-in, checkout, or payment). Those strings are classified and dropped — only the catalog key and a count are stored.

Evidence is capped at **200 sites**, evicted least-recently-seen first. Per-site maps and counters are clamped as listed above, so a page that probes thousands of unique IDs or reads canvas thousands of times cannot grow the record without bound. It lives in `chrome.storage.local`; it is never written to `chrome.storage.sync`; nothing is transmitted.

**Clearing it.** [**Clear log**](#what-clear-log-removes) removes all `site_evidence:<site>` records and `tab_seen` along with the other local logs. **Forget undecided sites** on the sites page removes evidence for sites without a decision; **Clear all decisions** removes the decisions themselves but keeps the evidence, so those sites move to **Seen here, no decision** until you forget them or decide again. Both clear actions also empty the per-tab `tab_seen` counters. Uninstalling Static removes everything.

## What Static does NOT store or access

- Page content, form inputs, passwords, cookies, or local storage of any website. The scout classifies fields by their attributes and paths by their name; it does not record what you type.
- Full website URLs or your browsing history. The probe log aggregates at the **origin** level (e.g. `https://example.com`); the scout aggregates at the **site** level (e.g. `example.com`). Extension-resource pathnames stored for Noise learning are WAR paths inside `chrome-extension://` IDs (for example `/inpage.js`), never the page URL you visited.
- Your IP address, device fingerprint, or any identifier tied to you personally.
- Any personally identifiable information.

Although Static's content scripts are registered on all URLs (required to intercept extension-fingerprinting probes wherever they occur), the scripts act only on `chrome-extension://` URLs (and equivalents on other browsers) and on a hardcoded list of DOM markers and `window` globals used by fingerprinting code. The scout additionally inspects a small, fixed set of page behaviors and attributes for the categories listed above; it does not read, store, or transmit other page content. In the default per-site mode the full masking stack is only registered on the sites you protect.

When Replay poisoning is enabled, Static also proxies event objects delivered to detected replay listeners. That proxy can replace values and keystroke data with redacted placeholders, add small coordinate/geometry jitter, and in Chaos mode deliver local decoy events directly to replay listeners. These event views are not persisted, are not sent by Static, and are not delivered to ordinary page listeners.

## What Static does NOT transmit

Static has no backend. It makes no outbound network requests of its own. It contains no third-party SDKs, analytics frameworks, advertising integrations, crash-reporting services, or telemetry of any kind.

Static's only network-related actions are **blocking** narrow fingerprinting or device-check requests initiated by the websites you visit, and **rewriting** the outgoing `User-Agent` and `Sec-CH-UA*` request headers on protected sites so they match the JavaScript persona. In the default per-site mode the static vendor rulesets are disabled and the enabled lists are re-derived as dynamic rules whose `initiatorDomains` is the set of protected sites, so a protected page's requests are filtered while every other site is untouched; a site you have not protected loads vendor scripts normally and is not rewritten, and in Every site mode pages you pause are left alone in the same way. Static never proxies traffic, never rewrites response bodies, and adds no remote requests of its own. Both actions happen through Chrome's [`declarativeNetRequest`](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) API and through interception of `fetch` / `XMLHttpRequest` calls to extension-scheme URLs. Static does not inspect request bodies, does not ship broad ad-tech / analytics / social-pixel / session-replay network lists, and never originates network requests itself. Replay poisoning, the scout, and adaptive behavior logging are page-local and do not send fake replay data, site evidence, or adaptive telemetry over the network.

## Permissions Static requests, and why

- **`declarativeNetRequest`** — to block fingerprinting and device-check vendor endpoints at the browser's network layer. Blocking is declarative; Static does not inspect the contents of these requests.
- **`declarativeNetRequestWithHostAccess`** — to install dynamic DNR rules that rewrite outgoing `User-Agent` and `Sec-CH-UA*` headers on protected sites, and to install the per-site copies of the vendor lists in per-site mode. This permission is used only for the header and vendor-list path; Static does not use it to broadly redirect or inspect traffic.
- **`storage`** — to persist the items listed under "What Static stores locally" above, including protection mode, site decisions, and scout evidence. User data stays in `chrome.storage.local`; only packaged vendor lists are cached in `chrome.storage.session`.
- **Content-script `matches: ["<all_urls>"]`** — to register the API interception on every page, because fingerprinting can happen on any site, and the scout so an undecided site can be assessed. In per-site mode the full masking stack is registered only for the sites you protect; the scout is registered for every page. Static does not read or store page content beyond the fixed categories above.
- **`host_permissions: *://*/*`** — required for the narrow DNR rulesets to match requests to the listed fingerprinting and device-check domains, and for dynamic header rules to attach to outgoing requests. It is the same scope as the content-script match patterns above. The 2.8 release adds no permission and no new host access.

## User-initiated data export

The log viewer lets you download a raw or research JSON file or copy a JSON report to the clipboard. Static does not send them anywhere or keep a separate copy. None includes the user secret or pause list. Only the raw export can include scout evidence and site decisions.

### Export raw log

**Keep this file private.** It contains the precise export time, cumulative counter, and full per-origin probe log (including timestamps, exact counts, learned extension-resource paths, and weekly playbooks). It also includes replay detections, adaptive signals, compatibility warnings (`compatibilityWarnings`, including older warnings no longer displayed), QA diagnostics, and the diagnostics and device signal poisoning settings. Exact counts and timestamps can reveal browsing patterns.

In per-site mode only, the file also includes the protection mode (`protectionMode`), network list choices (`rulesetPrefs`), scout evidence (`siteEvidence`), and complete site decisions (`siteDecisions`, including decision times, sources, and any probe counts recorded when leaving a site off).

### Export for research

This file uses only the probe log. It gives the export month (`YYYY-MM`) instead of precise timestamps. It drops IDs probed fewer than twice and origins with fewer than three remaining IDs, then reports only count ranges (`2-5`, `6-20`, `21-100`, `101-1000`, `1000+`) for those IDs. Origin and extension-ID labels are hashed with a fresh salt that is not saved. The file omits paths, weekly summaries, the cumulative counter, and all other logs.

### Copy issue report

**Review the text before sharing it.** The report includes every origin in the probe, replay, adaptive, or QA diagnostic logs, even if it has no probes. It uses SHA-256 with a fresh, unsaved salt per copy to hash origins, extension IDs, and individual replay signals. It includes the export month, whether QA diagnostics are enabled, and totals for origins, probes in the log, origins with adaptive signals, and stored diagnostic events.

For each hashed origin the report includes:

- **Probes:** exact total and distinct ID count, count ranges for up to 40 top IDs probed at least twice, and the latest playbook week, its total, and counts for up to eight vectors and eight path kinds.
- **Replay:** total detections and counts by signal kind from the top 20 signals.
- **Adaptive signals:** total, maximum score, and counts for up to eight categories and eight reasons. The category and reason labels are not hashed.
- **QA diagnostics:** totals by type and up to the last 25 events, with type and action. Probe events include the hashed ID, vector, path kind, and **unhashed extension-resource path**. Replay events include the signal kind and hash. Adaptive events include the category, score, and up to eight reasons. Compatibility events include only type and action, not the separate compatibility warning log.

The report omits precise timestamps, full site URLs, adaptive sources and endpoints, and the cumulative counter. Unlike the research export, it does not filter out origins with few IDs.

## Third parties

Static shares no data with third parties. Static contains no third-party code or SDKs and integrates with no external services.

## Your rights

Because Static stores data only on your own machine, your rights of access, portability, and erasure are exercised directly through the extension itself:

- **Access**: review probes in the log viewer and site behavior on the sites page or in the popup's decision card. The "Seen here" list shows the 50 most recent undecided sites. In per-site mode the raw export contains the complete stored `siteEvidence` and `siteDecisions` objects.
- **Portability**: downloadable as JSON at any time via the **Export** buttons in the log viewer.
- **Erasure**: [**Clear log**](#what-clear-log-removes) wipes the logs (including compatibility warnings), scout evidence, per-tab counters, cumulative counter, and user secret. It keeps settings, site decisions, and pauses. **Forget undecided sites** on the sites page wipes evidence for sites without a decision; **Clear all decisions** wipes the decisions themselves (the evidence can then be forgotten too). Both wipe the per-tab scout counters. Uninstalling Static removes all stored data, including preferences and site decisions.

No request to the author is required to exercise any of these rights.

## Changes to this policy

If this policy changes, the updated version will be published at the same URL and the "Last updated" date at the top will change. Material changes will also be noted in the project [CHANGELOG](https://github.com/G-man3207/Static/blob/main/CHANGELOG.md).

## Source code and audit

Static is open source under the MIT license. Every behavior described in this policy is verifiable by reading the source code:  
[https://github.com/G-man3207/Static](https://github.com/G-man3207/Static)

## Contact

For privacy or security questions, please open an issue on GitHub:  
[https://github.com/G-man3207/Static/issues](https://github.com/G-man3207/Static/issues)
