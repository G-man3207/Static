const fs = require("node:fs");
const path = require("node:path");
const { PACKAGE_FILES } = require("../build-zip");
const { extensionPath, launchExtension, setStorage, tabIdForUrl } = require("./helpers/extension");
const { uaFullVersion } = require("./helpers/ua-profile");
const { expect, test } = require("./helpers/extension-fixture");
const { startFixtureServer } = require("./helpers/server");

const SYNTHETIC_UA =
  /^Mozilla\/5\.0 \((?:Windows NT 10\.0; Win64; x64|Macintosh; Intel Mac OS X 10_15_7|X11; Linux x86_64)\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.\d+\.\d+\.\d+ Safari\/537\.36$/;

const realVersionToken = (ua) => {
  const match = String(ua).match(/Chrome\/(\d+)/);
  return match && match[1] !== uaFullVersion.split(".")[0] ? match[1] : null;
};

test("default settings hide the user agent from page scripts and Client Hints", async ({
  extension,
}) => {
  const server = await startFixtureServer({
    "/blank.html": `<!doctype html><title>ua</title>
<script>window.__earlyUa = navigator.userAgent;</script>`,
  });
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(300);

  const native = await extension.serviceWorker.evaluate(() => navigator.userAgent);
  const seen = await page.evaluate(async () => {
    const high =
      navigator.userAgentData && navigator.userAgentData.getHighEntropyValues
        ? await navigator.userAgentData.getHighEntropyValues([
            "uaFullVersion",
            "fullVersionList",
            "platform",
          ])
        : null;
    return {
      early: window.__earlyUa,
      ua: navigator.userAgent,
      platform: navigator.platform,
      high,
    };
  });
  expect(seen.early).toMatch(SYNTHETIC_UA);
  expect(seen.early).toContain(`Chrome/${uaFullVersion}`);
  expect(seen.early).not.toBe(native);
  expect(seen.ua).toMatch(SYNTHETIC_UA);
  expect(seen.ua).toContain(`Chrome/${uaFullVersion}`);
  expect(seen.ua).not.toBe(native);
  expect(["Win32", "MacIntel", "Linux x86_64"]).toContain(seen.platform);
  const realMajor = realVersionToken(native);
  if (seen.high) {
    expect(seen.high.uaFullVersion).toBe(uaFullVersion);
    expect(JSON.stringify(seen.high.fullVersionList)).toContain(uaFullVersion);
    if (realMajor) expect(JSON.stringify(seen.high)).not.toContain(realMajor);
  }

  await page.reload();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => navigator.userAgent)).toBe(seen.ua);
  await server.close();
});

test("a paused origin sees the native user agent", async ({ extension }) => {
  const server = await startFixtureServer({
    "/blank.html": "<!doctype html><title>ua</title>",
  });
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  const page = await extension.context.newPage();
  const baseline = await extension.context.newPage();
  await baseline.goto("about:blank");
  const native = await baseline.evaluate(() => navigator.userAgent);
  await page.goto(server.url("/blank.html"));
  const seen = await page.evaluate(() => navigator.userAgent);
  expect(seen).toBe(native);
  await server.close();
});

// Change only the profile in a disposable extension, not the checkout. Use a
// non-zero build to distinguish full-version hints from major-only brands.
test("a version bump reaches navigator, both site header rules and the popup", async ({
  server,
}, testInfo) => {
  const extensionDir = testInfo.outputPath("extension");
  for (const file of PACKAGE_FILES) {
    const target = path.join(extensionDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(extensionPath, file), target);
  }
  const version = "198.1.2.3";
  const profile = path.join(extensionDir, "ua_profile.js");
  const source = fs.readFileSync(profile, "utf8");
  fs.writeFileSync(profile, source.replace(uaFullVersion, version));

  const extension = await launchExtension({ extensionDir });
  try {
    const host = new URL(server.origin).hostname;
    await setStorage(extension, {
      protection_mode: "per_site",
      site_decisions: { [host]: { state: "on" } },
    });
    const page = await extension.context.newPage();
    await page.goto(server.url("/blank.html"));
    const tabId = await tabIdForUrl(extension, page.url());
    const popup = await extension.context.newPage();
    await popup.goto(`chrome-extension://${extension.extensionId}/popup.html?tabId=${tabId}`);
    await expect(popup.locator("#profile-summary")).toHaveText("User agent scrubbed");
    const preview = popup
      .locator("#exposed-profile .diagnostic-row")
      .filter({ hasText: "User agent" });
    const ua = await preview.locator(".diagnostic-value").textContent();
    expect(ua).toContain(`Chrome/${version}`);
    // The bridge delivers the site's OS asynchronously after document_start.
    await expect.poll(() => page.evaluate(() => navigator.userAgent)).toBe(ua);
    const seen = await page.evaluate(async () => {
      const data = navigator.userAgentData;
      return {
        appVersion: navigator.appVersion,
        brands: data.brands,
        json: data.toJSON(),
        high: await data.getHighEntropyValues([
          "uaFullVersion",
          "fullVersionList",
          "platformVersion",
        ]),
      };
    });
    expect(`Mozilla/${seen.appVersion}`).toBe(ua);
    expect(seen.brands).toEqual([
      { brand: "Chromium", version: "198" },
      { brand: "Google Chrome", version: "198" },
      { brand: "Not.A/Brand", version: "24" },
    ]);
    expect(seen.json.brands).toEqual(seen.brands);
    expect(seen.high.brands).toEqual(seen.brands);
    expect(seen.high.uaFullVersion).toBe(version);
    expect(seen.high.fullVersionList).toEqual([
      { brand: "Chromium", version },
      { brand: "Google Chrome", version },
      { brand: "Not.A/Brand", version: "24.0.0.0" },
    ]);

    const rules = await extension.serviceWorker.evaluate(async () =>
      (await chrome.declarativeNetRequest.getDynamicRules()).filter(
        (rule) => rule.action.type === "modifyHeaders"
      )
    );
    expect(rules).toHaveLength(2);
    const format = (list) => list.map(({ brand, version: v }) => `"${brand}";v="${v}"`).join(", ");
    for (const rule of rules) {
      const headers = rule.action.requestHeaders.filter((entry) => entry.operation === "set");
      expect(Object.fromEntries(headers.map(({ header, value }) => [header, value]))).toMatchObject(
        {
          "User-Agent": ua,
          "Sec-CH-UA": format(seen.brands),
          "Sec-CH-UA-Full-Version": `"${seen.high.uaFullVersion}"`,
          "Sec-CH-UA-Full-Version-List": format(seen.high.fullVersionList),
          "Sec-CH-UA-Platform": `"${seen.high.platform}"`,
          "Sec-CH-UA-Platform-Version": `"${seen.high.platformVersion}"`,
        }
      );
    }
  } finally {
    await extension.close();
  }
});
