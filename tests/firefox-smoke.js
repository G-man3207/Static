#!/usr/bin/env node
// tests/firefox-smoke.js — Selenium feature tests for the Firefox package.
//
// Exercise the default per-site scout, protection and Every-site pause on
// loopback, then check the optional masks and the popup in the same profile.
//
// Run via:
//   xvfb-run -a node tests/firefox-smoke.js [path-to-firefox-zip]
//
// Requirements: geckodriver on PATH, Firefox installed, xvfb for headless.
// The script builds the Firefox zip if no path is provided.

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const os = require("node:os");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { execFileSync } = require("child_process");
const { hotjarFixtureFiles } = require("./helpers/hotjar-fixtures");
const profile = require("./helpers/ua-profile");
const addonId = require("../manifest.json").browser_specific_settings.gecko.id;

const CHROME_TOKEN = `Chrome/${profile.uaFullVersion}`;
const SITE = "chosen.test";
const OTHER = "other.test";
const VENDOR = "fixture.fpjs.io"; // fingerprint_vendors rule 1
const TIMEOUT = 10_000;

// --- Helpers ---

function log(msg) {
  // Flush so a timeout still shows progress.
  process.stdout.write(`[firefox-smoke] ${msg}\n`);
}

function fail(msg) {
  throw new Error(msg);
}

