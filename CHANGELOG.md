# Changelog

All notable changes to Static will be documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Corrected the [privacy policy](PRIVACY.md) to cover paused origins, compatibility warnings,
  persona generation, and what the log viewer clears, exports, and copies. This changes the
  disclosure only, not what Static stores or shares.
- The page, network headers, and popup now use the same User-Agent and Client Hints
  profile. After a version or brand change, Static discards outdated origin rules
  instead of restoring them on startup ([#34](https://github.com/G-man3207/Static/issues/34)).
- Scout batches now update only the current site's evidence and save tab counters
  in the same write. Existing evidence is migrated automatically; the 200-site
  limit and export format are unchanged ([#33](https://github.com/G-man3207/Static/issues/33)).
- A rejected per-site network update no longer removes working vendor rules or
  reports success. Static warns when a saved change could not be applied and
  retries automatically ([#30](https://github.com/G-man3207/Static/issues/30)).
- The popup now uses the worker's protection status for the current tab, even
  when a saved site choice and an Every-site pause disagree. Non-web tabs are
  no longer reported as protected ([#27](https://github.com/G-man3207/Static/issues/27)).

## [2.8.1] — 2026-11-13

A packaging-only release: the extension code is unchanged from 2.8.0, and the release artifacts are
built with a development toolchain that no longer carries the vulnerabilities GitHub was reporting.
No new permissions, no behavior changes.

### Security

- Resolved all open GitHub Dependabot alerts for the repository. `minimatch` is pinned to 11.0.8
  (CVE-2026-118764 / GHSA-g3hv-75wg-m249) via an npm override scoped to the vulnerable `^10` line
  only, and `node-forge` is updated to 1.4.3 (ten advisories, among them GHSA-86w9-cpqp-85rv,
  GHSA-5x38-2vff-x55p and GHSA-8hrf-8g6f-7xwp), covering the build, lint and test dependencies
  (`eslint`, `web-ext` and their transitive trees). None of these packages run in the shipped
  extension.
- The remaining advisory for `deepmerge` (CVE-2026-93753) was dismissed as inaccurate with evidence:
  the CVE was disputed and rejected by its own CNA, it affects only a dev-only linting dependency,
  and no patched release exists to upgrade to.

### Changed

- CI validation runs on `ubuntu-24.04` until `@playwright/test` is bumped past 1.65 for
  `ubuntu-26.04` runner support (tracked in
  [#18](https://github.com/G-man3207/Static/issues/18)).

## [2.8.0] — 2026-11-08

Static now masks a site only after you choose it. The default is **per-site** protection: an
observe-only scout watches each page, the popup shows what the page was doing and whether masking is
worth it, and the full stack applies only where you pick it. The old always-on behavior is still
there as **Every site** mode. The change targets the sign-in and checkout flows — PayPal, Discord,
and similar — that probe for extensions, run bot checks, or sniff the user agent as part of
legitimate work and can trip when the whole browser is masked.

### Added

- **Per-site protection mode**, now the default. A page with no decision runs only the scout: no
  probe blocking, no DOM scrubbing, no global stripping, no device poisoning, no network lists, no
  User-Agent rewrite. **Protect this site** applies the full stack from the next load; **Leave it
  off** records an explicit decision on the sites page. The old behavior is **Every site** mode.
- **The scout** (`scout.js`, `scout_probes.js`, `scout_signals.js`), an observe-only script that runs
  in every frame at `document_start` in per-site mode, on undecided and left-off sites. It wraps
  probe vectors, fingerprint vendors, device readbacks, replay SDKs, and auth/checkout/bot-check
  signals, and calls the native implementation unchanged every time — same `this`, arguments,
  return value, thrown value, promise identity, descriptors, and `name` / `length` / `toString`. Its
  detection catalog is the fixed, shared `signals.js`; the same file is loaded by the service worker
  and the tests, so the scout and the engine cannot drift.
- **The recommendation engine** (`site_signals.js`). A local benefit-versus-risk heuristic over the
  scout's evidence: benefit counts extension probes (volume, distinct IDs, distinct vectors) and
  fingerprint, device, replay, and CAPTCHA signals; risk counts sign-in / checkout fields and paths,
  bot checks, CAPTCHAs, WebAuthn, OAuth, Trusted Types, embedded sign-in frames, heavy UA reads, bot
  and payment vendors, previous pauses, and fresh compatibility warnings. It returns a
  `protect` / `skip` / `neutral` verdict with low/medium/high confidence, one of six fixed headlines,
  up to three reasons per side, "defences off" notes, and a caution flag. Evidence older than 30
  days is stale and confidence-capped; a fresh compatibility warning overrides the verdict. All
  local, no cloud, no model, no telemetry.
- **Popup decision card**: the scout's observed count (amber, labelled "extension checks seen here"
  while unprotected), strongest reasons for and against, the recommendation, and **Protect this
  site** / **Leave it off**, plus **Turn it off here** while protected. The card explains when a
  detected signal is not actually being masked because its defence is off. A left-off site reports
  new checks since the decision quietly ("New checks here: 12 since you turned it off.").
- **Protection mode row** in the popup: **Only sites I choose** / **Every site**, with a one-line
  explainer and an ARIA-pressed state. Switching reloads the current tab and closes the popup.
- **Onboarding card** while per-site mode has no site decisions: "Static now asks before it masks",
  with **Got it** and **Protect every site instead**. Dismissal is stored.
- **Sites page** (`sites.html` / `sites.js`, replacing the disabled-sites page): Protected sites,
  Left off, Seen here, no decision, and (Every site mode) Paused sites; search across the lists; mode
  radios; per-site **Protect** / **Turn off** / **Leave off** / **Enable**; **Forget undecided
  sites**; **Clear all decisions** with an inline two-step confirm; an explanatory "How this
  works" block. The page re-renders on storage changes from the popup or the worker.
- **Site decisions and evidence storage** (`chrome.storage.local`): decisions keyed by registrable
  domain (or the literal host for IPs, `localhost`, and single-label hosts), covering subdomains,
  both schemes, and all ports, with one extra label for multi-tenant suffixes such as `github.io`;
  250 protected and 250 left-off decisions; evidence for 200 sites, evicted least-recently-seen.
  Scout evidence is included in the raw log export in per-site mode.
- **Scoped network and User-Agent defenses.** In per-site mode the static fingerprint-vendor and
  CAPTCHA-vendor rulesets are disabled and each enabled list is re-derived as dynamic DNR rules with
  `initiatorDomains` set to the protected sites; User-Agent / Client Hints rewriting is installed as
  a request rule plus an initiator rule per protected site instead of one global rule. Unprotected
  sites get the real browser and load vendor scripts normally. Every site mode keeps the 2.7 global
  rulesets and global header rule.
- **Ruleset preferences that survive mode changes.** The enabled rulesets are captured once into
  `ruleset_prefs` (with `ruleset_prefs_captured`) from `getEnabledRulesets()` on the first 2.8 start,
  and the popup writes there afterwards, so switching modes no longer silently resets which lists
  are on.
- **Documentation**: `docs/site-protection.md` is the behavior and architecture reference for the
  release — modes, storage schema, detection catalog, scoring, UI copy, DNR gating, test plan.
- **Playwright coverage**: `tests/scout.spec.js`, `tests/site-decisions.spec.js`,
  `tests/popup-decisions.spec.js`, `tests/sites-page.spec.js`, `tests/ruleset-scoping.spec.js`; the
  static validator covers the new registrations, the site-key algorithm, the `signals.js` catalog,
  the recommendation engine and sanitizer, and the Firefox build's script list. The new
  `ruleset-scoping` spec covers the scoped DNR module in a vm pass over the real rule files and in
  the browser, and the scanned-rule header layer across mode switches. The Firefox smoke test seeds
  Every site mode before navigating and checks that the sites page renders.

### Changed

- The default protection mode is **per-site** (`per_site`). The 2.7 behavior is preserved exactly
  as the **Every site** mode (`always`): same content-script registrations, same global rulesets,
  same global User-Agent rule, same pause flow, same badge.
- **Pausing is now an Every-site-mode concept.** In per-site mode a site is Protected, Left off, or
  Undecided. A left-off decision is not a pause: it keeps the scout running and does not create a
  network exception, because nothing global is blocked that needs one. Pause entries in
  `disabled_origins` are untouched, are ignored for masking in per-site mode, and apply again in
  Every site mode.
- **The popup count is state-aware.** On a protected page it is still "probes blocked on this tab";
  on an unprotected per-site page it is "extension checks seen here", in amber, and the hero
  diagnostics hide the cumulative/blocked rows that would otherwise read zero.
- **The popup's site section is mode-aware.** In per-site mode the switch row is replaced by the
  decision card; in Every site mode the switch and its existing copy are unchanged. The footer link
  "View disabled sites" becomes "Manage protected sites" and opens `sites.html`; `#disabled-stats`
  is now `#sites-stats`.
- **The recovery card is mode-aware.** Per-site protected shows **Turn protection off here and
  reload**; per-site unprotected shows no card; Every site keeps **Pause this site and reload**.
  A protected page with a fresh compatibility warning uses the warning variant.
- **The ruleset section explains the mode.** In per-site mode, while the site is unprotected, it
  says the lists apply only to the sites you protect; while protected, that note is hidden.
- **Upgrading from 2.7.** Existing installs move to per-site mode on update. Explicitly paused
  origins are preserved and still apply in Every site mode; ruleset toggles are captured once so
  they survive the move. Site decisions start empty, so **every site is unmasked by default until
  you choose** — including sites you had paused; the first popup on a site explains the new default
  and offers both the decision buttons and the mode row.
- **Docs.** `README.md` gains a "Protection modes" section, mode-aware "What it blocks" items, the
  recommendation explanation, and updated caveats; `PRIVACY.md` gains the new keys and the scout's
  data description; `docs/adaptive-blocking.md` gains the relationship paragraph;
  `docs/site-protection.md` is the public design document.

### Fixed

- **Sign-in and checkout flows no longer get masked before you ask.** PayPal-, Discord-, and
  Shopify-style pages that use extension enumeration, bot checks, or user-agent sniffing during
  login, sign-up, or payment were the motivating breakage: 2.7 masked them on every visit, including
  the frames their challenges load in. In the default per-site mode they are observed only, the
  recommendation usually says to leave masking off, and masking starts only if you choose it.
- **Network fingerprint lists no longer apply to sites you did not protect.** The static
  fingerprint-vendor and CAPTCHA-vendor rulesets used to be global in every mode, so a vendor script
  loaded by an unrelated page was blocked as a side effect. In per-site mode the lists are scoped to
  the protected site's own initiator, and the static lists are off.
- **User-Agent and Client Hints rewriting no longer touches sites you did not protect.** 2.7
  rewrote `navigator.userAgent`, platform, and Client Hints and the matching request headers on every
  site. In per-site mode an unprotected site sees the real browser and real headers; a protected site
  gets a stable per-site persona, including the first navigation and its requests to other hosts.
- **Site decisions survive mode switches.** Switching to Every site and back no longer drops
  decisions or evidence; ruleset choices are kept instead of silently resetting when the static
  rulesets are disabled for per-site mode.
- **Evidence is bounded.** Per-site probe IDs (300), vectors (24), path kinds (20), vendors (40),
  device surfaces (30), replay SDKs (20), and compatibility signals (24) are capped and counts
  clamped, so a page that probes thousands of unique IDs cannot grow local storage without bound;
  the site map is capped at 200 entries.
- **The recommendation is honest about defences that are off.** A signal Static is detecting but not
  masking is listed as a note ("device poisoning is off", "network lists are off"), not as a benefit,
  and a site with no active benefit cannot get a `protect` verdict.
- **Turning protection off from the recovery card is a real decision.** "Turn protection off here
  and reload" writes the off decision before reloading, so it survives the reload and shows up under
  **Left off** rather than coming back undecided.
- **Clear log also clears scout evidence and the per-tab observed counters**, so clearing the probe
  log does not leave the sites page showing sites from the same session.
- **The popup renders on non-page tabs too.** On `chrome://`, extension, error, and other non-http
  tabs where the content-script details are null it shows the mode row (Every site default) and
  hides the site card instead of failing to open.

### Privacy

- New local storage keys, all in `chrome.storage.local`: `protection_mode`, `site_decisions`,
  `site_evidence`, `onboarding_dismissed`, `ruleset_prefs`, and `ruleset_prefs_captured`, plus the
  internal bookkeeping keys `tab_seen` and `header_rules_mode`. No `chrome.storage.sync`, no new
  permission, no new host permission, no new network request, no telemetry, and no third-party
  code.
- The scout observes behavior categories, not page content: extension-probe IDs/vectors/path kinds,
  fixed vendor, device, replay, and compatibility catalog keys, counts, first/last-seen times, and
  the number of top-frame page loads that produced evidence. It never stores page URLs beyond the
  site key, paths, titles, text, form values, cookies, local-storage values, request bodies, or
  individual event times. `tab_seen` is only `{[tabId]: {at, total, ids}}` for the 30 most recent
  tabs, 10 extension IDs each; entries are dropped when the tab closes or navigates.
- Evidence is capped at 200 sites, evicted least-recently-seen; per-site maps and counters are capped
  as above. **Clear log** clears the evidence and the per-tab counters. The sites page can forget
  undecided sites (evidence and tab counters); clearing all decisions clears the decisions and the
  tab counters but keeps the evidence (those sites move to **Seen here**).
  In per-site mode the raw export includes evidence and decisions; in Every site mode the export
  shape is unchanged. The anonymized research export and the copied issue report ignore the new
  keys, so their shape and size are unchanged too.

## [2.7.0] — 2026-10-29

### Fixed

- A page that tests the user agent no longer shows the real one. On every protected site, Static rewrites the JavaScript user agent, platform, and Client Hints, and the matching request headers, including the first visit. Paused sites still see the real user agent. Device signal poisoning stays opt-in for the other signals.
- Device signal poisoning no longer tells page scripts the browser is in light mode when it is in dark mode. Only `matchMedia()` was overridden, so the page's CSS still rendered dark while its scripts read light: sites that pick their theme in JavaScript came up light, and a page could catch the lie by comparing the two or by rewording the query (`screen and (prefers-color-scheme: dark)`). Even in light mode the wrapped result failed native `MediaQueryList` checks. `prefers-color-scheme` queries now get the browser's own answer.
- Routine attribute updates no longer make the DOM scrubber rescan the page. Every class or `data-*` change scheduled four subtree walks from the isolated-world scrubber; 4,000 of those updates kept the main thread busy for about 120ms (longest beat about 70ms), and a class change on `<html>` over an 8k-node tree repeated a full walk four times, including a long task. The attribute that changed is still scrubbed, and a shadow root already attached to that element is still cleaned.
- Markup sinks no longer miss a probe URL behind a quoted `>` or a character reference. The `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`DOMParser`/`Range` scan read a tag only up to the first `>`, so writing an ordinary decoy attribute such as `alt="a > b"` in front of `src="chrome-extension://…"` left the probe unblocked; and because the HTML parser decodes character references after the scan, `chrome-extension&colon;//…` and `chrome&#45;extension://…` reached the live element too. The scan now reads quoted attribute values whole and decodes character references in the values it checks. An extension-URL probe is blocked and recorded, and the visible attribute keeps reporting the original as before.
- iframe attribute normalization no longer skips a tag whose earlier attribute holds a quoted `>`. `<iframe title="a > b" sandbox="…">` stopped the tag scan early, so an unsupported `sandbox` token in that tag survived. Such tags are normalized like any other.

### Changed

- The two adaptive-logging tests assert that no blocking or redirecting network rule is installed, instead of requiring the dynamic-rule list to be empty. The always-on user-agent rule from 2.6.0 legitimately occupies it.
- The `iphey.com` integration checks read the site's current card markup, so the network-layer User-Agent assertions run again instead of reading `null`.

## [2.6.0] — 2026-10-10

### Added

- **Research logging** switch in the popup's **More** panel, off by default. It loads the adaptive behavior logger, which wraps page timers, promises, and listeners to attribute data collection to its source; adaptive signals and their reason tokens only record while it is on.

### Fixed

- Video embeds that pair `allow` with `allowfullscreen` (YouTube's standard embed code) keep their fullscreen button when a script adds them. Static removed `allowfullscreen` whenever `allow` was present, even when `allow` did not grant fullscreen itself.
- On sites that enforce Trusted Types, Static no longer breaks the page's own `TrustedHTML` in `innerHTML`, `outerHTML`, `insertAdjacentHTML` and shadow roots, and no longer turns plain strings into `TrustedHTML`, which had switched off the site's protection for those calls. `innerHTML = null` empties the element again instead of writing "null".
- A `<style>` or constructed stylesheet (`insertRule`, `replace`, `replaceSync`) that mentions an extension URL keeps the rest of its rules; only that URL is replaced with an inert one. Static used to empty the whole stylesheet or drop the call.
- Extension probes hidden with CSS escapes (`url("chrome\-extension://…")`), split across pieces of `<style>` text, or padded with tabs, newlines and control characters that the browser's URL parser ignores are now blocked like plain ones.
- Page `MutationObserver`s again see their own elements that carry extension opt-out attributes such as `data-gramm="false"` or `data-1p-ignore`. Only records made up entirely of extension-injected elements stay hidden.
- `Object.assign(window, …)` keeps symbol-keyed properties.
- **Pause this site and reload** reloads the tab the popup was opened for, instead of the first tab on that site.
- Pausing a site now also lets the bot-check frames it embeds (Cloudflare Turnstile, Arkose, hCaptcha…) through the fingerprint/CAPTCHA lists. Their own requests used to stay blocked, so a login on a paused site could hang on verification. The popup's network-lists section now says when they are skipped for the current site, and pausing waits for the exception to be in place before the reload.
- `MutationObserver.takeRecords()` no longer returns records for transient extension DOM markers that observer callbacks already hid.
- Pausing a site now also stops `window` global stripping there. The globals script never received the paused state because it shared a bridge channel with another script; the iframe attribute normalizer had the same race.
- Device signal poisoning now recognizes common fonts in CSS font shorthands (`12px "Courier New"`), so `document.fonts.check()` / `load()` treat them as installed instead of falling back to the per-site hash.
- The popup's **Protect this site** status line now updates after toggling, and a failed toggle restores the previous state.
- The observe-only adaptive logger no longer formats a stack trace every time a page registers a promise, timer, or event-listener callback. It keeps the caller's stack unformatted and labels it only if an adaptive signal fires in that callback, which removes thousands of stack formats per load on script-heavy sites and stops page-installed `Error.prepareStackTrace` hooks from seeing Static's frames on ordinary registrations.
- Device signal poisoning no longer leaves stray User-Agent header rules behind on pages with several frames. Every frame replaced its site's rule as it loaded, and frames loading together each added their own copy; pausing the site removed only one, so a paused `localhost` or IP-address site kept receiving the spoofed User-Agent until Static's background worker restarted. Each site's rule is now created once and reused.

### Changed

- The service worker now registers Static's content scripts (`chrome.scripting`) instead of the manifest declaring them, and loads only what is switched on. Device signal poisoning, Replay poisoning, and Research logging each add their script only while on. With default settings, pages no longer see the poisoning script's `RTCPeerConnection` wrapper, and errors in timer callbacks no longer carry `chrome-extension://…/block_adaptive.js` frames that identified Static.
- Pausing a site removes Static from it entirely once the page reloads: no content scripts are injected there, so bot checks that react to patched browser functions find none. Frames a paused site creates (`about:blank`, `srcdoc`, `data:`, `blob:`) are paused with it. Pausing ignores ports: pausing `localhost:3000` pauses every `localhost` port, the popup and badge show those ports as paused, and resuming any of them resumes the host.
- The **Protect this site** toggle now reloads the site's tab, like **Pause this site and reload**.
- Turning on Device signal poisoning, Replay poisoning, or Research logging applies when the page reloads. Turning poisoning or Replay off still applies immediately.
- Replay SDK detection only runs while Replay poisoning is on, so the **Replay SDK detected here** notice no longer appears with Replay off.
- Hiding transient extension DOM markers from page `MutationObserver`s moved from the adaptive logger into the always-loaded `block_element_decoys.js`, so it keeps working with Research logging off.
- Static now requires Chrome 119 or later and adds the `scripting` permission (no new install warning). In Chrome it no longer runs on local `file://` pages. After an extension update, a page that loads before Static re-registers its content scripts runs without Static until it reloads.
- MAIN-world scripts share `U.wrapMethod` / `U.wrapGetter` / `U.wrapSetter` helpers instead of hand-copied descriptor patching. Methods and accessors patched this way report their native `length` and `toString()` source, and patched getters no longer carry an own `prototype`. Internal cleanup across the bridge, service worker, popup, and log viewer; no settings or storage formats changed.

## [2.5.1] — 2026-09-25

### Changed

- Device signal poisoning's spoofed persona user agent and `uaFullVersion` now report Chrome 152 instead of Chrome 120, keeping the poisoned persona plausible against current stable Chrome (~155). Applies to the JS layer, the popup's exposed-profile view, and the network-layer User-Agent header rewrite.

## [2.5.0] — 2026-08-21

### Added

- Plain-language **Page not working?** recovery card in the popup for the current site, with one-click **Pause this site and reload** / **Turn protection back on**. A detected compatibility warning upgrades the same card instead of using separate technical copy.
- Pausing a site now also installs a high-priority DNR `allow` rule for that initiator host, so fingerprint/CAPTCHA vendor network blocks no longer keep breaking logins after a per-site pause.
- Toolbar badge shows `!` when the current site has a fresh compatibility warning, so casual users get a cue to open the popup without an in-page banner.
- Noise mode now **learns WAR paths** from each origin's own probes and answers those exact files for persona IDs on later visits. LinkedIn-style `{id, file}` AED probes (e.g. `/inpage.js`, `/src/css/content.css`) are poisoned without answering first-visit path canaries. Learned paths are query-stripped, charset-limited, capped at 8 per ID, omitted from research exports, and never store website URLs.
- DOM/global marker coverage for KeePassXC, Dark Reader, Bitwarden overlay (`data-bw-*`), and LanguageTool, closing Castle-style side-effect detection gaps.
- KeePassXC-Browser (`oboonakemofpalcgghocfoadofidjkkk`) in the `password_manager` conflict slot, with an ID-seeded Noise manifest name.
- DNR fingerprint vendor rules for LexisNexis Risk (`lexisnexisrisk.com`), Stytch device telemetry (`telemetry.stytch.com` only, not the auth product), Group-IB RU (`group-ib.ru`), IPFingerprint (`ipfingerprint.com`), Socure IO (`socure.io`), and Nethone (`nethone.com`) (rule IDs 77–82).
- Playwright coverage for learned-path Noise decoys, path canaries, path caps, research-export omission, and new DOM markers (`tests/noise-learned-paths.spec.js`).
- Noise-mode decoy `manifest.json` bodies are now **ID-seeded**: known store IDs return real-looking extension names (e.g. Bitwarden, uBlock Origin), and unknown IDs get a stable per-ID name/version so multi-ID probe dumps no longer collapse to one generic `"Browser Extension"` string.
- Noise fetch/XHR image decoys now serve format-matched bodies and `Content-Type` for PNG, GIF, JPEG, and SVG (path extension, headers, and magic bytes stay aligned). Formats Static cannot synthesize correctly (e.g. WebP) stay fail-closed.
- DNR fingerprint vendor rules for HUMAN legacy `whiteops.com`, Sift root `sift.com`, Accertify (`accertify.com`), and Group-IB (`group-ib.com`) (rule IDs 73–76).
- Playwright coverage for ID-seeded Noise manifests, cross-vector manifest stability, and image magic-byte / Content-Type alignment (`tests/noise-decoy-stealth.spec.js`).

### Changed

- Documented that Static is now published on [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/privacystatic/) (badge + install instructions in the README).
- Pre-commit (husky) now runs format + lint only; full `test:ci` and Firefox package builds (system `zip`) stay in GitHub Actions (`validate.yml`).
- `rules/META.json` fingerprint_vendors bumped to 1.8.0 (`last_verified` 2026-08-21).
- `docs/noise-behavior.md` documents the ID-seeded manifest contract, image magic-byte fail-closed policy, and learned WAR-path Noise contract.
- Firefox smoke CI starts the browser with `--remote-allow-system-access` so WebDriver can still open `about:debugging` and `moz-extension://` pages on Firefox 153+.

### Fixed

- Firefox package build no longer leaves Chrome-only DNR resource type names in the pause-allow retry path, so the `build-firefox.js` self-check passes.

## [2.4.0] — 2026-07-09

### Added

- **Firefox MV3 support** for AMO submission: `browser_specific_settings.gecko` (stable extension ID, `strict_min_version` 140.0 for data-collection consent + MAIN-world content scripts, and `data_collection_permissions: none`).
- `build-firefox.js` packages a Firefox zip that strips DNR resource types Firefox rejects (`webtransport`, `webbundle`), adds `background.scripts` event-page fallback (Firefox ignores `service_worker`), and self-validates the output.
- CI: `web-ext lint` on the Firefox package, Selenium Firefox smoke test, and dual Chrome/Firefox release artifacts.
- Static validation coverage for gecko manifest fields and the Firefox build transform; `gate.sh` validates the Firefox package on every full/static run.

### Fixed

- MAIN-world global scrubbing on Firefox now treats Window wrapper identities correctly so protected extension-marker globals cannot stick via `Object.defineProperty`.

## [2.3.0] — 2026-07-05

### Added

- Popup diagnostics now include an **Exposed browser profile** view showing JavaScript-visible user agent, platform, locale/language, timezone, screen, hardware buckets, WebGL, network, storage, and battery signals; when Device signal poisoning is active, the view shows Static's stable per-site persona.
- Network-layer User-Agent and Sec-CH-UA header spoofing via DNR dynamic rules when Device signal poisoning is active, so sites cannot infer the real OS from request headers.
- Disabled-sites page (`disabled.html`) listing all paused origins with search, per-origin enable, and Enable All; accessible from the popup. The toolbar badge now shows `OFF` with a grey badge when Static is paused on the current site.
- Playwright test coverage for real-site breakage, compatibility regression, and network header spoofing.

### Changed

- Refactored shared config helpers (`knownPersonaIds`, conflict-slot iteration, ID validation, path-kind and count-priority helpers) into `lists.js` for reuse across the service worker and bridge.
- DNR dynamic header rules are now persisted and reconciled in `chrome.storage.local` with a 150-rule LRU cap, eviction cleanup, and anchored regex filters for IP/localhost origins.
- CI workflows (`validate.yml`, `format.yml`) now run on pull requests and pushes to `main` in addition to version tags.
- Release zip now excludes tests, docs, `gate.sh`, `package*.json`, and other non-runtime files, and a validation step checks that `manifest.json` and every referenced runtime file are present.
- Removed the `__static_block_utils__` global from the MAIN world after scripts capture their reference, reducing page-visible extension markers.
- Replaced silent empty `catch` blocks with labeled, diagnostics-gated `safeLog` helpers in bridge, service worker, and MAIN-world utilities.

### Fixed

- Popup site-toggle no longer disappears for disabled/paused sites after a reload.
- `block_iframe_attrs.js` now works on pages with Trusted Types `require-trusted-types-for 'script'` CSP by creating a dedicated policy.
- Replay detection no longer races against the initial config update, preventing false positives when `disabled_origins` is already set before the bridge config arrives.
- Noise-mode element decoys now coerce non-string values to strings when parsing HTML sinks.
- Quality gate now passes after removing obsolete `/* eslint-env node */` comments, unused imports/variables, and formatting with Prettier.

## [2.2.0] — 2026-06-19

### Added

- Compatibility warnings for high-confidence site breakage: when a Static-blocked extension-probe `fetch()` becomes an unhandled page error, the popup now warns that Static may be interfering and offers a **Pause here and reload** escape hatch.
- Playwright coverage for compatibility warning recording and the no-warning path when sites handle blocked probe fetches.
- Device signal poisoning now suppresses WebRTC `RTCPeerConnection` ICE candidate events, preventing local IP and network topology fingerprinting via WebRTC.
- Device signal poisoning now masks `AudioContext.sampleRate`, `AudioContext.baseLatency`, and `AudioContext.outputLatency`, returning standardized values (48000, 0.005, 0.01) to prevent audio hardware fingerprinting.
- Device signal poisoning now perturbs `CanvasRenderingContext2D.measureText()` results, preventing text-metrics fingerprinting while keeping measurements stable per-origin.
- Device signal poisoning now masks `HTMLMediaElement.canPlayType()`, returning deterministic plausible codec support to prevent media capability fingerprinting.
- Device signal poisoning now masks `CSS.supports()`, returning standardized results for common features and persona-seeded decisions for uncommon ones.
- Device signal poisoning now masks `window.outerWidth` and `window.outerHeight`, returning `1920`/`1080` to prevent window chrome fingerprinting.
- Device signal poisoning now masks `navigator.productSub`, returning `"20030107"` to prevent browser build number fingerprinting.
- Device signal poisoning now masks `WebGLRenderingContext.getContextAttributes()`, returning standard WebGL configuration values to prevent GPU configuration fingerprinting.
- Device signal poisoning now masks `WebGLRenderingContext.getExtension()`, returning empty objects for plausible extensions and `null` for unknown ones, preventing GPU extension enumeration fingerprinting.
- Device signal poisoning now masks `Notification.permission`, returning `"default"` to prevent notification preference fingerprinting.
- Device signal poisoning now masks `navigator.oscpu` and `navigator.buildID` (Firefox-specific), returning empty strings to prevent OS/build fingerprinting.
- Playwright test coverage for all new fingerprint masking vectors (RTCPeerConnection, AudioContext properties, Canvas measureText, media canPlayType, CSS.supports, window outer dimensions, productSub, WebGL getContextAttributes/getExtension, Notification.permission, navigator.oscpu/buildID).

- Device signal poisoning now masks `navigator.javaEnabled()`, returning `false` to prevent Java-capability fingerprinting.
- Device signal poisoning now standardizes `permissions.query()` responses for `camera` and `microphone` permissions (returning `"prompt"`), closing a gap where device enumeration fingerprinters could probe for camera/microphone availability.
- DNR fingerprint vendor rules for `fingerprintjs.io` (FingerprintJS open-source domain), `jscrambler.com` (Jscrambler code protection + fingerprinting), `netacea.com` (Netacea bot management), `maxmind.com` (MaxMind minFraud/GeoIP), `shieldsquare.com` (ShieldSquare bot detection), and `deviceatlas.com` (DeviceAtlas device detection), closing 6 gap domains at rule IDs 67–72.
- Playwright test coverage for `navigator.javaEnabled()` masking, camera/microphone permission normalization, and new fingerprint vendor DNR domain rules.

### Changed

- Deduplicated the common font list used by `FontFaceSet.check()` and `FontFaceSet` iteration/mutation methods in `block_fingerprint.js`, consolidating to a single shared set to reduce maintenance burden.
- Fixed `fontIsPlausible` in `block_fingerprint.js` to reject empty font family strings instead of treating them as plausible, closing a minor fingerprinting leak.
- OffscreenCanvas clone rendering context now sets `willReadFrequently: true`, matching the existing HTMLCanvasElement clone path and reducing console noise from repeated readback operations during fingerprint masking.

### Fixed

- Noise-mode HTML sink `srcset` decoys now parse quoted descriptor and mixed-candidate values, then preserve original page-visible `srcset` / `currentSrc` / serialization instead of leaking inert data URLs.
- Noise XHR decoys now return every header listed by `getAllResponseHeaders()` through `getResponseHeader()`, including `cache-control` and `etag`.
- Device signal poisoning now returns `WEBGL_debug_renderer_info` constants from masked `getExtension()` and treats two-argument `CSS.supports()` property probes such as `gap` and `aspect-ratio` as standardized supported values.
- `navigator.javaEnabled()` now returns properly formatted `[native code]` under `Function.prototype.toString`, closing a stealth gap where detectors could identify the mock via non-native source-code output.
- Device signal poisoning now silently returns `null` for non-numeric `getParameter` calls during masking, preventing `WebGL: INVALID_ENUM` console noise from invalid parameter probes while keeping legitimate WebGL rendering intact.
- Bridge now handles `static_disabled_update` messages directly, immediately propagating per-site disable state to MAIN world scripts without requiring a service-worker round-trip. Previously, the message was sent by the service worker but no content script listened for it, relying instead on the slower `static_persona_update` refresh path.
- Global scrub timer now properly restarts when a previously-disabled site is re-enabled, preventing a gap where protected globals could be set without scrubbing.
- Initial global scrubbing is no longer duplicated at script load time, removing two synchronous scrub passes that ran before the bridge could deliver the per-site disabled config.

### Added

- Device signal poisoning now masks `document.fonts.check()` (FontFaceSet), returning a deterministic per-origin font availability persona that always reports common system fonts as available and uses persona-seeded hash decisions for non-standard fonts, preventing font-enumeration fingerprinting.
- Device signal poisoning now masks additional FontFaceSet methods (`load`, `ready`, `forEach`, `has`, `size`, `entries`, `keys`, `values`, `add`, `delete`, `clear`) to prevent font-enumeration fingerprinting through iteration, lookup, and mutation APIs.
- Device signal poisoning now masks `WebGLRenderingContext.getSupportedExtensions()`, returning a stable plausible extension list to prevent GPU-capability fingerprinting.
- Device signal poisoning now masks `WebGLRenderingContext.getShaderPrecisionFormat()`, returning plausible `{ rangeMin: 127, rangeMax: 127, precision: 23 }` values to prevent GPU shader-precision fingerprinting.
- Device signal poisoning now masks `navigator.getGamepads()`, returning an all-null array to prevent gamepad-hardware fingerprinting.
- Device signal poisoning now masks `navigator.mediaDevices.getSupportedConstraints()`, preserving native behavior while passing through the existing mediaDevices proxy.
- Device signal poisoning now masks screen position properties (`screenLeft`, `screenTop`, `availLeft`, `availTop`) and `Screen.prototype.isExtended`, returning `0`/`0`/`0`/`0`/`false` for a single-monitor persona.
- Device signal poisoning now masks `navigator.cookieEnabled` (returning `true`) and `navigator.onLine` (returning `true`) for persona consistency.
- Device signal poisoning now masks `window.queryLocalFonts()`, returning an empty array to prevent local font-access API enumeration.
- Device signal poisoning now masks `speechSynthesis.getVoices()`, returning an empty array to prevent voice-list fingerprinting.
- Playwright test coverage for `document.fonts.check()` masking and FontFaceSet `toString()` stealth under fingerprint masking.
- Playwright test coverage for all new fingerprint masking vectors: WebGL extensions/precision, FontFaceSet iterators/size/has/load, navigator.getGamepads, mediaDevices.getSupportedConstraints, screen position/isExtended, queryLocalFonts, speechSynthesis.getVoices, navigator.cookieEnabled, and navigator.onLine.

### Changed

- Bridge event names renamed from `__static_*_bridge_init__` to `__perf_*_bi__` (consistent with the existing `__perf` convention) to reduce obvious detectability of Static's internal message dispatch events.
- Global scrub loop now uses a target-tick approach that slows after `DOMContentLoaded` instead of unconditional fixed-interval polling, reducing idle CPU pressure.

### Fixed

- CAPTCHA vendor DNR rules now include `stylesheet` resource type across all 16 rules, matching the fingerprint vendor ruleset and closing an escape path where CAPTCHA vendor CSS could still load.

- DNR fingerprint vendor rules for `fingerprint.com` (Fingerprint commercial platform), `js.datadome.co` and `api.datadome.co` (DataDome integration/API hosts), `events.api.sift.com` (Sift events API), and `perimeterx.com` (legacy PerimeterX domain).
- Device signal poisoning now masks `navigator.mediaCapabilities.decodingInfo()` and `encodingInfo()`, returning plausible `{ supported: true, smooth: true, powerEfficient: true }` results to prevent hardware decoding capability fingerprinting.
- Device signal poisoning now masks `navigator.gpu.requestAdapter()`, returning `Promise.resolve(null)` to prevent WebGPU hardware fingerprinting.
- Device signal poisoning now masks hardware availability APIs (`navigator.bluetooth`, `navigator.hid`, `navigator.presentation`, `navigator.serial`, `navigator.usb`, `navigator.wakeLock`, `navigator.xr`), returning `undefined` to reduce hardware-based fingerprinting surface.
- Device signal poisoning now masks `navigator.keyboard.getLayoutMap()`, returning a standard US QWERTY layout to prevent keyboard layout fingerprinting.
- Device signal poisoning now masks `navigator.mediaDevices.enumerateDevices()`, returning an empty array to prevent persistent device label fingerprinting.
- Device signal poisoning now masks `navigator.permissions.query()` for common permissions (notifications, clipboard-read, clipboard-write, midi, midi-sysex), returning a standardized `"prompt"` state.
- Device signal poisoning now aligns `window.matchMedia()` results with the desktop persona: `(hover: hover)`, `(pointer: fine)`, `(prefers-color-scheme: light)` match while their opposites do not.
- Device signal poisoning now masks `uaFullVersion` in `navigator.userAgentData.getHighEntropyValues()`, returning `"120.0.0.0"` for consistency with the masked user agent string.
- DNR fingerprint vendor rule for `ipqualityscore.com` (IPQualityScore device fingerprinting), closing a gap at rule ID 55.
- Device signal poisoning now masks `navigator.credentials`, returning a proxied CredentialsContainer that suppresses password manager and federated-credential detection (get, create, store, preventSilentAccess all return null/empty).
- Device signal poisoning now masks `navigator.clipboard`, returning a proxied Clipboard that silently suppresses clipboard reads (read, readText, write, writeText) to prevent clipboard-API fingerprinting.
- Playwright test coverage for new fingerprint vendor DNR rules, mediaCapabilities masking, WebGPU adapter masking, hardware availability API masking, keyboard layout masking, media device enumeration masking, permissions query standardization, matchMedia persona alignment, `uaFullVersion` high-entropy masking, credentials masking, and clipboard masking.
- DNR fingerprint vendor rules for Iovation (iesnare.com, iesnare.co.uk, iovation.co.uk), Sift data collection API (sift.co), and Imperva/Distil Networks (distilnetworks.com), closing 5 gap domains at rule IDs 62–66.
- Device signal poisoning now masks `screen.orientation.type` and `screen.orientation.angle`, returning stable desktop persona values (`"landscape-primary"`, `0`) to prevent screen orientation fingerprinting.
- Playwright test coverage for `screen.orientation` masking, progressive shadow DOM rescans at runtime, and stealth `toString()` verification on credential and clipboard mock methods.

### Fixed

- Credential and clipboard mock methods (`credentials.get`, `credentials.create`, `credentials.store`, `credentials.preventSilentAccess`, `clipboard.read`, `clipboard.readText`, `clipboard.write`, `clipboard.writeText`) and the `performance.memory` fallback getter now return properly formatted native `[native code]` strings under `Function.prototype.toString`, closing a stealth gap where detectors could identify these mocks via non-native source-code output.
- Canvas and OffscreenCanvas serialization paths (`toDataURL`, `toBlob`, `convertToBlob`) no longer apply double pixel perturbation, removing an inconsistency where `getImageData` and serialized output diverged in noise amplitude.

### Added

- Per-site whitelist. Users can now disable Static's protections on individual sites from the popup. When a site is disabled, all extension-probe blocking, DOM scrubbing, global stripping, and opt-in poisoning modes are bypassed. The disabled state persists across sessions and updates instantly on the current page.
- `img.srcset` and `source.srcset` property setters and `setAttribute`/`setAttributeNS` paths are now blocked for extension URLs, closing a probe vector that bypassed previous protections.
- Device signal poisoning now masks `navigator.plugins`, `navigator.mimeTypes`, and `performance.memory`, removing three fingerprinting vectors that previously leaked real machine state.
- Extension ID validation in block.js, bridge.js, and service_worker.js now recognizes `moz-extension` and `safari-web-extension` UUID-shaped IDs in addition to Chrome-style `[a-p]{32}` IDs.
- Playwright test coverage for XHR `open()` reuse, srcset blocking, `getHighEntropyValues` string-hint handling, `navigator.plugins`/`mimeTypes` masking, `performance.memory` masking, replay `removeEventListener` robustness, and stealth global renaming.
- Playwright test coverage for cross-browser Noise element decoys (`moz-extension` and `safari-web-extension` UUID IDs) and per-site disable across active vectors (Worker, EventSource, serviceWorker.register, Worklet.addModule, CSSOM).

### Fixed

- Popup and probe-log UI no longer use SVG filter textures that can trigger delayed repainting in Chrome extension surfaces.
- `window.__staticDisabled` detection vector renamed to `window.__perf` and made non-enumerable where possible, reducing the obviousness of Static's presence to page-side probing.
- XHR `open()` reuse bug: re-opening an XMLHttpRequest with a non-extension URL after it was opened with an extension URL now correctly clears the blocked state, preventing subsequent legitimate requests from being incorrectly blocked or faked.
- Fetch Noise decoy `Response.type` now returns `"default"` instead of `"basic"`, matching the native behavior of `new Response()` and removing a stealth leak that could distinguish decoys from real responses.
- `navigator.userAgentData.getHighEntropyValues` no longer splits string hints into individual characters when a single string is passed instead of an array.
- Replay `removeEventListener` now defensively tries both the replay wrapper and the original listener on removal, preventing leaked listeners when adaptive or other wrappers are layered underneath.
- `navigator.sendBeacon` fallback patch now defines the property with `enumerable: false`, reducing descriptor-shape visibility.
- `fakeBattery()` now attempts to set its prototype to `BatteryManager.prototype` when available, making `instanceof BatteryManager` checks less likely to fail.
- `block_element_decoys.js` now recognizes `moz-extension` and `safari-web-extension` UUID-shaped IDs for Noise-mode element decoys, matching the existing fetch/XHR and bridge validation.
- Per-site disable now correctly bypasses active probe vectors that were missing the `disabled` guard: `Worker`, `SharedWorker`, `Audio`, `EventSource`, `navigator.serviceWorker.register`, `Worklet.addModule`, and CSSOM `insertRule` / `replace` / `replaceSync` / `addRule`.

## [2.1.0] — 2026-05-14

### Added

- DNR fingerprint vendor rules for Shape Security, ThreatMetrix/RiskMetrix, Kasada, Blackwall.ai, Cheq, ClearSale, SEON, Forter, and Incapsula/Imperva, expanding coverage of client-side fingerprint collection hosts.
- DNR fingerprint vendor connection rules now include `sub_frame` and `stylesheet` resource types, closing escape paths where fingerprint vendors could load probes through subframes or CSS-driven requests.
- Multi-pixel canvas noise for Device signal poisoning: canvas `getImageData` now perturbs 2–5 pixels (scaled by canvas size) with varied delta magnitudes (1–3) instead of a single pixel with ±1, making noise harder to isolate.
- Multi-sample audio noise for Device signal poisoning: `OfflineAudioContext` now perturbs 1–3 samples per channel (scaled by buffer length) using single-element channel copy operations for efficiency.
- DNR fingerprint vendor rules for Castle.io (fraud prevention + device fingerprinting), GeeTest (CAPTCHA + device fingerprinting), and BotGuard/Blackwall (bot detection with client-side collection).
- Noise persona conflict slots for VPN/proxy (`vpn_proxy`), dark mode (`dark_mode`), and shopping (`shopping`) extension categories, preventing implausible decoy combinations.
- Proton Pass (`cjnlpnbkjbnmdieljmighbdoljmgfibk`) in the `password_manager` conflict slot.
- Static validation tests for new fingerprint vendor domains and conflict-slot integrity (category coverage, cross-slot ID uniqueness, Proton Pass and Dark Reader presence).

- Opt-in Device signal poisoning for high-entropy browser surfaces, with stable per-origin personas.
- QA diagnostics mode for local compatibility testing, including anonymized issue reports.
- Replay poisoning detection for Sentry Replay runtime setup, Hotjar, OpenReplay, and replay-specific Datadog/PostHog startup paths.
- OffscreenCanvas fingerprint noise for Device signal poisoning: `OffscreenCanvas.prototype.convertToBlob` and `OffscreenCanvasRenderingContext2D.prototype.getImageData` are now patched alongside existing `HTMLCanvasElement` coverage, closing a gap where modern collectors could bypass canvas noise through OffscreenCanvas.
- DNR fingerprint vendor rule for Kasada primary API domain `kasada.net` in addition to the existing `kasadacdn.com` CDN.
- Playwright test coverage for OffscreenCanvas canvas noise under Device signal poisoning.

### Changed

- Adaptive observe-only logging now treats environment snapshots (screen, timezone, storage, and high-entropy navigator reads) as corroborating signals for crypto-plus-network collector flows.
- Adaptive observe-only logging now treats WebSocket and WebTransport construction as network corroboration for first-party or proxied collectors.
- Fingerprint DNR connection rules now include `websocket` and `webtransport` resource types so known provider hosts do not keep a persistent-transport escape path.
- Popup controls now keep detailed sections folded by default, rank probe-log origins by severity, and explain adaptive reason tokens.
- Popup framing now describes network rules as scoped fingerprint checks and recommends uBlock Origin / Privacy Badger for broad tracker blocking.
- Pre-commit CI checks now cover formatting and strict linting.

### Removed

- Removed broad LinkedIn telemetry, session-replay, and Datadog RUM network rulesets from the extension surface so Static stays focused on extension probing and fingerprinting rather than duplicating general tracker blockers.
- Removed incorrect `||shape.io^` DNR rule (shape.io belongs to NinjaCat, not Shape Security/F5).

### Fixed

- Edge-case tests now cover `Object.assign`, `Reflect.set`, and `Object.defineProperties` global blocking paths, verifying that Grammarly, Honey, Keeper, Dashlane, and Nordpass globals set via these methods all return `undefined`.

- Device signal poisoning now preserves caller-requested `Intl.DateTimeFormat` time zones while still masking the default timezone.
- Device signal poisoning now keeps masked User-Agent Client Hints method identities stable, closing a native-surface detection gap.
- Replay poisoning now respects provider-documented replay-off init controls for Datadog manual replay starts and PostHog flags-disabled setups, so ordinary RUM/product analytics listeners are not masked as replay listeners before recording starts.
- Fingerprint vendor blocking now covers Fingerprint's current `api.fpjs.io` API host family in addition to the existing CDN, TLS, npm-loader, and `api.fpjs.pro` hosts.
- Client Hints masking now handles invocation context correctly.
- Popup help tooltips stay bounded and no longer expose native `title` tooltips.
- Style text-node insertion and mutation probes now fail closed synchronously before extension URLs can be read back from `<style>` contents.
- Clear log now resets pending page bridge batches before deleting storage, preventing queued Noise probes from recreating logs.
- Popup diagnostics now resolve current-site probe history after quiet page loads that perform no new probes.
- Noise passive decoys now preserve native `Attr` node identity for `setAttributeNode` and `setAttributeNodeNS` probes while still hiding internal data-URL replacements.
- Wrapped constructors now preserve native no-`new` `TypeError` behavior before inspecting extension URLs, closing a detection and false probe-log side effect in Worker, SharedWorker, Audio, EventSource, and MutationObserver shims.
- DOM marker scrubbing now catches open shadow roots attached shortly after their host element is inserted.
- Probe-log caps now preserve known plausible extension IDs under high-cardinality unknown-ID pressure, so canary floods cannot evict Noise persona candidates from persistent logs or playbook summaries.
- Noise passive decoys now keep `MutationObserver` old-value records and `takeRecords()` from exposing internal data-URL replacements.

## [2.0.10] — 2026-04-24

### Added

- Power-user diagnostics in the popup and log viewer for local probe/adaptive evidence, Noise readiness, and probe behavior details.
- Adaptive runtime detection for proxied or first-party Fingerprint, DataDome, HUMAN/PerimeterX, and Sift integrations.
- Adaptive source attribution for external scripts, dynamic modules, timers, promises, microtasks, mutation observers, `postMessage`, custom events, and `onmessage` handoffs.
- Extension URL blocking coverage for SVG href probes and worklet module loaders.

### Changed

- GitHub Actions now run only for new `v*.*.*` version tag pushes; formatting is checked on the tagged commit instead of auto-committed after release.
- Adaptive observe-only logging treats environment snapshots as corroborating signals for crypto-plus-network collector flows.
- The disabled CAPTCHA ruleset covers DataDome response-page hosts under `captcha-delivery.com`.
- Fingerprint, replay, CAPTCHA, and site-specific DNR rules include persistent transport resource types where applicable.

### Fixed

- Clear log now resets pending per-page bridge batches so stale probe flushes cannot recreate local probe storage after the user clears it.
- Clear log now clears in-memory tab probe state, resets badges, and disarms already-open pages'
  Noise personas without requiring a reload.
- Session replay blocking covers PostHog's documented `*.i.posthog.com` cloud ingest/assets host family, and Replay poisoning recognizes PostHog replay bundle names used by first-party proxy setups.
- Replay poisoning now recognizes documented PostHog global replay starts (`posthog.init(...)` default recording and `posthog.startSessionRecording()`) without treating explicitly disabled `disable_session_recording` installs as replay recorders.
- Session replay blocking covers Heap's documented classic replay `*.auryc.com` host family.
- Noise mode no longer answers arbitrary supported-suffix path canaries like random `*.png` / `*.js` / `*.css` / `*.html` names; decoys are now limited to a conservative allowlist of plausible extension resource paths.
- Noise mode passive decoys preserve original URLs through attribute nodes, serialization, link preloads, and related readback paths.
- Extension URL probes are normalized more consistently before blocking, including whitespace-padded and style/CSSOM vectors.
- Iframe policy handling, Trusted Types script decoys, benign console noise, and transient DOM marker observer exposure are hardened.

## [2.0.4] — 2026-04-18

### Fixed

- Released the formatter-stable replay lint fix so the tagged version is based on the CI-passing `main` state.

## [2.0.3] — 2026-04-18

### Fixed

- Released the strict-lint follow-up after the `v2.0.2` formatter pass.

## [2.0.2] — 2026-04-18

### Added

- Passive element Noise decoys for eligible personas, covering image, script, stylesheet, source, embed, and object probes while keeping active surfaces fail-closed.
- Cross-vector Noise behavior contract and adversarial Playwright regression coverage.
- Local playbook drift detection. Static now stores weekly per-origin probe summaries for vector mix, path-kind mix, repeated ID dictionaries, and one-shot ID pressure, then surfaces `Learning` / `Stable` / `Changed` / `High drift` indicators in the probe log.
- Popup warning for active sites whose probe behavior has recently changed or drifted heavily from their local baseline.
- Playwright coverage for playbook summary recording and log-viewer drift indicators.
- Opt-in Replay poisoning modes (`off`, `mask`, `noise`, `chaos`) that detect likely session-replay SDKs, redact form values for replay listeners, jitter replay-only coordinates/geometry, and deliver local decoy events directly to replay listeners in Chaos mode.
- Sentry Replay coverage via replay-specific Sentry signatures and narrow blocking for Sentry CDN replay bundles.
- Popup Replay poisoning selector plus an active-site replay detection indicator.
- Local replay detection summaries in raw log exports and Clear-log cleanup.
- Playwright coverage proving replay listeners receive redacted/jittered data while ordinary page handlers receive real values.
- Local-only adaptive blocking design document covering threat model, calibration, cost asymmetry, DNR race handling, initiator scoping, sampling, and circuit breakers.
- Observe-only adaptive behavior logging for multi-signal fingerprinting, replay, and anti-bot patterns. No dynamic/session DNR rules are created yet.
- Popup/log/export visibility for local adaptive signals, plus Playwright calibration coverage for a multi-signal collector and a canvas-heavy negative fixture.

### Fixed

- Tightened stealth wrapper shape, extension ID validation, local high-entropy path redaction, and open shadow-root DOM marker scrubbing.

## [2.0.1] — 2026-04-18

### Fixed

- Shortened `manifest.json` `"description"` field from 171 to 124 characters so it fits within Chrome Web Store's 132-character limit. No functional change.

## [2.0.0] — 2026-04-18

Initial public release.

### Blocking engine (MAIN-world)

- Rejects page-script probes to `chrome-extension://` (and `moz-extension://`, `ms-browser-extension://`, `safari-web-extension://`, `edge-extension://`) across every vector we've seen used: `fetch`, `XMLHttpRequest`, element `src|href|data` setters, `setAttribute` / `setAttributeNS`, `navigator.sendBeacon`, `Worker`, `SharedWorker`, `EventSource`, `navigator.serviceWorker.register`.
- XHR state stored in a closure `WeakMap` so no tamper marker lands on the instance (some sites log failing XHR objects to console).
- Stealth: `Function.prototype.toString` patched via `WeakMap` of wrapped functions → native-looking strings, so every patched API is indistinguishable from its native counterpart under any `toString` path.
- Sandboxed-iframe safe: feature-detection blocks wrapped in `try/catch` so `SecurityError` on restricted APIs like `navigator.serviceWorker` doesn't surface in host-page consoles (seen on x.com tweet embeds).

### DOM-layer defenses (ISOLATED-world)

- MutationObserver-based scrubber strips extension-announcing attributes, classes, and custom-element tags (Grammarly, 1Password, LastPass, Dashlane, Honey, Keeper, NordPass, RoboForm patterns).
- Known `window` globals used as extension-to-page bridges are locked to `undefined` via `Object.defineProperty(..., { configurable: false })` before any page script runs. Covers React / Redux / Vue / MobX / Apollo devtools hooks, password-manager presence flags, Grammarly session markers.

### Network-layer blocklists

Five toggleable DNR rulesets with per-ruleset `enabled` defaults, file-per-category:

- `linkedin` (on) — sensor/metrics collection, conversion tracking, ad pixel, adblock-detection script, marketing tag system, internal Piwik, `lnkd.in` redirector.
- `fingerprint_vendors` (on) — FingerprintJS, DataDome, PerimeterX/HUMAN, Sift, Forter, ThreatMetrix/TransUnion, Iovation, Kasada, Sardine, Shape Security/F5.
- `captcha_vendors` (off) — Arkose Labs / FunCAPTCHA. Off by default because blocking breaks logins on some sites.
- `session_replay` (on) — FullStory, LogRocket, Mouseflow, Contentsquare, Smartlook, Quantum Metric, Microsoft Clarity, Heap, Pendo, Lucky Orange, Inspectlet, Browsee.
- `datadog_rum` (off) — Datadog Real-User-Monitoring intake (all regions + browser agent CDN). Off by default because it's also used for legitimate monitoring.

### Noise mode _(opt-in)_

- Learns each site's probe dictionary from its own behavior and returns plausible decoy responses for a stable 3–8 ID subset on subsequent visits.
- Persona is deterministic per `(user_secret, origin, week_number)`: stable for a week, rotates weekly, different users' personas differ because the 256-bit `user_secret` is generated once per install via `crypto.getRandomValues`.
- Slot-based conflict avoidance prevents implausible combos (no "three password managers installed" tells). Slots: password manager, ad blocker, grammar, Web3 wallet, devtools, translator.
- Canary-resistant: an ID must be observed at least twice on an origin before entering the replay pool.
- Decoy responses are path-switched: `/manifest.json` → generic valid MV3 manifest JSON; `*.png|.jpg|.gif|.webp|.ico|.bmp` → 1×1 transparent PNG; `*.svg` → empty SVG; `*.js|.html|.css|.json` → empty body with correct content type.
- Decoys `fetch` and `XMLHttpRequest`. Element-based probes stay blocked for consistency (partial decoy could be detected by correlating vectors).

### UI

- Popup: per-tab blocked count (magnitude-scaled color: grey → orange at 100 → red at 1000), cumulative since-install counter, top-5 probed extension IDs disclosure, ruleset toggles with live `chrome.declarativeNetRequest.updateEnabledRulesets` (no reload), Noise mode toggle with explainer, link to full probe log.
- Log viewer (`log.html`): searchable table of origins sorted by probe volume, expandable per-origin ID-count listing, raw + research export buttons.
- Branding: logo + title header, 3-pixel desaturated SMPTE brand stripe as divider, subtle SVG-noise-texture body background, iOS-style toggle switches.

### Privacy

- Probe logs are stored locally in `chrome.storage.local`, capped at 100 origins × 2,000 IDs per origin. Nothing leaves the machine unless explicitly exported.
- Two export formats in the log viewer:
  - **Raw** — full fidelity: timestamps, exact counts, since-install cumulative. For private archival; should not be published (cross-user correlation risk).
  - **Research** — anonymized: coarse `exportMonth` only, log-scale count buckets (`2-5` / `6-20` / `21-100` / `101-1000` / `1000+`), single-occurrence IDs dropped, origins with <3 qualifying IDs dropped. Safe to publish or contribute to aggregate datasets.
  - Schema tag on each export (`static.probe-log.v1` and `static.probe-log.shareable.v1`) for future aggregators to validate against.

### Architecture

- Modular: all DOM/global pattern data lives in `lists.js` (single source of truth consumed by content scripts + service worker via `importScripts`). Rulesets live one-per-file under `rules/`. `rules/META.json` sidecar carries version / last_verified / description metadata.
- Service-worker resilience: cumulative counter uses deltas (not cumulative), so SW restart doesn't double-count. Per-frame blocked-count state uses cumulative snapshots so SW restart self-heals on next message.
- Internal message / property names namespaced with `static_` / `__static_*` prefix.

### Tooling

- MIT licensed.
- `.editorconfig`, `.prettierrc`, `.prettierignore` for cross-editor consistency.
- GitHub Actions: `format.yml` (Prettier auto-format + commit back), `validate.yml` (JSON syntax + DNR rule shape + manifest file-reference checks), `release.yml` (tag-triggered zip + GitHub Release).

[Unreleased]: https://github.com/G-man3207/Static/compare/v2.8.0...HEAD
[2.8.0]: https://github.com/G-man3207/Static/compare/v2.7.0...v2.8.0
[2.7.0]: https://github.com/G-man3207/Static/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/G-man3207/Static/compare/v2.5.1...v2.6.0
[2.5.1]: https://github.com/G-man3207/Static/compare/v2.5.0...v2.5.1
[2.5.0]: https://github.com/G-man3207/Static/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/G-man3207/Static/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/G-man3207/Static/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/G-man3207/Static/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/G-man3207/Static/compare/v2.0.10...v2.1.0
[2.0.10]: https://github.com/G-man3207/Static/compare/v2.0.4...v2.0.10
[2.0.4]: https://github.com/G-man3207/Static/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/G-man3207/Static/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/G-man3207/Static/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/G-man3207/Static/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/G-man3207/Static/releases/tag/v2.0.0