/** Locate a Firefox binary on this system. */
function findFirefoxBinary() {
  const candidates = [
    "/opt/firefox/firefox",
    "/usr/bin/firefox",
    "/usr/bin/firefox-esr",
    "/snap/bin/firefox",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // Try PATH.
  try {
    return execFileSync("which", ["firefox"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

// Firefox resolves all three names to this server. Use distinct registrable
// sites: a pause on a bare IP does not exercise the domain allow rules.
async function startTestServer() {
  const requests = new Map();
  const server = http.createServer((req, res) => {
    requests.set(req.url, req.headers);
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><title>Smoke</title><body>
        <script src="http://${VENDOR}:${req.socket.localPort}/vendor.js"
                onerror="document.body.dataset.vendor = 'error'"></script>`);
    } else if (req.url === "/vendor.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end("document.body.dataset.vendor = 'loaded';");
    } else if (Object.hasOwn(hotjarFixtureFiles, req.url)) {
      const type = req.url.endsWith(".js") ? "application/javascript" : "text/html";
      res.writeHead(200, { "Content-Type": type });
      res.end(hotjarFixtureFiles[req.url]);
    } else {
      res.writeHead(404).end();
    }
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, requests, origin: (host) => `http://${host}:${address.port}` };
}

async function verifyPopup(driver, extUuid) {
  await driver.get(`moz-extension://${extUuid}/popup.html`);
  // The static popup shell already mentions blocked probes. Wait for the
  // worker's actual mode to render, too.
  await driver.wait(
    () =>
      driver.executeScript(`
        return document.getElementById("mode-always").getAttribute("aria-pressed") === "true" &&
          /probes blocked/i.test(document.body.innerText);
      `),
    TIMEOUT,
    "Popup did not render Every-site mode and blocked probe status"
  );
  log("Popup rendered live protection status — OK");
}

/**
 * Assert MAIN-world scripts injected (globals scrub + fetch probe block).
 *
 * Globals probe runs inside a classic <script> tag so it executes in the page's
 * true MAIN world. Firefox WebDriver's executeScript uses Xray wrappers that can
 * call the pristine Object.defineProperty and falsely look like a miss.
 */
async function verifyContentScripts(driver) {
  const globalsProbe = await driver.executeScript(`
    const script = document.createElement("script");
    script.textContent = [
      "(function () {",
      "  try {",
      '    Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {',
      "      value: { __static_smoke: true },",
      "      configurable: true,",
      "      writable: true,",
      "      enumerable: false",
      "    });",
      '    window.__static_smoke_globals = {',
      "      ok: true,",
      "      typeofHook: typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__,",
      "      definePropertyLooksNative: Function.prototype.toString",
      "        .call(Object.defineProperty)",
      '        .indexOf("[native code]") !== -1',
      "    };",
      "  } catch (e) {",
      '    window.__static_smoke_globals = {',
      "      ok: false,",
      "      error: String(e && e.message ? e.message : e)",
      "    };",
      "  }",
      "})();",
    ].join("\\n");
    document.documentElement.appendChild(script);
    script.remove();
    const result = window.__static_smoke_globals;
    try {
      delete window.__static_smoke_globals;
    } catch (_) {}
    return result;
  `);
  log(`Globals probe: ${JSON.stringify(globalsProbe)}`);
  if (!globalsProbe || !globalsProbe.ok) {
    fail(`Content-script globals probe failed: ${JSON.stringify(globalsProbe)}`);
  }
  if (globalsProbe.typeofHook !== "undefined") {
    fail(
      "MAIN-world content scripts did not inject: " +
        `__REACT_DEVTOOLS_GLOBAL_HOOK__ is ${globalsProbe.typeofHook} (expected undefined). ` +
        "block_globals.js should have scrubbed the assignment."
    );
  }
  if (!globalsProbe.definePropertyLooksNative) {
    fail("Object.defineProperty toString lost native stealth appearance");
  }
  log("MAIN-world content scripts injected — OK");

  // fetch is looked up on the page global, so WebDriver sees Static's patch.
  const fetchProbe = await driver.executeScript(`
    return fetch("chrome-extension://nngceckbapebfimnlniiiahkandclblb/manifest.json").then(
      () => ({ status: "resolved" }),
      (e) => ({ status: "rejected", name: e && e.name, message: e && e.message })
    );
  `);
  log(`Fetch probe: ${JSON.stringify(fetchProbe)}`);
  if (fetchProbe.status !== "rejected") {
    fail(`Expected chrome-extension fetch to be rejected, got: ${JSON.stringify(fetchProbe)}`);
  }
  if (fetchProbe.name !== "TypeError") {
    fail(`Expected TypeError from blocked fetch, got ${fetchProbe.name}: ${fetchProbe.message}`);
  }
  if (!/failed to fetch/i.test(fetchProbe.message || "")) {
    fail(`Expected "Failed to fetch" message, got: ${fetchProbe.message}`);
  }
  log("Extension-scheme fetch probe blocked — OK");
}

function createFirefoxDriver(extUuid) {
  let webdriver;
  let firefox;
  try {
    webdriver = require("selenium-webdriver");
    firefox = require("selenium-webdriver/firefox");
  } catch {
    fail("selenium-webdriver not installed. Run: npm install --save-dev selenium-webdriver");
  }

  const firefoxBinary = findFirefoxBinary();
  if (!firefoxBinary) {
    fail("Firefox binary not found. Install Firefox or set PATH.");
  }
  log(`Firefox binary: ${firefoxBinary}`);

  // Firefox 153+ restricts WebDriver navigation to http(s)/file/blob/about:blank
  // unless system access is enabled (Mozilla bug 1579790). Firefox 159 dropped
  // --remote-allow-system-access, so set the environment variable before
  // geckodriver spawns Firefox to allow the moz-extension:// pages.
  process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS = "1";

  const options = new firefox.Options();
  options.setBinary(firefoxBinary);
  // Pin this add-on's internal URL in the temporary profile. Never guess which
  // moz-extension:// entry in about:debugging belongs to the package under test.
  options.setPreference("extensions.webextensions.uuids", JSON.stringify({ [addonId]: extUuid }));
  options.setPreference("network.dns.localDomains", [SITE, OTHER, VENDOR].join(","));
  options.setPreference("network.proxy.type", 0);
  // Extensions are unreliable in Firefox headless — CI wraps with xvfb-run.
  options.setPreference("extensions.autoDisableScopes", 0);
  options.setPreference("extensions.enabledScopes", 15);
  options.setPreference("browser.startup.homepage_override.mstone", "ignore");
  options.setPreference("browser.startup.page", 0);
  options.setPreference("browser.shell.checkDefaultBrowser", false);
  options.setPreference("browser.aboutwelcome.enabled", false);
  options.addArguments("--no-remote");

  const service = new firefox.ServiceBuilder().addArguments("--log", "debug");
  return new webdriver.Builder()
    .forBrowser("firefox")
    .setFirefoxOptions(options)
    .setFirefoxService(service)
    .build();
}

// Send the same messages as the sites page and popup. The reply comes after
// the worker has applied both the content scripts and the network rules.
async function send(driver, type, fields = {}) {
  const reply = await driver.executeScript("return browser.runtime.sendMessage(arguments[0])", {
    type,
    ...fields,
  });
  if (type === "static_get_sites_overview") {
    assert.equal(reply.protectionError, null);
  } else {
    assert.equal(reply?.ok, true, `${type} failed: ${JSON.stringify(reply)}`);
  }
  return reply;
}

// Read inside the page, not through WebDriver's native navigator wrappers.
function pageIdentity(driver) {
  return driver.executeScript(`
    const script = document.createElement("script");
    script.textContent = "window.__identity = {ua: navigator.userAgent, vendor: navigator.vendor}";
    document.documentElement.appendChild(script);
    script.remove();
    return window.__identity;
  `);
}

async function visit(driver, fixture, host, blockVendor) {
  const origin = fixture.origin(host);
  // Test independent top-level visits. A navigation directly from a paused
  // page can itself match Firefox's initiator-scoped allow rule.
  await driver.get("about:blank");
  fixture.requests.clear();
  await driver.get(origin);
  assert.equal(await driver.getTitle(), "Smoke");
  const headers = fixture.requests.get("/");
  assert.equal(headers?.host, new URL(origin).host);

  // A script error alone could be a DNS or server failure. Require the exact
  // same script to execute and reach loopback on the unprotected visits.
  const vendor = fixture.requests.get("/vendor.js");
  if (blockVendor) assert.equal(vendor, undefined, `${host}: vendor reached the server`);
  else {
    assert.equal(
      vendor?.host,
      new URL(fixture.origin(VENDOR)).host,
      `${host}: vendor did not reach the server`
    );
  }
  const result = await driver.executeScript("return document.body.dataset.vendor");
  assert.equal(result, blockVendor ? "error" : "loaded", `${host}: vendor script`);
  log(
    `${host}: vendor ${blockVendor ? "blocked" : "allowed"}, User-Agent ${headers["user-agent"]}, Sec-CH-UA ${headers["sec-ch-ua"] || "absent"}`
  );
  return headers;
}

async function checkProtected(driver, fixture, host, { perSite = false } = {}) {
  const headers = await visit(driver, fixture, host, true);
  const ua = headers["user-agent"];
  assert.ok(ua.includes(CHROME_TOKEN), `Unexpected User-Agent: ${ua}`);
  assert.equal(
    headers["sec-ch-ua"],
    profile.brands.map(({ brand, version }) => `"${brand}";v="${version}"`).join(", ")
  );
  assert.equal(headers["sec-ch-ua-mobile"], "?0");
  assert.equal(headers["sec-ch-ua-full-version"], `"${profile.uaFullVersion}"`);
  // In Every-site mode the first navigation can use a global profile until
  // the bridge requests the origin's own persona. Per-site rules are ready
  // before navigation and must agree exactly with the page once configured.
  await driver.wait(
    async () => {
      const page = await pageIdentity(driver);
      return perSite ? page.ua === ua : page.ua.includes(CHROME_TOKEN);
    },
    TIMEOUT,
    `${host}: navigator.userAgent did not match the protected profile`
  );
}

async function checkNative(driver, fixture, host, nativeUA) {
  const headers = await visit(driver, fixture, host, false);
  assert.equal(headers["user-agent"], nativeUA, `${host}: native User-Agent`);
  assert.equal((await pageIdentity(driver)).ua, nativeUA, `${host}: native navigator`);
  assert.deepEqual(
    Object.keys(headers).filter((key) => key.startsWith("sec-ch-ua")),
    []
  );
}

async function verifyOptionalMasks(driver, origin) {
  await driver.get(`${origin}/hotjar-replay.html`);
  await driver.wait(
    async () => (await pageIdentity(driver)).vendor === "Google Inc.",
    TIMEOUT,
    "Fingerprint mask did not replace Firefox's native navigator.vendor"
  );
  const input = await driver.findElement({ id: "secret" });
  const value = "firefox@example.com";
  await input.sendKeys(value);
  const observed = await driver.executeScript(`return {
    app: window.__hotjarAppValues.at(-1),
    replay: window.__hotjarReplayRecords.at(-1).value,
  }`);
  assert.deepEqual(observed, { app: value, replay: "redacted@example.invalid" });
  log("Device mask applied; only the replay listener saw redacted input — OK");
}

async function verifyProtection(driver, fixture, extUuid, nativeUA) {
  await driver.get(`moz-extension://${extUuid}/sites.html`);
  const sitesTab = await driver.getWindowHandle();
  const initial = await send(driver, "static_get_sites_overview");
  assert.equal(initial.mode, "per_site", "Fresh installs must default to per-site");
  assert.deepEqual(initial.protected, []);
  await driver.wait(
    () =>
      driver.executeScript(`
        return !!document.querySelector('#mode-per-site[type="radio"]:checked') &&
          !!document.querySelector('#mode-always[type="radio"]:not(:checked)');
      `),
    TIMEOUT,
    "Sites page did not render both mode radios with per-site selected"
  );

  await driver.switchTo().newWindow("tab");
  const pageTab = await driver.getWindowHandle();
  await checkNative(driver, fixture, SITE, nativeUA);
  await driver.switchTo().window(sitesTab);
  await driver.wait(
    async () => {
      const { seen } = await send(driver, "static_get_sites_overview");
      return seen.some(
        (row) => row.site === SITE && row.evidence?.vendorKeys.includes("fingerprintjs")
      );
    },
    TIMEOUT,
    `Scout did not observe the allowed FingerprintJS fixture on ${SITE}`
  );
  log("Default scout recorded the vendor without blocking it — OK");

  log("Protecting one site; the other must remain undecided…");
  await send(driver, "static_set_site_decision", { site: SITE, state: "on" });
  await driver.switchTo().window(pageTab);
  await checkProtected(driver, fixture, SITE, { perSite: true });
  await checkNative(driver, fixture, OTHER, nativeUA);

  await driver.switchTo().window(sitesTab);
  log("Switching to Every-site protection…");
  await send(driver, "static_set_protection_mode", { mode: "always" });
  await driver.switchTo().window(pageTab);
  await checkProtected(driver, fixture, OTHER);
  await verifyContentScripts(driver);

  await driver.switchTo().window(sitesTab);
  const origin = fixture.origin(OTHER);
  log(`Pausing ${origin}; ${SITE} must stay protected…`);
  await send(driver, "static_set_site_disabled", { origin, disabled: true });
  await driver.switchTo().window(pageTab);
  await checkNative(driver, fixture, OTHER, nativeUA);
  await checkProtected(driver, fixture, SITE);

  await driver.switchTo().window(sitesTab);
  log(`Resuming ${origin}…`);
  await send(driver, "static_set_site_disabled", { origin, disabled: false });
  await driver.switchTo().window(pageTab);
  await checkProtected(driver, fixture, OTHER);

  await driver.switchTo().window(sitesTab);
  await send(driver, "static_set_fingerprint", { mode: "mask" });
  await send(driver, "static_set_replay", { mode: "mask" });
  await driver.switchTo().window(pageTab);
  await verifyOptionalMasks(driver, origin);
  await verifyPopup(driver, extUuid);
}

async function runSession(zipPath) {
  const extUuid = randomUUID();
  const driver = await createFirefoxDriver(extUuid);
  let fixture;
  try {
    const nativeUA = await driver.executeScript("return navigator.userAgent");
    log("Installing extension as temporary add-on…");
    assert.equal(await driver.installAddon(zipPath, true), addonId);
    fixture = await startTestServer();
    await verifyProtection(driver, fixture, extUuid, nativeUA);
    log("All Firefox feature checks passed.");
  } finally {
    fixture?.server.close();
    await driver.quit();
  }
}

async function main() {
  if (process.argv[2]) return runSession(process.argv[2]);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "static-fxsmoke-"));
  try {
    const zipPath = path.join(tmpDir, "firefox.zip");
    execFileSync(process.execPath, [path.join(__dirname, "../build-firefox.js"), zipPath]);
    await runSession(zipPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
