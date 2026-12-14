/* eslint-disable max-lines -- integration coverage is easier to maintain in one fixture-backed file */
/* global messageHandlers */
const http = require("http");
const { expect, test } = require("./helpers/extension-fixture");
const { expectApiSurface, getApiSurface } = require("./helpers/api-surface");
const {
  launchExtension,
  resetStorage,
  setStorage,
  staticPageTraces,
} = require("./helpers/extension");
const { visibleContentRatio } = require("./helpers/png");
const { startFixtureServer } = require("./helpers/server");

const PROBED_ID = "nngceckbapebfimnlniiiahkandclblb";
const OTHER_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const probedUrl = (id = PROBED_ID, path = "/manifest.json") => `chrome-extension://${id}${path}`;
// The adaptive logger only loads while Research logging is on.
const enableResearchLogging = (extension) =>
  extension.serviceWorker.evaluate(() => chrome.storage.local.set({ research_logging: true }));

const activeHttpTabId = (serviceWorker) =>
  serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const httpTab = tabs.find((tab) => /^https?:/.test(tab.url || ""));
    return httpTab && httpTab.id;
  });

const openPopupForTab = async (extension, tabId) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html?tabId=${tabId}`);
  return popupPage;
};

async function startHeaderFixtureServer({ body = "ok", headers = {}, status = 200 } = {}) {
  const server = http.createServer((req, res) => {
    res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      ...headers,
    });
    res.end(body);
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    url(path = "/") {
      return `${this.origin}${path}`;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

test("keeps wrapped API surfaces close to native browser methods", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  expectApiSurface(expect, await getApiSurface(page));
});

test("wrapped constructors throw before inspecting extension URLs when called without new", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(
    ({ audioUrl, eventSourceUrl, workerUrl }) => {
      const dispose = (value) => {
        for (const method of ["terminate", "close", "disconnect"]) {
          try {
            value?.[method]?.();
          } catch {}
        }
        try {
          value?.port?.close?.();
        } catch {}
      };
      const callWithoutNew = (Ctor, args) => {
        if (typeof Ctor !== "function") return "unavailable";
        try {
          dispose(Ctor(...args));
          return "returned";
        } catch (error) {
          return error.name;
        }
      };

      return {
        audio: callWithoutNew(Audio, [audioUrl]),
        eventSource: callWithoutNew(EventSource, [eventSourceUrl]),
        mutationObserver: callWithoutNew(MutationObserver, [() => {}]),
        sharedWorker: callWithoutNew(globalThis.SharedWorker, [workerUrl]),
        worker: callWithoutNew(Worker, [workerUrl]),
      };
    },
    {
      audioUrl: probedUrl(PROBED_ID, "/sound.mp3"),
      eventSourceUrl: probedUrl(PROBED_ID, "/events"),
      workerUrl: probedUrl(PROBED_ID, "/worker.js"),
    }
  );

  expect(result).toMatchObject({
    audio: "TypeError",
    eventSource: "TypeError",
    mutationObserver: "TypeError",
    worker: "TypeError",
  });
  if (result.sharedWorker !== "unavailable") expect(result.sharedWorker).toBe("TypeError");

  await page.waitForTimeout(300);
  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get(["cumulative", "probe_log"])
  );
  expect(storage.cumulative).toBeUndefined();
  expect(storage.probe_log).toBeUndefined();
});

test("does not expose the private bridge handshake to page listeners", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/message-listener.html"));

  const observed = await page.evaluate(async (url) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    await fetch(url).catch(() => {});
    return {
      messages: window.staticMessages,
      bridgeEvents: window.staticBridgeEvents,
    };
  }, probedUrl());

  expect(observed).toEqual({
    messages: [],
    bridgeEvents: [],
  });

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(() => chrome.storage.local.get(["cumulative", "probe_log"]))
    )
    .toMatchObject({ cumulative: 1 });
});

test("ignores spoofed legacy public postMessage probe events", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await page.evaluate((url) => {
    for (let i = 0; i < 25; i++) {
      window.postMessage({ __static_probe_blocked__: true, url }, "*");
    }
  }, probedUrl());
  await page.waitForTimeout(400);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get(["cumulative", "probe_log"])
  );
  expect(storage.cumulative).toBeUndefined();
  expect(storage.probe_log).toBeUndefined();
});

test("does not leak probe activity through page-owned console hooks", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const observed = await page.evaluate(async (url) => {
    const logs = [];
    console.debug = (...args) => logs.push(args.map(String).join(" "));
    await fetch(url).catch(() => {});
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    return logs;
  }, probedUrl());

  expect(observed).toEqual([]);
});

test("records compatibility warnings for unhandled blocked fetch probes", async ({
  extension,
  server,
}) => {
  await resetStorage(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await page.evaluate((url) => {
    window.__staticUnhandledProbe = fetch(url);
  }, probedUrl());

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local
            .get("compat_log")
            .then(({ compat_log }) => compat_log && compat_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      kinds: { unhandled_blocked_fetch: 1 },
      pathKinds: { manifest: 1 },
      total: 1,
      vectors: { fetch: 1 },
    });

  await page.bringToFront();
  const tabId = await extension.serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab && tab.id;
  });
  expect(typeof tabId).toBe("number");

  const extensionPage = await extension.context.newPage();
  await extensionPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  const details = await extensionPage.evaluate(
    (id) => chrome.runtime.sendMessage({ tabId: id, type: "static_get_details" }),
    tabId
  );
  expect(details).toMatchObject({
    compatWarning: {
      kinds: [["unhandled_blocked_fetch", 1]],
      level: "high",
      pathKinds: [["manifest", 1]],
      total: 1,
      vectors: [["fetch", 1]],
    },
    origin: server.origin,
  });
});

test("popup shows a plain-language recovery card on a regular site", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  expect(typeof tabId).toBe("number");

  const popupPage = await openPopupForTab(extension, tabId);

  await expect(popupPage.locator("#recovery")).toBeVisible();
  await expect(popupPage.locator("#recovery")).toHaveAttribute("data-state", "help");
  await expect(popupPage.locator("#recovery-title")).toHaveText("Page not working?");
  await expect(popupPage.locator("#recovery-action")).toHaveText("Pause this site and reload");
  await expect(popupPage.locator("#site-title-text")).toHaveText("Protect this site");
  await expect(popupPage.locator("#site-status-text")).toHaveText(
    "On. Pause it if the page looks broken."
  );
});

test("popup site toggle keeps its status line in sync", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  const popupPage = await openPopupForTab(extension, tabId);
  const toggle = popupPage.locator("#site-toggle");
  const status = popupPage.locator("#site-status-text");
  const isPaused = () =>
    extension.serviceWorker.evaluate(
      (origin) =>
        chrome.storage.local
          .get({ disabled_origins: {} })
          .then(({ disabled_origins }) => !!disabled_origins[origin]),
      server.origin
    );

  // The toggle reloads the site tab; a poll that lands mid-reload retries.
  const domTraces = () =>
    staticPageTraces(page).then(
      (traces) => traces.dom,
      () => null
    );

  await expect(toggle).toBeChecked();
  await toggle.evaluate((input) => input.click());
  await expect(status).toHaveText("Paused. This site can see installed extensions again.");
  await expect.poll(isPaused).toBe(true);
  // After the reload the paused site has no Static page code.
  await expect.poll(domTraces).toEqual([]);

  await toggle.evaluate((input) => input.click());
  await expect(status).toHaveText("On. Pause it if the page looks broken.");
  await expect.poll(isPaused).toBe(false);
  await expect.poll(async () => ((await domTraces()) || []).length).toBeGreaterThan(0);
});

test("popup site toggle reloads the tab the popup is for, not another tab on the site", async ({
  extension,
  server,
}) => {
  const first = await extension.context.newPage();
  await first.goto(server.url("/blank.html?first"));
  const second = await extension.context.newPage();
  await second.goto(server.url("/blank.html?second"));
  for (const page of [first, second]) {
    await page.evaluate(() => {
      window.__notReloaded = true;
    });
  }
  const secondTabId = await extension.serviceWorker.evaluate(
    async (url) => (await chrome.tabs.query({ url }))[0].id,
    server.url("/blank.html?second")
  );
  const popupPage = await openPopupForTab(extension, secondTabId);

  await popupPage.locator("#site-toggle").evaluate((input) => input.click());
  await expect.poll(() => second.evaluate(() => window.__notReloaded === true)).toBe(false);
  expect(await first.evaluate(() => window.__notReloaded === true)).toBe(true);
});

test("popup research logging toggle loads the adaptive logger", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  const popupPage = await openPopupForTab(extension, tabId);
  const toggle = popupPage.locator("#research-logging-toggle");

  await expect(toggle).not.toBeChecked();
  await expect(popupPage.locator("#research-desc")).toContainText("Applies when the page reloads.");
  await toggle.evaluate((input) => input.click());
  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(async () =>
        (await chrome.scripting.getRegisteredContentScripts())
          .find((script) => script.id === "a-main")
          .js.includes("block_adaptive.js")
      )
    )
    .toBe(true);
  await expect(toggle).toBeChecked();
});

test("popup recovery card upgrades when a compatibility warning is stored", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await extension.serviceWorker.evaluate(
    (origin) =>
      chrome.storage.local.set({
        compat_log: {
          [origin]: {
            kinds: { unhandled_blocked_fetch: 1 },
            lastUpdated: Date.now(),
            pathKinds: { manifest: 1 },
            total: 1,
            vectors: { fetch: 1 },
          },
        },
      }),
    server.origin
  );
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  expect(typeof tabId).toBe("number");

  const popupPage = await openPopupForTab(extension, tabId);

  await expect(popupPage.locator("#recovery")).toHaveAttribute("data-state", "warning");
  await expect(popupPage.locator("#recovery-title")).toHaveText(
    "This site may be broken by Static"
  );
  await expect(popupPage.locator("#recovery-action")).toHaveText("Pause this site and reload");
});

test("popup recovery card offers resume when the site is paused", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  expect(typeof tabId).toBe("number");

  const popupPage = await openPopupForTab(extension, tabId);

  await expect(popupPage.locator("#recovery")).toHaveAttribute("data-state", "paused");
  await expect(popupPage.locator("#recovery-title")).toHaveText("Static is paused here");
  await expect(popupPage.locator("#recovery-action")).toHaveText("Turn protection back on");
  await expect(popupPage.locator("#site-status-text")).toHaveText(
    "Paused. This site can see installed extensions again."
  );
});

test("pausing a site installs a DNR allow rule for that initiator and resume removes it", async ({
  extension,
}) => {
  const origin = "https://shop.example";
  const hostname = "shop.example";

  await extension.serviceWorker.evaluate(
    (targetOrigin) => chrome.storage.local.set({ disabled_origins: { [targetOrigin]: true } }),
    origin
  );

  await expect
    .poll(async () => {
      const rules = await extension.serviceWorker.evaluate(() =>
        chrome.declarativeNetRequest.getDynamicRules()
      );
      return rules.filter((rule) => rule.priority === 1000);
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: { type: "allow" },
          condition: expect.objectContaining({
            initiatorDomains: [hostname],
          }),
          priority: 1000,
        }),
        // Lets through everything in the site's pages, including bot-check
        // iframes it embeds, whose own requests have another initiator.
        expect.objectContaining({
          action: { type: "allowAllRequests" },
          condition: expect.objectContaining({
            requestDomains: [hostname],
            resourceTypes: ["main_frame", "sub_frame"],
          }),
          priority: 1000,
        }),
      ])
    );

  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ disabled_origins: {} }));

  await expect
    .poll(async () => {
      const rules = await extension.serviceWorker.evaluate(() =>
        chrome.declarativeNetRequest.getDynamicRules()
      );
      return rules.filter((rule) => JSON.stringify(rule.condition || {}).includes(`"${hostname}"`));
    })
    .toEqual([]);
});

test("pausing a site lets its embedded bot-check frames through the vendor lists", async () => {
  const server = await startFixtureServer({
    "/host.html": `<!doctype html><body><script>
      window.addEventListener("message", (event) => { window.__frameResult = event.data; });
      const frame = document.createElement("iframe");
      frame.src = "http://vendor.test:" + location.port + "/frame.html";
      document.body.appendChild(frame);
    </script></body>`,
    "/frame.html": `<!doctype html><script>
      fetch("/probe.txt").then((response) => response.text()).then(
        (text) => parent.postMessage({ text }, "*"),
        (error) => parent.postMessage({ error: String(error) }, "*")
      );
    </script>`,
    "/probe.txt": "reachable",
  });
  const extension = await launchExtension({
    args: ["--host-resolver-rules=MAP paused.test 127.0.0.1, MAP vendor.test 127.0.0.1"],
  });
  try {
    const origin = `http://paused.test:${new URL(server.origin).port}`;
    // Stands in for the bundled vendor lists (same action and priority);
    // tests cannot serve challenges.cloudflare.com and friends.
    await extension.serviceWorker.evaluate(() =>
      chrome.declarativeNetRequest.updateDynamicRules({
        addRules: [
          {
            action: { type: "block" },
            condition: {
              resourceTypes: ["sub_frame", "xmlhttprequest", "script", "other"],
              urlFilter: "||vendor.test^",
            },
            id: 99,
            priority: 1,
          },
        ],
      })
    );
    const page = await extension.context.newPage();
    await page.goto(`${origin}/host.html`);
    const blockedWhileProtected = await page.evaluate(() =>
      fetch(`http://vendor.test:${location.port}/probe.txt`, { mode: "no-cors" }).then(
        () => false,
        () => true
      )
    );
    expect(blockedWhileProtected).toBe(true);

    await extension.serviceWorker.evaluate(
      (target) =>
        new Promise((resolve) => {
          messageHandlers.static_set_site_disabled({ disabled: true, origin: target }, {}, resolve);
        }),
      origin
    );
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => window.__frameResult))
      .toEqual({
        text: "reachable",
      });
  } finally {
    await extension.close();
    await server.close();
  }
});

test("popup says the network lists skip a paused site", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();
  const tabId = await activeHttpTabId(extension.serviceWorker);
  // The lists live in the More panel, so open it the way a user would.
  const openListsNote = async () => {
    const popupPage = await openPopupForTab(extension, tabId);
    await popupPage.locator("#advanced-controls > summary").click();
    await expect(popupPage.locator("#rulesets")).toBeVisible();
    return popupPage.locator("#rulesets-paused-note");
  };

  await expect(await openListsNote()).toBeHidden();

  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  const note = await openListsNote();
  await expect(note).toBeVisible();
  await expect(note).toContainText("don't apply to this site");
});

test("toolbar badge shows an attention mark for a fresh compatibility warning", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();

  const tabId = await extension.serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab && tab.id;
  });
  expect(typeof tabId).toBe("number");

  await extension.serviceWorker.evaluate(
    (origin) =>
      chrome.storage.local.set({
        compat_log: {
          [origin]: {
            kinds: { unhandled_blocked_fetch: 1 },
            lastUpdated: Date.now(),
            pathKinds: { manifest: 1 },
            total: 1,
            vectors: { fetch: 1 },
          },
        },
      }),
    server.origin
  );

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)
    )
    .toBe("!");
});

test("does not warn when blocked fetch probes are handled by the page", async ({
  extension,
  server,
}) => {
  await resetStorage(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await page.evaluate(async (url) => {
    await fetch(url).catch(() => "handled");
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }, probedUrl());
  await page.waitForTimeout(300);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("compat_log")
  );
  expect(storage.compat_log).toBeUndefined();
});

test("html sinks (innerHTML, DOMParser, Range, insertAdjacent) intercept extension URL probes and preserve visible originals on getters/attrs/serialization", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await resetStorage(extension);

  const url = probedUrl();
  await page.evaluate(
    ([u]) => {
      const host = document.createElement("div");
      host.innerHTML = `<img src="${u}"><script src="${u}"></script>`;
      document.body.appendChild(host);

      const p = new DOMParser();
      const d = p.parseFromString(`<input src="${u}">`, "text/html");
      document.body.appendChild(d.querySelector("input"));

      const r = document.createRange();
      const f = r.createContextualFragment(`<video poster="${u}"></video>`);
      document.body.appendChild(f);

      const adj = document.createElement("div");
      document.body.appendChild(adj);
      adj.insertAdjacentHTML("beforeend", `<source src="${u}">`);
    },
    [url]
  );
  await page.waitForTimeout(250);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get(["cumulative", "probe_log"])
  );
  expect(typeof storage.cumulative).toBe("number");
  expect(storage.cumulative).toBeGreaterThanOrEqual(4);
  const entry = Object.values(storage.probe_log || {}).find(
    (e) => e && e.idCounts && e.idCounts[PROBED_ID]
  );
  expect(entry).toBeTruthy();
  expect(entry.idCounts[PROBED_ID]).toBeGreaterThanOrEqual(4);

  const vis = await page.evaluate(() => {
    const img = document.querySelector("img");
    const sc = document.querySelector("script[src]");
    const inp = document.querySelector("input");
    const vid = document.querySelector("video");
    const srcEl = document.querySelector("source");
    return {
      imgAttr: img && img.getAttribute("src"),
      imgProp: img && img.src,
      scriptAttr: sc && sc.getAttribute("src"),
      inputAttr: inp && inp.getAttribute("src"),
      videoPosterAttr: vid && vid.getAttribute("poster"),
      sourceAttr: srcEl && srcEl.getAttribute("src"),
      htmlHasOrig: document.body.innerHTML.includes("chrome-extension://"),
    };
  });
  // visible surfaces (getters, getAttribute, serialization) report original
  expect(vis.imgAttr).toContain("chrome-extension://");
  expect(vis.imgProp).toContain("chrome-extension://");
  expect(vis.scriptAttr).toContain("chrome-extension://");
  expect(vis.inputAttr).toContain("chrome-extension://");
  expect(vis.videoPosterAttr).toContain("chrome-extension://");
  expect(vis.sourceAttr).toContain("chrome-extension://");
  expect(vis.htmlHasOrig).toBe(true);
});

test("filters unsupported iframe allow tokens without browser console warnings", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(100);

  const messages = [];
  const onConsole = (msg) => messages.push({ type: msg.type(), text: msg.text() });
  page.on("console", onConsole);

  try {
    const result = await page.evaluate(() => {
      const supported = new Set(
        typeof document.featurePolicy?.allowedFeatures === "function"
          ? document.featurePolicy.allowedFeatures()
          : []
      );
      const tokens = ["fullscreen", "web-share", "speaker", "downloads", "totally-made-up-feature"];
      const iframe = document.createElement("iframe");
      iframe.setAttribute("allow", tokens.join("; "));
      return {
        allow: iframe.getAttribute("allow"),
        expected: tokens.filter((token) => supported.has(token)).join("; "),
      };
    });
    await page.waitForTimeout(100);

    expect(result.allow).toBe(result.expected);
    expect(messages.filter((message) => /Unrecognized feature:/.test(message.text))).toEqual([]);
  } finally {
    page.off("console", onConsole);
  }
});

test("normalizes iframe sandbox and legacy permission attributes without console noise", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(100);

  const messages = [];
  const onConsole = (msg) => messages.push({ type: msg.type(), text: msg.text() });
  page.on("console", onConsole);

  try {
    const result = await page.evaluate(() => {
      const supported = new Set(
        typeof document.featurePolicy?.allowedFeatures === "function"
          ? document.featurePolicy.allowedFeatures()
          : []
      );
      const expectedAllow = ["fullscreen", "payment"]
        .filter((token) => supported.has(token))
        .join("; ");

      const sandbox = document.createElement("iframe");
      sandbox.setAttribute(
        "sandbox",
        "allow-scripts allow-downloads-without-user-activation allow-downloads"
      );

      const sandboxProp = document.createElement("iframe");
      sandboxProp.sandbox = "allow-scripts allow-downloads-without-user-activation";

      const sandboxTokenAdd = document.createElement("iframe");
      sandboxTokenAdd.sandbox.add("allow-downloads-without-user-activation", "allow-scripts");

      const sandboxTokenValue = document.createElement("iframe");
      sandboxTokenValue.sandbox.value = "allow-scripts allow-downloads-without-user-activation";

      const legacy = document.createElement("iframe");
      legacy.setAttribute("allowfullscreen", "");
      legacy.setAttribute("allowpaymentrequest", "");
      legacy.setAttribute("allow", "fullscreen; payment; totally-made-up-feature");
      document.body.appendChild(legacy);

      const host = document.createElement("div");
      host.innerHTML = `<iframe sandbox="allow-scripts allow-downloads-without-user-activation" allowfullscreen allowpaymentrequest allow="fullscreen; payment; fake-feature"></iframe>`;
      document.body.appendChild(host);
      const markup = host.querySelector("iframe");

      return {
        expectedAllow,
        legacy: {
          allow: legacy.getAttribute("allow"),
          allowFullscreen: legacy.hasAttribute("allowfullscreen"),
          allowPaymentRequest: legacy.hasAttribute("allowpaymentrequest"),
        },
        markup: {
          allow: markup.getAttribute("allow"),
          allowFullscreen: markup.hasAttribute("allowfullscreen"),
          allowPaymentRequest: markup.hasAttribute("allowpaymentrequest"),
          sandbox: markup.getAttribute("sandbox"),
        },
        sandbox: sandbox.getAttribute("sandbox"),
        sandboxProp: sandboxProp.getAttribute("sandbox"),
        sandboxTokenAdd: sandboxTokenAdd.getAttribute("sandbox"),
        sandboxTokenValue: sandboxTokenValue.getAttribute("sandbox"),
      };
    });
    await page.waitForTimeout(100);

    expect(result).toEqual({
      expectedAllow: result.expectedAllow,
      legacy: {
        allow: result.expectedAllow,
        allowFullscreen: false,
        allowPaymentRequest: false,
      },
      markup: {
        allow: result.expectedAllow,
        allowFullscreen: false,
        allowPaymentRequest: false,
        sandbox: "allow-scripts",
      },
      sandbox: "allow-scripts allow-downloads",
      sandboxProp: "allow-scripts",
      sandboxTokenAdd: "allow-scripts",
      sandboxTokenValue: "allow-scripts",
    });
    expect(
      messages.filter((message) =>
        /invalid sandbox flag|allowfullscreen|allowpaymentrequest|Unrecognized feature/i.test(
          message.text
        )
      )
    ).toEqual([]);
  } finally {
    page.off("console", onConsole);
  }
});

test("keeps fullscreen for cross-origin embeds that pair allow with allowfullscreen", async ({
  extension,
  server,
}) => {
  const child = await startHeaderFixtureServer({
    body: '<!doctype html><script>parent.postMessage({ id: location.hash.slice(1), fullscreen: document.fullscreenEnabled }, "*");</script>',
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  const page = await extension.context.newPage();

  try {
    await page.goto(server.url("/blank.html"));
    const result = await page.evaluate(async (childUrl) => {
      // YouTube's embed snippet: an allow list without fullscreen, plus allowfullscreen.
      const allow =
        "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
      const seen = {};
      const allReported = new Promise((resolve) => {
        addEventListener("message", (event) => {
          seen[event.data.id] = event.data.fullscreen;
          if (Object.keys(seen).length === 3) resolve();
        });
      });

      const viaAttributes = document.createElement("iframe");
      viaAttributes.setAttribute("allow", allow);
      viaAttributes.setAttribute("allowfullscreen", "");
      viaAttributes.src = `${childUrl}#attributes`;
      const viaProperties = document.createElement("iframe");
      viaProperties.allow = allow;
      viaProperties.allowFullscreen = true;
      viaProperties.src = `${childUrl}#properties`;
      const viaMarkup = document.createElement("div");
      viaMarkup.innerHTML = `<iframe src="${childUrl}#markup" allow="${allow}" allowfullscreen></iframe>`;
      document.body.append(viaAttributes, viaProperties, viaMarkup);

      await allReported;
      return seen;
    }, child.url("/child.html"));

    expect(result).toEqual({ attributes: true, markup: true, properties: true });
  } finally {
    await page.close();
    await child.close();
  }
});

test("uses TrustedScriptURL-compatible script decoys on Trusted Types pages", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  const messages = [];
  const onConsole = (msg) => messages.push({ type: msg.type(), text: msg.text() });
  page.on("console", onConsole);

  try {
    await page.goto(server.url("/trusted-types.html"));
    await page.waitForTimeout(100);

    const result = await page.evaluate(
      (url) => {
        const assignProperty = document.createElement("script");
        const setAttribute = document.createElement("script");
        const outcomes = {};

        try {
          assignProperty.src = url;
          outcomes.property = {
            attr: assignProperty.getAttribute("src"),
            ok: true,
            src: assignProperty.src,
          };
        } catch (error) {
          outcomes.property = { message: error.message, name: error.name, ok: false };
        }

        try {
          setAttribute.setAttribute("src", url);
          outcomes.attribute = {
            attr: setAttribute.getAttribute("src"),
            ok: true,
            src: setAttribute.src,
          };
        } catch (error) {
          outcomes.attribute = { message: error.message, name: error.name, ok: false };
        }

        return outcomes;
      },
      probedUrl(PROBED_ID, "/content.js")
    );
    await page.waitForTimeout(100);

    expect(result).toEqual({
      attribute: {
        attr: probedUrl(PROBED_ID, "/content.js"),
        ok: true,
        src: probedUrl(PROBED_ID, "/content.js"),
      },
      property: {
        attr: probedUrl(PROBED_ID, "/content.js"),
        ok: true,
        src: probedUrl(PROBED_ID, "/content.js"),
      },
    });
    expect(messages.filter((message) => /TrustedScriptURL assignment/i.test(message.text))).toEqual(
      []
    );
  } finally {
    page.off("console", onConsole);
  }
});

test("keeps page TrustedHTML working through HTML sinks on Trusted Types pages", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  const messages = [];
  const onConsole = (msg) => messages.push({ type: msg.type(), text: msg.text() });
  page.on("console", onConsole);

  try {
    await page.goto(server.url("/trusted-types.html"));
    await page.waitForTimeout(100);

    const result = await page.evaluate(() => {
      const policy = trustedTypes.createPolicy("page", { createHTML: (html) => html });
      const div = document.createElement("div");
      div.innerHTML = policy.createHTML('<span class="test">hello</span>');
      const framed = document.createElement("div");
      framed.innerHTML = policy.createHTML(
        '<iframe src="https://example.com" sandbox="allow-scripts allow-same-origin unknown-token"></iframe>'
      );
      const inserted = document.createElement("div");
      inserted.insertAdjacentHTML("beforeend", policy.createHTML("<p>inserted</p>"));
      return {
        innerHTML: div.innerHTML,
        insertAdjacentHTML: inserted.innerHTML,
        sandbox: framed.querySelector("iframe").getAttribute("sandbox"),
      };
    });

    expect(result).toEqual({
      innerHTML: '<span class="test">hello</span>',
      insertAdjacentHTML: "<p>inserted</p>",
      sandbox: "allow-scripts allow-same-origin",
    });
    expect(messages.filter((message) => /TrustedHTML assignment/i.test(message.text))).toEqual([]);
  } finally {
    page.off("console", onConsole);
  }
});

test("leaves plain strings to the page's Trusted Types enforcement", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/trusted-types.html"));

  const outcome = await page.evaluate(() => {
    try {
      document.createElement("div").innerHTML = "<b>untrusted</b>";
      return "assigned";
    } catch (error) {
      return error.name;
    }
  });

  // Natively a page that requires Trusted Types rejects plain strings here.
  expect(outcome).toBe("TypeError");
});

test("passes page TrustedHTML through on pages whose CSP header lists their policies", async ({
  extension,
}) => {
  const ttServer = await startHeaderFixtureServer({
    body: '<!doctype html><meta charset="utf-8"><body>trusted</body>',
    headers: {
      "content-security-policy": "require-trusted-types-for 'script'; trusted-types app",
      "content-type": "text/html; charset=utf-8",
    },
  });
  const page = await extension.context.newPage();

  try {
    await page.goto(ttServer.url("/"));
    const result = await page.evaluate(() => {
      const policy = trustedTypes.createPolicy("app", { createHTML: (html) => html });
      const attempt = (write) => {
        try {
          return write();
        } catch (error) {
          return error.name;
        }
      };
      const host = document.createElement("div");
      const shadow = document.createElement("div").attachShadow({ mode: "open" });
      return {
        innerHTML: attempt(() => {
          host.innerHTML = policy.createHTML("<b>ok</b>");
          return host.innerHTML;
        }),
        insertAdjacentHTML: attempt(() => {
          host.insertAdjacentHTML("beforeend", policy.createHTML("<i>more</i>"));
          return host.innerHTML;
        }),
        outerHTML: attempt(() => {
          host.querySelector("b").outerHTML = policy.createHTML("<p>swapped</p>");
          return host.innerHTML;
        }),
        shadowInnerHTML: attempt(() => {
          shadow.innerHTML = policy.createHTML("<u>shadow</u>");
          return shadow.innerHTML;
        }),
      };
    });

    expect(result).toEqual({
      innerHTML: "<b>ok</b>",
      insertAdjacentHTML: "<b>ok</b><i>more</i>",
      outerHTML: "<p>swapped</p><i>more</i>",
      shadowInnerHTML: "<u>shadow</u>",
    });
  } finally {
    await page.close();
    await ttServer.close();
  }
});

test("sanitizes probing page TrustedHTML where Static cannot create a policy", async ({
  extension,
}) => {
  const ttServer = await startHeaderFixtureServer({
    body: '<!doctype html><meta charset="utf-8"><body><div id="host"></div></body>',
    headers: {
      // Names the page's policy without requiring Trusted Types: strings still work.
      "content-security-policy": "trusted-types app",
      "content-type": "text/html; charset=utf-8",
    },
  });
  const page = await extension.context.newPage();

  try {
    await page.goto(ttServer.url("/"));
    await page.evaluate(
      (url) => {
        const policy = trustedTypes.createPolicy("app", { createHTML: (html) => html });
        document.getElementById("host").innerHTML = policy.createHTML(`<img src="${url}">`);
      },
      probedUrl(PROBED_ID, "/icon.png")
    );

    // Read the real DOM: Static's own getters report the page's value.
    const client = await extension.context.newCDPSession(page);
    const { root } = await client.send("DOM.getDocument", { depth: -1 });
    const { outerHTML } = await client.send("DOM.getOuterHTML", { nodeId: root.nodeId });
    expect(outerHTML).toContain("<img");
    expect(outerHTML).not.toContain("chrome-extension://");
  } finally {
    await page.close();
    await ttServer.close();
  }
});

test("suppresses unsafe-header console errors while preserving exposed XHR headers", async ({
  extension,
  server,
}) => {
  const apiServer = await startHeaderFixtureServer({
    headers: {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "X-Visible-Digest",
      "x-digest-sha256": "abc",
      "x-digest-sha256-hmac": "def",
      "x-visible-digest": "visible",
    },
  });
  const page = await extension.context.newPage();

  try {
    await page.goto(server.url("/blank.html"));
    await page.waitForTimeout(100);

    const messages = [];
    const onConsole = (msg) => messages.push({ type: msg.type(), text: msg.text() });
    page.on("console", onConsole);

    try {
      const result = await page.evaluate(async (url) => {
        return await new Promise((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.addEventListener("loadend", () => {
            resolve({
              allHeaders: xhr.getAllResponseHeaders(),
              digest: xhr.getResponseHeader("X-Digest-Sha256"),
              digestHmac: xhr.getResponseHeader("X-Digest-Sha256-Hmac"),
              visibleDigest: xhr.getResponseHeader("X-Visible-Digest"),
            });
          });
          xhr.open("GET", url);
          xhr.send();
        });
      }, apiServer.url("/digest.txt"));
      await page.waitForTimeout(100);

      expect(result).toMatchObject({
        digest: null,
        digestHmac: null,
        visibleDigest: "visible",
      });
      expect(result.allHeaders).toContain("x-visible-digest: visible");
      expect(
        messages.filter((message) => /Refused to get unsafe header/.test(message.text))
      ).toEqual([]);
    } finally {
      page.off("console", onConsole);
    }
  } finally {
    await page.close();
    await apiServer.close();
  }
});

test("blocks broad extension URL vectors and accumulates per-origin ID counts", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const expectedCount = await page.evaluate(async (url) => {
    let count = 0;
    const tick = () => {
      count++;
    };

    await fetch(url).catch(() => {});
    tick();

    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.addEventListener("error", resolve, { once: true });
      xhr.addEventListener("loadend", resolve, { once: true });
      xhr.open("GET", url);
      xhr.send();
      setTimeout(resolve, 100);
    });
    tick();

    const img = new Image();
    img.src = url;
    tick();

    const script = document.createElement("script");
    script.src = url;
    tick();

    const link = document.createElement("link");
    link.href = url;
    tick();

    const frame = document.createElement("iframe");
    frame.src = url;
    tick();

    const object = document.createElement("object");
    object.data = url;
    tick();

    const attrImg = document.createElement("img");
    attrImg.setAttribute("src", url);
    tick();

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "use");
    svg.setAttributeNS("http://www.w3.org/1999/xlink", "href", url);
    tick();

    try {
      navigator.sendBeacon(url, "");
    } catch (error) {
      if (error.name !== "TypeError") throw error;
    }
    tick();

    try {
      new Worker(url);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
    }
    tick();

    if (typeof SharedWorker === "function") {
      try {
        new SharedWorker(url);
      } catch (error) {
        if (error.name !== "SecurityError") throw error;
      }
      tick();
    }

    new EventSource(url);
    tick();

    if (navigator.serviceWorker) {
      await navigator.serviceWorker.register(url).catch(() => {});
      tick();
    }

    return count;
  }, probedUrl());

  await page.waitForTimeout(400);
  const origin = new URL(page.url()).origin;
  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get(["cumulative", "probe_log"])
  );

  expect(storage.cumulative).toBe(expectedCount);
  const originLog = storage.probe_log[origin];
  expect(originLog.idCounts[PROBED_ID]).toBe(expectedCount);
  const playbookWeek = Object.values(originLog.playbook.weeks)[0];
  expect(playbookWeek.total).toBe(expectedCount);
  expect(playbookWeek.pathKindCounts.manifest).toBe(expectedCount);
  expect(playbookWeek.vectorCounts.fetch).toBe(1);
  expect(playbookWeek.vectorCounts.xhr).toBe(1);
  expect(playbookWeek.vectorCounts["img.src"]).toBe(1);
  expect(playbookWeek.vectorCounts.Worker).toBe(1);
  if (typeof SharedWorker === "function") {
    expect(playbookWeek.vectorCounts.SharedWorker).toBe(1);
  }
});

test("blocks extension URLs disguised with characters the URL parser drops", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const probes = await page.evaluate(
    async (url) => {
      // The URL parser drops tabs and newlines anywhere and C0 controls at the
      // ends, and setAttribute stringifies objects with toString().
      const tabbed = url.replace("chrome", "chr\tome");
      const newlined = url.replace("extension", "exten\nsion");
      const controlled = `\u0001${url}`;
      let count = 0;

      new Image().src = tabbed;
      count++;
      document.createElement("img").setAttribute("src", newlined);
      count++;
      new Image().src = controlled;
      count++;
      document.createElement("div").innerHTML = `<img src="${tabbed}">`;
      count++;
      document.createElement("img").setAttribute("src", { url: "", toString: () => url });
      count++;
      await fetch(newlined).catch(() => {});
      count++;
      return count;
    },
    probedUrl(PROBED_ID, "/icon.png")
  );

  await page.waitForTimeout(400);
  const origin = new URL(page.url()).origin;
  const { probe_log } = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get({ probe_log: {} })
  );
  expect(probe_log[origin] && probe_log[origin].idCounts[PROBED_ID]).toBe(probes);
});

test("blocked XHR failures settle like native network failures", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(async (url) => {
    return await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      const events = [];
      for (const name of ["readystatechange", "loadstart", "error", "loadend"]) {
        xhr.addEventListener(name, () => {
          events.push({
            name,
            readyState: xhr.readyState,
            status: xhr.status,
            responseURL: xhr.responseURL,
            responseText: xhr.responseText,
          });
        });
      }
      xhr.open("GET", url);
      xhr.send();
      setTimeout(() => {
        resolve({
          finalReadyState: xhr.readyState,
          finalStatus: xhr.status,
          finalResponseURL: xhr.responseURL,
          ownReadyState: Object.prototype.hasOwnProperty.call(xhr, "readyState"),
          ownResponse: Object.prototype.hasOwnProperty.call(xhr, "response"),
          ownResponseText: Object.prototype.hasOwnProperty.call(xhr, "responseText"),
          ownResponseURL: Object.prototype.hasOwnProperty.call(xhr, "responseURL"),
          ownStatus: Object.prototype.hasOwnProperty.call(xhr, "status"),
          events,
        });
      }, 100);
    });
  }, probedUrl());

  expect(result.finalReadyState).toBe(4);
  expect(result.finalStatus).toBe(0);
  expect(result.finalResponseURL).toBe("");
  expect(result.ownReadyState).toBe(false);
  expect(result.ownResponse).toBe(false);
  expect(result.ownResponseText).toBe(false);
  expect(result.ownResponseURL).toBe(false);
  expect(result.ownStatus).toBe(false);
  expect(result.events.map((event) => event.name)).toEqual([
    "readystatechange",
    "loadstart",
    "readystatechange",
    "error",
    "loadend",
  ]);
  expect(result.events.at(-1)).toMatchObject({
    readyState: 4,
    status: 0,
    responseURL: "",
    responseText: "",
  });
});

test("Noise mode decoys eligible fetch, XHR, and passive element probes", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  const origin = server.origin;

  await extension.serviceWorker.evaluate(
    ({ id, origin }) =>
      chrome.storage.local.set({
        noise_enabled: true,
        probe_log: {
          [origin]: {
            idCounts: { [id]: 2 },
            lastUpdated: Date.now(),
          },
        },
        user_secret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      }),
    { id: PROBED_ID, origin }
  );

  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(300);

  const decoys = await page.evaluate(
    async ({ manifestUrl, imageUrl }) => {
      const response = await fetch(manifestUrl);
      const manifest = await response.json();

      const xhrResult = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.addEventListener("loadend", () => {
          resolve({
            status: xhr.status,
            contentType: xhr.getResponseHeader("content-type"),
            lastModified: xhr.getResponseHeader("last-modified"),
            body: xhr.responseText,
          });
        });
        xhr.open("GET", manifestUrl);
        xhr.send();
      });

      const img = new Image();
      img.src = imageUrl;

      return {
        fetchStatus: response.status,
        fetchContentType: response.headers.get("content-type"),
        fetchLastModified: response.headers.get("last-modified"),
        manifest,
        xhr: xhrResult,
        blockedImageSrc: img.getAttribute("src"),
        resolvedImageSrc: img.src,
      };
    },
    {
      manifestUrl: probedUrl(PROBED_ID, "/manifest.json"),
      imageUrl: probedUrl(PROBED_ID, "/icon.png"),
    }
  );

  expect(decoys.fetchStatus).toBe(200);
  expect(decoys.fetchContentType).toContain("application/json");
  expect(decoys.fetchLastModified).toBeTruthy();
  expect(decoys.manifest).toMatchObject({
    manifest_version: 3,
    name: "Bitwarden - Free Password Manager",
  });
  expect(decoys.manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(decoys.xhr.status).toBe(200);
  expect(decoys.xhr.contentType).toContain("application/json");
  expect(decoys.xhr.lastModified).toBeTruthy();
  expect(JSON.parse(decoys.xhr.body)).toMatchObject({
    name: "Bitwarden - Free Password Manager",
    version: decoys.manifest.version,
  });
  expect(decoys.blockedImageSrc).toBe(probedUrl(PROBED_ID, "/icon.png"));
  expect(decoys.resolvedImageSrc).toBe(probedUrl(PROBED_ID, "/icon.png"));
});

test("current-site diagnostics resolve after a quiet page config handshake", async ({
  extension,
  server,
}) => {
  const now = Date.now();
  await extension.serviceWorker.evaluate(
    ({ id, now, origin }) =>
      chrome.storage.local.set({
        noise_enabled: true,
        probe_log: {
          [origin]: {
            idCounts: { [id]: 2 },
            lastUpdated: now,
            playbook: {
              weeks: {
                "2026-W15": {
                  firstSeen: now - 1000,
                  idCounts: { [id]: 2 },
                  lastSeen: now,
                  pathKindCounts: { manifest: 22 },
                  total: 22,
                  vectorCounts: { fetch: 22 },
                },
              },
            },
          },
        },
      }),
    { id: PROBED_ID, now, origin: server.origin }
  );

  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();
  const tabId = await extension.serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab && tab.id;
  });
  expect(typeof tabId).toBe("number");

  const extensionPage = await extension.context.newPage();
  await extensionPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);

  await expect
    .poll(() =>
      extensionPage.evaluate(
        (id) => chrome.runtime.sendMessage({ tabId: id, type: "static_get_details" }),
        tabId
      )
    )
    .toMatchObject({
      noiseDiagnostics: {
        armed: true,
        eligibleKnown: 1,
        selectedCount: 1,
      },
      origin: server.origin,
      playbook: {
        pathKinds: [["manifest", 22]],
        total: 22,
        vectors: [["fetch", 22]],
      },
      topIds: [],
      total: 0,
    });
});

test("Noise mode does not decoy IDs below the minimum observed count", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await extension.serviceWorker.evaluate(
    ({ id, origin }) =>
      chrome.storage.local.set({
        noise_enabled: true,
        probe_log: {
          [origin]: {
            idCounts: { [id]: 1 },
            lastUpdated: Date.now(),
          },
        },
      }),
    { id: OTHER_ID, origin: server.origin }
  );

  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(300);

  const result = await page.evaluate(async (url) => {
    try {
      await fetch(url);
      return "resolved";
    } catch (error) {
      return error.name;
    }
  }, probedUrl(OTHER_ID));

  expect(result).toBe("TypeError");
});

test("Noise mode requires stronger evidence for unknown extension-shaped IDs", async ({
  extension,
  server,
}) => {
  await extension.serviceWorker.evaluate(
    ({ id, origin }) =>
      chrome.storage.local.set({
        noise_enabled: true,
        probe_log: {
          [origin]: {
            idCounts: { [id]: 2 },
            lastUpdated: Date.now(),
          },
        },
      }),
    { id: OTHER_ID, origin: server.origin }
  );

  const firstPage = await extension.context.newPage();
  await firstPage.goto(server.url("/blank.html"));
  await firstPage.waitForTimeout(300);
  const lowEvidence = await firstPage.evaluate(async (url) => {
    try {
      await fetch(url);
      return "resolved";
    } catch (error) {
      return error.name;
    }
  }, probedUrl(OTHER_ID));
  expect(lowEvidence).toBe("TypeError");

  await extension.serviceWorker.evaluate(
    ({ id, origin }) =>
      chrome.storage.local.set({
        noise_enabled: true,
        probe_log: {
          [origin]: {
            idCounts: { [id]: 20 },
            lastUpdated: Date.now(),
          },
        },
      }),
    { id: OTHER_ID, origin: server.origin }
  );

  const secondPage = await extension.context.newPage();
  await secondPage.goto(server.url("/blank.html"));
  await secondPage.waitForTimeout(300);
  const highEvidence = await secondPage.evaluate(async (url) => {
    const response = await fetch(url);
    return response.status;
  }, probedUrl(OTHER_ID));
  expect(highEvidence).toBe(200);
});

test("Replay mask mode redacts replay listener values without breaking page handlers", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "mask" }));

  await page.goto(server.url("/replay.html"));
  await expect.poll(() => page.evaluate(() => Array.isArray(window.__replayRecords))).toBe(true);
  await page.waitForTimeout(300);
  await page.locator("#secret").fill("person@example.com");

  const observed = await page.evaluate(() => ({
    appValue: window.__appValues.at(-1),
    replayValue: window.__replayRecords.filter((record) => record.type === "input").at(-1).value,
  }));

  expect(observed).toEqual({
    appValue: "person@example.com",
    replayValue: "redacted@example.invalid",
  });

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("replay_log").then(({ replay_log }) => {
            const entry = replay_log && replay_log[origin];
            return !!(entry && entry.total > 0);
          }),
        server.origin
      )
    )
    .toBe(true);
});

test("Replay noise mode jitters coordinates for replay listeners only", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "noise" }));

  await page.goto(server.url("/replay.html"));
  await expect.poll(() => page.evaluate(() => Array.isArray(window.__replayRecords))).toBe(true);
  await page.waitForTimeout(300);

  const observed = await page.evaluate(() => {
    window.__replayRecords.length = 0;
    window.__appMoves.length = 0;
    for (let i = 0; i < 12; i++) {
      document.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 100,
          clientY: 120,
          screenX: 100,
          screenY: 120,
        })
      );
    }
    return {
      appMoves: window.__appMoves,
      replayMoves: window.__replayRecords.filter((record) => record.type === "mousemove"),
    };
  });

  expect(observed.appMoves).toHaveLength(12);
  expect(observed.appMoves.every((move) => move.clientX === 100 && move.clientY === 120)).toBe(
    true
  );
  expect(observed.replayMoves).toHaveLength(12);
  expect(observed.replayMoves.some((move) => move.clientX !== 100 || move.clientY !== 120)).toBe(
    true
  );
});

test("Replay removeEventListener correctly removes replay-wrapped listeners", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "mask" }));

  await page.goto(server.url("/replay.html"));
  await expect.poll(() => page.evaluate(() => Array.isArray(window.__replayRecords))).toBe(true);
  await page.waitForTimeout(300);

  const observed = await page.evaluate(() => {
    const recorder = window.LogRocketRecorder;
    document.removeEventListener("input", recorder, true);
    document.getElementById("secret").value = "";
    document.getElementById("secret").dispatchEvent(new Event("input", { bubbles: true }));
    return {
      replayCountAfterRemove: window.__replayRecords.filter((r) => r.type === "input").length,
    };
  });

  expect(observed.replayCountAfterRemove).toBe(0);
});

test("Replay poisoning detects Sentry Replay bundle signatures", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "mask" }));

  await page.goto(server.url("/sentry-replay.html"));
  await expect
    .poll(() => page.evaluate(() => Array.isArray(window.__sentryReplayRecords)))
    .toBe(true);
  await page.waitForTimeout(300);
  await page.locator("#secret").fill("sentry@example.com");

  const observed = await page.evaluate(() => ({
    appValue: window.__appValues.at(-1),
    replayValue: window.__sentryReplayRecords.filter((record) => record.type === "input").at(-1)
      .value,
  }));

  expect(observed).toEqual({
    appValue: "sentry@example.com",
    replayValue: "redacted@example.invalid",
  });

  const replayLog = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local.get("replay_log").then(({ replay_log }) => replay_log[origin]);
  }, server.origin);
  expect(Object.keys(replayLog.signals)).toContain(
    `listener-script:${server.url("/assets/sentry/bundle.tracing.replay.min.js")}`
  );
});

const openPopupAdvancedControls = async (popupPage) => {
  await popupPage.locator("#advanced-controls > summary").click();
  await expect(popupPage.locator("#advanced-controls")).toHaveAttribute("open", "");
};

const expectPopupScreenshotToContainPaintedContent = async (target, label) => {
  const ratio = visibleContentRatio(await target.screenshot({ animations: "disabled" }));
  expect(ratio, label).toBeGreaterThan(0.015);
};

test("popup keeps detailed controls folded by default", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);

  await expect(popupPage.locator("#count")).toBeVisible();
  await expect(popupPage.getByText("probes blocked on this tab")).toBeVisible();
  await expect(popupPage.locator("#advanced-controls")).not.toHaveAttribute("open", /.*/);
  await expect(popupPage.locator("#advanced-controls > summary")).toContainText("More");
  await expect(popupPage.getByRole("heading", { name: "Always on" })).toBeHidden();
  await expect(popupPage.locator("#noise-title-text")).toBeHidden();
  await expect(popupPage.locator("#diagnostics-title-text")).toBeHidden();
  await expect(popupPage.locator("#rulesets")).toBeHidden();
  await expect(popupPage.getByText("Power diagnostics")).toBeHidden();
  await expect(popupPage.getByText("Exposed browser profile")).toBeHidden();

  await openPopupAdvancedControls(popupPage);

  await expect(popupPage.getByRole("heading", { name: "Always on" })).toBeVisible();
  await expect(popupPage.locator("#noise-title-text")).toBeVisible();
  await expect(popupPage.locator("#diagnostics-title-text")).toBeVisible();
  await expect(popupPage.locator("#rulesets")).toBeVisible();
  await expect(popupPage.getByText("Power diagnostics")).toBeVisible();
  await expect(popupPage.getByText("Exposed browser profile")).toBeVisible();
});

test("popup shows the browser's own profile without a web tab", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);
  await popupPage.getByText("Exposed browser profile").click();

  const details = await popupPage.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent();
    return chrome.runtime.sendMessage({ tabId: tab.id, type: "static_get_details" });
  });
  expect(details).toMatchObject({
    fingerprintPersona: null,
    origin: null,
    protectedHere: false,
    siteKey: null,
  });
  await expect(popupPage.locator("#profile-summary")).toHaveText("Browser-default profile exposed");
  await expect(popupPage.locator("#exposed-profile")).toContainText("User agent");
  await expect(popupPage.locator("#exposed-profile")).toContainText(
    await popupPage.evaluate(() => navigator.userAgent)
  );
  await expect(popupPage.locator("#exposed-profile")).toContainText("Timezone");
  await expect(popupPage.locator("#exposed-profile")).toContainText("CPU / memory");
});

test("popup details include the per-site fingerprint persona", async ({ extension, server }) => {
  await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.set({ fingerprint_mode: "mask" })
  );
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.bringToFront();

  const tabId = await extension.serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab && tab.id;
  });
  expect(typeof tabId).toBe("number");

  const extensionPage = await extension.context.newPage();
  await extensionPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await expect
    .poll(() =>
      extensionPage.evaluate(
        (id) => chrome.runtime.sendMessage({ tabId: id, type: "static_get_details" }),
        tabId
      )
    )
    .toMatchObject({
      fingerprintMode: "mask",
      fingerprintPersona: {
        languages: expect.any(Array),
        platform: expect.any(String),
        screen: expect.objectContaining({ width: expect.any(Number) }),
        timeZone: expect.any(String),
      },
      origin: server.origin,
    });
});

test("popup paints visible content before pointer-driven invalidation", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.setViewportSize({ width: 320, height: 460 });
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);

  await expect(popupPage.locator("#count")).toBeVisible();
  await expectPopupScreenshotToContainPaintedContent(
    popupPage.locator("body"),
    "collapsed popup first paint"
  );
  await popupPage.waitForFunction(
    () => document.querySelectorAll("#rulesets input[type='checkbox']").length > 0
  );

  await popupPage.locator("#advanced-controls").evaluate((details) => {
    details.open = true;
  });
  await expect(popupPage.locator("#noise-title-text")).toBeVisible();
  await expectPopupScreenshotToContainPaintedContent(
    popupPage.locator("#advanced-controls"),
    "advanced controls paint after opening"
  );
});

test("popup toggles QA diagnostics mode", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);

  await expect(popupPage.locator("#diagnostics-toggle")).not.toBeChecked();
  await popupPage.locator("#diagnostics-toggle").evaluate((input) => input.click());
  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(() => chrome.storage.local.get("diagnostics_mode"))
    )
    .toEqual({ diagnostics_mode: true });

  await popupPage.locator("#diagnostics-toggle").evaluate((input) => input.click());
  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(() => chrome.storage.local.get("diagnostics_mode"))
    )
    .toEqual({ diagnostics_mode: false });
});

test("popup shows replay poisoning indicators", async ({ extension }) => {
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "mask" }));

  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);

  await expect(popupPage.getByText("Mask poisoning armed")).toBeVisible();

  await popupPage.locator("#replay-mode").selectOption("noise");
  await expect(popupPage.getByText("Noise poisoning armed")).toBeVisible();
});

test("popup frames core defenses and scoped fingerprint network checks", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);

  await expect(popupPage.getByRole("heading", { name: "Always on" })).toBeVisible();
  await expect(popupPage.getByText("Extension probes")).toBeVisible();
  await expect(popupPage.getByText("DOM markers")).toBeVisible();
  await expect(popupPage.getByText("Extension globals")).toBeVisible();

  await expect(
    popupPage.getByRole("heading", { name: "Fingerprint network checks" })
  ).toBeVisible();
  await expect(popupPage.locator(".section-note")).toContainText(
    "Keep uBlock Origin or Privacy Badger"
  );
  await expect(popupPage.locator(".ruleset-group-title")).toHaveText(["Fingerprint checks"]);
  await expect(popupPage.locator(".ruleset-group").nth(0)).toContainText(
    "Fingerprinting and anti-bot"
  );
  await expect(popupPage.locator(".ruleset-group").nth(0)).toContainText(
    "CAPTCHA and device checks"
  );
});

test("popup exposes local help text for privacy controls", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);

  await expect(popupPage.locator("#noise-toggle")).toHaveAttribute(
    "aria-labelledby",
    "noise-title-text"
  );
  await expect(popupPage.locator("#noise-toggle")).toHaveAttribute(
    "aria-describedby",
    "noise-desc"
  );
  await expect(popupPage.locator("#noise-help")).toHaveAttribute("data-tip", /local probe history/);
  await expect(popupPage.locator("#noise-help")).toHaveAttribute(
    "aria-describedby",
    "noise-help-text"
  );
  await expect(popupPage.locator("#noise-help")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("#diagnostics-toggle")).toHaveAttribute(
    "aria-labelledby",
    "diagnostics-title-text"
  );
  await expect(popupPage.locator("#diagnostics-toggle")).toHaveAttribute(
    "aria-describedby",
    "diagnostics-desc"
  );
  await expect(popupPage.locator("#diagnostics-help")).toHaveAttribute(
    "data-tip",
    /compatibility testing/
  );
  await expect(popupPage.locator("#diagnostics-help")).toHaveAttribute(
    "aria-describedby",
    "diagnostics-help-text"
  );
  await expect(popupPage.locator("#diagnostics-help")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("#fingerprint-mode")).toHaveAttribute(
    "aria-labelledby",
    "fingerprint-title-text"
  );
  await expect(popupPage.locator("#fingerprint-mode")).toHaveAttribute(
    "aria-describedby",
    "fingerprint-desc"
  );
  await expect(popupPage.locator("#fingerprint-help")).toHaveAttribute(
    "data-tip",
    /Signal guide surfaces/
  );
  await expect(popupPage.locator("#fingerprint-help")).toHaveAttribute(
    "aria-describedby",
    "fingerprint-help-text"
  );
  await expect(popupPage.locator("#fingerprint-help")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("#replay-mode")).toHaveAttribute(
    "aria-labelledby",
    "replay-title-text"
  );
  await expect(popupPage.locator("#replay-mode")).toHaveAttribute(
    "aria-describedby",
    "replay-desc"
  );
  await expect(popupPage.locator("#replay-help")).toHaveAttribute(
    "data-tip",
    /likely recorder listeners/
  );
  await expect(popupPage.locator("#replay-help")).toHaveAttribute(
    "aria-describedby",
    "replay-help-text"
  );
  await expect(popupPage.locator("#replay-help")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("#rulesets-help")).toHaveAttribute("data-tip", /uBlock Origin/);
  await expect(popupPage.locator("#rulesets-help")).toHaveAttribute(
    "aria-describedby",
    "rulesets-help-text"
  );
  await expect(popupPage.locator("#rulesets-help")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("#rs_fingerprint_vendors")).toHaveAttribute(
    "aria-describedby",
    "rs_fingerprint_vendors_help_text"
  );
  await expect(popupPage.locator("#rs_fingerprint_vendors_help")).toHaveAttribute(
    "data-tip",
    /fingerprinting and anti-bot vendor endpoints/
  );
  await expect(popupPage.locator("#rs_fingerprint_vendors_help")).not.toHaveAttribute(
    "title",
    /.*/
  );
  await expect(popupPage.locator("#rs_fingerprint_vendors")).not.toHaveAttribute("title", /.*/);
  await expect(popupPage.locator("label[for='rs_fingerprint_vendors']")).not.toHaveAttribute(
    "title",
    /.*/
  );
});

test("popup help tooltips stay inside the visible popup bounds", async ({ extension }) => {
  const popupPage = await extension.context.newPage();
  await popupPage.setViewportSize({ width: 320, height: 460 });
  await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await openPopupAdvancedControls(popupPage);
  await expect(popupPage.locator("#rs_captcha_vendors_help")).toBeVisible();

  const helpTips = popupPage.locator(".help-tip");
  const helpTipCount = await helpTips.count();
  expect(helpTipCount).toBeGreaterThan(0);

  for (let i = 0; i < helpTipCount; i++) {
    const helpTip = helpTips.nth(i);
    await helpTip.scrollIntoViewIfNeeded();
    await helpTip.focus();

    const popover = popupPage.locator("#help-tip-popover");
    await expect(popover).toBeVisible();

    const bounds = await popover.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        top: rect.top,
      };
    });
    const viewport = await popupPage.evaluate(() => ({
      height: window.innerHeight,
      width: window.innerWidth,
    }));

    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(viewport.width);
    expect(bounds.bottom).toBeLessThanOrEqual(viewport.height);
  }
});

test("Adaptive observe-only logging records multi-signal collectors without adding DNR rules", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-positive.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => {
            const entry = adaptive_log && adaptive_log[origin];
            return entry
              ? {
                  scoreMax: entry.scoreMax,
                  categories: entry.categories,
                  reasons: entry.reasons,
                }
              : null;
          }),
        server.origin
      )
    )
    .toMatchObject({
      scoreMax: expect.any(Number),
      categories: { "anti-bot": 1 },
      reasons: expect.objectContaining({
        canvas: expect.any(Number),
        navigator: expect.any(Number),
        crypto: expect.any(Number),
        network: expect.any(Number),
      }),
    });

  const dynamicRules = await extension.serviceWorker.evaluate(() =>
    chrome.declarativeNetRequest.getDynamicRules()
  );
  const sessionRules = await extension.serviceWorker.evaluate(() =>
    chrome.declarativeNetRequest.getSessionRules()
  );
  // Adaptive logging is observe-only: the header rules Static always installs
  // for user-agent scrubbing may exist, but no rule may block or redirect.
  const blocking = (rules) => rules.filter((rule) => rule.action.type !== "modifyHeaders");
  expect(blocking(dynamicRules)).toEqual([]);
  expect(blocking(sessionRules)).toEqual([]);
});

test("Adaptive observe-only logging ignores canvas-heavy apps without corroborating signals", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-canvas-app.html"));
  await expect.poll(() => page.evaluate(() => window.__canvasAppDone === true)).toBe(true);
  await page.waitForTimeout(400);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("adaptive_log")
  );
  expect(storage.adaptive_log).toBeUndefined();
});

test("Adaptive observe-only logging records environment snapshot telemetry with crypto and network", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-environment-fingerprint.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveEnvironmentDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => {
            const entry = adaptive_log && adaptive_log[origin];
            return entry
              ? {
                  categories: entry.categories,
                  reasons: entry.reasons,
                  scoreMax: entry.scoreMax,
                }
              : null;
          }),
        server.origin
      )
    )
    .toMatchObject({
      categories: { "anti-bot": 1 },
      reasons: expect.objectContaining({
        crypto: expect.any(Number),
        environment: expect.any(Number),
        navigator: expect.any(Number),
        network: expect.any(Number),
      }),
      scoreMax: expect.any(Number),
    });
});

test("Adaptive observe-only logging records WebSocket network corroboration", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  const surface = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#123456";
    ctx.fillRect(0, 0, 8, 8);
    canvas.toDataURL();
    void navigator.hardwareConcurrency;
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode("persistent-transport"));

    const endpoint = `${location.origin.replace(
      /^http/,
      "ws"
    )}/socket/user-1234567890abcdef1234567890abcdef`;
    try {
      const socket = new WebSocket(endpoint);
      socket.addEventListener("error", () => {});
      setTimeout(() => socket.close(), 0);
    } catch {}

    return {
      constants: [WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED],
      name: WebSocket.name,
      toString: Function.prototype.toString.call(WebSocket),
    };
  });
  expect(surface).toEqual({
    constants: [0, 1, 2, 3],
    name: "WebSocket",
    toString: "function WebSocket() { [native code] }",
  });

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => {
            const entry = adaptive_log && adaptive_log[origin];
            return entry
              ? {
                  categories: entry.categories,
                  endpoints: entry.endpoints,
                  reasons: entry.reasons,
                  scoreMax: entry.scoreMax,
                }
              : null;
          }),
        server.origin
      )
    )
    .toMatchObject({
      categories: { "anti-bot": 1 },
      endpoints: expect.objectContaining({
        [`${server.origin.replace(/^http/, "ws")}/socket/:token`]: 1,
      }),
      reasons: expect.objectContaining({
        "WebSocket:0": 1,
        canvas: expect.any(Number),
        crypto: expect.any(Number),
        navigator: expect.any(Number),
        network: expect.any(Number),
      }),
      scoreMax: expect.any(Number),
    });
});

test("Adaptive observe-only logging ignores ordinary environment reads with network only", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-environment-app.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveEnvironmentAppDone === true))
    .toBe(true);
  await page.waitForTimeout(400);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("adaptive_log")
  );
  expect(storage.adaptive_log).toBeUndefined();
});

test("Adaptive runtime detection logs proxied vendor signatures without behavior scoring", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveVendorDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 2,
        fingerprinting: 2,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/fp/result`]: 1,
        [`${server.origin}/px/collector`]: 1,
        [`${server.origin}/js/`]: 1,
      }),
      reasons: expect.objectContaining({
        "vendor:DataDome": 1,
        "vendor:Fingerprint": 1,
        "vendor:HUMAN": 1,
        "vendor:Sift": 1,
      }),
      scoreMax: 9,
    });

  const dynamicRules = await extension.serviceWorker.evaluate(() =>
    chrome.declarativeNetRequest.getDynamicRules()
  );
  const sessionRules = await extension.serviceWorker.evaluate(() =>
    chrome.declarativeNetRequest.getSessionRules()
  );
  // Adaptive logging is observe-only: the header rules Static always installs
  // for user-agent scrubbing may exist, but no rule may block or redirect.
  const blocking = (rules) => rules.filter((rule) => rule.action.type !== "modifyHeaders");
  expect(blocking(dynamicRules)).toEqual([]);
  expect(blocking(sessionRules)).toEqual([]);
});

test("Adaptive runtime detection recognizes Fingerprint v4 start endpoints", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-fingerprint-v4.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorFingerprintV4Done === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        fingerprinting: 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/fp/v4`]: 1,
      }),
      reasons: expect.objectContaining({
        "api:start": 1,
        "config:apiKey": 1,
        "config:endpoints": 1,
        "vendor:Fingerprint": 1,
      }),
      scoreMax: 9,
    });
});

test("Adaptive runtime detection recognizes versioned first-party DataDome routes", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-versioned-datadome.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorVersionedDatadomeDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/js/`]: 1,
      }),
      reasons: expect.objectContaining({
        "config:endpoint": 1,
        "global:ddjskey": 1,
        "script:tags.js": 1,
        "vendor:DataDome": 1,
      }),
      scoreMax: 9,
      sources: expect.objectContaining({
        [`${server.origin}/v5.1.13/tags.js`]: 1,
      }),
    });
});

test("Adaptive runtime detection recognizes custom DataDome tag paths with explicit endpoints", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-custom-datadome.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorCustomDatadomeDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/dd/custom-js/`]: 1,
      }),
      reasons: expect.objectContaining({
        "config:endpoint": 1,
        "global:ddjskey": 1,
        "global:ddoptions": 1,
        "script:custom-path": 1,
        "vendor:DataDome": 1,
      }),
      scoreMax: 9,
      sources: expect.objectContaining({
        [`${server.origin}/assets/datadome-tag.js`]: 1,
      }),
    });
});

test("Adaptive runtime detection recognizes HUMAN default first-party sensor routes", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-human-first-party.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorHumanFirstPartyDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/:num/init.js`]: 1,
      }),
      reasons: expect.objectContaining({
        "global:_pxAppId": 1,
        "script:init.js": 1,
        "vendor:HUMAN": 1,
      }),
      scoreMax: 9,
      sources: expect.objectContaining({
        [`${server.origin}/:num/init.js`]: 1,
      }),
    });
});

test("Adaptive runtime detection recognizes HUMAN custom first-party prefixes", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-human-custom-prefix.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorHumanCustomPrefixDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/botdefense/xhr/`]: 1,
      }),
      reasons: expect.objectContaining({
        "global:_pxAppId": 1,
        "global:_pxHostUrl": 1,
        "script:prefix-init.js": 1,
        "vendor:HUMAN": 1,
      }),
      scoreMax: 9,
      sources: expect.objectContaining({
        [`${server.origin}/botdefense/init.js`]: 1,
      }),
    });
});

test("Adaptive runtime detection recognizes HUMAN ABR custom sensor endpoints from exact globals", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-signatures-human-abr-custom-endpoint.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorHumanAbrDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: {
        "anti-bot": 1,
      },
      endpoints: expect.objectContaining({
        [`${server.origin}/abr-shield/xhr/`]: 1,
      }),
      reasons: expect.objectContaining({
        "global:_pxAppId": 1,
        "global:_pxHostUrl": 1,
        "global:_pxJsClientSrc": 1,
        "vendor:HUMAN": 1,
      }),
      scoreMax: 9,
      sources: expect.objectContaining({
        [`${server.origin}/abr-shield/sensor.js`]: 1,
      }),
    });
});

test("Adaptive runtime detection ignores HUMAN ABR lookalikes without exact jsClientSrc globals", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-benign-human-abr-lookalike.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorHumanAbrLookalikeDone === true))
    .toBe(true);
  await page.waitForTimeout(500);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("adaptive_log")
  );
  expect(storage.adaptive_log).toBeUndefined();
});

test("Adaptive runtime detection ignores HUMAN init.js lookalikes without matching xhr prefixes", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-benign-human-prefix-lookalike.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorHumanPrefixLookalikeDone === true))
    .toBe(true);
  await page.waitForTimeout(500);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("adaptive_log")
  );
  expect(storage.adaptive_log).toBeUndefined();
});

test("Adaptive runtime detection ignores partial vendor lookalikes", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-benign.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveVendorBenignDone === true))
    .toBe(true);
  await page.waitForTimeout(500);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get("adaptive_log")
  );
  expect(storage.adaptive_log).toBeUndefined();
});

test("Adaptive behavior logging attributes external collector bundles by script source", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-module-runtime.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveModuleDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: { fingerprinting: 1 },
      endpoints: expect.objectContaining({
        [`${server.origin}/module-collect`]: 1,
      }),
      sources: expect.objectContaining({
        [`${server.origin}/assets/:token.js`]: expect.any(Number),
      }),
    });

  const adaptiveEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("adaptive_log")
      .then(({ adaptive_log }) => adaptive_log[origin]);
  }, server.origin);

  expect(adaptiveEntry.reasons).toEqual(
    expect.objectContaining({
      canvas: expect.any(Number),
      navigator: expect.any(Number),
      network: expect.any(Number),
    })
  );
  const serialized = JSON.stringify(adaptiveEntry);
  expect(serialized).not.toContain("collector-1234567890abcdef1234567890abcdef.js");
  expect(serialized).not.toContain("secret-token");
});

test("Adaptive behavior logging attributes dynamic module collectors by redacted blob source", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-dynamic-import.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveDynamicDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: { fingerprinting: 1 },
      endpoints: expect.objectContaining({
        [`${server.origin}/dynamic-collect`]: 1,
      }),
      sources: expect.objectContaining({
        [`${server.origin}/:uuid`]: expect.any(Number),
      }),
    });

  const adaptiveEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("adaptive_log")
      .then(({ adaptive_log }) => adaptive_log[origin]);
  }, server.origin);

  expect(adaptiveEntry.reasons).toEqual(
    expect.objectContaining({
      canvas: expect.any(Number),
      navigator: expect.any(Number),
      network: expect.any(Number),
    })
  );
  expect(adaptiveEntry.sources["inline-or-runtime"]).toBeUndefined();
  expect(JSON.stringify(adaptiveEntry)).not.toContain("blob:");
});

test("Adaptive behavior logging falls back to runtime labels when async collectors have no URL source", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-runtime-fallback.html"));
  await expect
    .poll(() => page.evaluate(() => window.__adaptiveRuntimeFallbackDone === true))
    .toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: { fingerprinting: 1 },
      endpoints: expect.objectContaining({
        [`${server.origin}/runtime-collect`]: 1,
      }),
      sources: expect.objectContaining({
        "runtime:settimeout": expect.any(Number),
      }),
    });

  const adaptiveEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("adaptive_log")
      .then(({ adaptive_log }) => adaptive_log[origin]);
  }, server.origin);

  expect(adaptiveEntry.reasons).toEqual(
    expect.objectContaining({
      canvas: expect.any(Number),
      navigator: expect.any(Number),
      network: expect.any(Number),
    })
  );
  expect(adaptiveEntry.sources["inline-or-runtime"]).toBeUndefined();
});

test("Adaptive behavior logging attributes postMessage listener objects by registration source", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-message-listener.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveMessageDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: { fingerprinting: 1 },
      endpoints: expect.objectContaining({
        [`${server.origin}/listener-collect`]: 1,
      }),
      sources: expect.objectContaining({
        [`${server.origin}/assets/:token.js`]: expect.any(Number),
      }),
    });

  const adaptiveEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("adaptive_log")
      .then(({ adaptive_log }) => adaptive_log[origin]);
  }, server.origin);

  expect(adaptiveEntry.reasons).toEqual(
    expect.objectContaining({
      canvas: expect.any(Number),
      navigator: expect.any(Number),
      network: expect.any(Number),
    })
  );
  const serialized = JSON.stringify(adaptiveEntry);
  expect(serialized).not.toContain("event-listener-1234567890abcdef1234567890abcdef.js");
  expect(serialized).not.toContain("secret-token");
});

test("Adaptive behavior logging attributes onmessage handlers through runtime source context", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-onmessage-runtime.html"));
  await expect.poll(() => page.evaluate(() => window.__adaptiveOnmessageDone === true)).toBe(true);

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(
        (origin) =>
          chrome.storage.local.get("adaptive_log").then(({ adaptive_log }) => adaptive_log[origin]),
        server.origin
      )
    )
    .toMatchObject({
      categories: { fingerprinting: 1 },
      endpoints: expect.objectContaining({
        [`${server.origin}/onmessage-collect`]: 1,
      }),
      sources: expect.objectContaining({
        "runtime:settimeout": expect.any(Number),
      }),
    });

  const adaptiveEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("adaptive_log")
      .then(({ adaptive_log }) => adaptive_log[origin]);
  }, server.origin);
  expect(adaptiveEntry.sources["inline-or-runtime"]).toBeUndefined();
});

test("Adaptive behavior logging registers callbacks without formatting stack traces", async ({
  extension,
  server,
}) => {
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/adaptive-stack-hook.html"));

  const formats = await page.evaluate(async () => {
    await new Promise((resolve) => {
      Promise.resolve().then(() => {});
      Promise.reject("rejected").catch(() => {});
      Promise.resolve().finally(() => {});
      queueMicrotask(() => {});
      requestAnimationFrame(() => {});
      requestIdleCallback(() => {});
      const interval = setInterval(() => clearInterval(interval), 0);
      window.addEventListener("message", () => {});
      window.onmessage = () => {};
      new MutationObserver(() => {});
      // Long enough for the vendor runtime scan (every 500 ms) to tick too.
      setTimeout(resolve, 600);
    });
    return window.__stackFormats;
  });

  expect(formats).toBe(0);
});

test("listener wrapping preserves removeEventListener for callbacks and listener objects", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(async () => {
    let functionCount = 0;
    let objectCount = 0;
    function onMessage() {
      functionCount++;
    }
    const listenerObject = {
      handleEvent() {
        objectCount++;
      },
    };

    window.addEventListener("message", onMessage);
    window.addEventListener("message", listenerObject);
    window.removeEventListener("message", onMessage);
    window.removeEventListener("message", listenerObject);
    window.postMessage({ kind: "noop" }, "*");

    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    return { functionCount, objectCount };
  });

  expect(result).toEqual({ functionCount: 0, objectCount: 0 });
});

test("blocked EventSource probes keep EventSource shape while failing closed", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(
    async (url) => {
      const source = new EventSource(url);
      const initial = {
        instance: source instanceof EventSource,
        prototype: Object.getPrototypeOf(source) === EventSource.prototype,
        ownReadyState: Object.prototype.hasOwnProperty.call(source, "readyState"),
        ownUrl: Object.prototype.hasOwnProperty.call(source, "url"),
        readyState: source.readyState,
        url: source.url,
      };
      let onerrorThisIsSource = false;
      let listenerErrors = 0;
      let listenerThisIsSource = false;
      let listenerTargetIsSource = false;
      source.onerror = function () {
        onerrorThisIsSource = this === source;
      };
      source.addEventListener("error", function (event) {
        listenerErrors++;
        listenerThisIsSource = this === source;
        listenerTargetIsSource = event.target === source;
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      return {
        ...initial,
        finalReadyState: source.readyState,
        listenerErrors,
        listenerThisIsSource,
        listenerTargetIsSource,
        onerrorThisIsSource,
      };
    },
    probedUrl(PROBED_ID, "/events")
  );

  expect(result).toEqual({
    instance: true,
    prototype: true,
    ownReadyState: false,
    ownUrl: false,
    readyState: 0,
    url: probedUrl(PROBED_ID, "/events"),
    finalReadyState: 2,
    listenerErrors: 1,
    listenerThisIsSource: true,
    listenerTargetIsSource: true,
    onerrorThisIsSource: true,
  });
});

test("log viewer shows playbook drift indicators and reasons", async ({ extension }) => {
  const baselineIds = {};
  const currentIds = {};
  for (let i = 0; i < 12; i++) baselineIds[`base${i}`] = 3;
  for (let i = 0; i < 8; i++) currentIds[`new${i}`] = 3;
  for (let i = 0; i < 10; i++) currentIds[`canary${i}`] = 1;

  await extension.serviceWorker.evaluate(
    ({ baselineIds, currentIds }) =>
      chrome.storage.local.set({
        cumulative: 120,
        probe_log: {
          "https://drift.test": {
            idCounts: { ...baselineIds, ...currentIds },
            lastUpdated: Date.now(),
            playbook: {
              weeks: {
                "2026-W14": {
                  total: 60,
                  vectorCounts: { fetch: 60 },
                  pathKindCounts: { manifest: 60 },
                  idCounts: baselineIds,
                  firstSeen: 1,
                  lastSeen: 2,
                },
                "2026-W15": {
                  total: 60,
                  vectorCounts: { fetch: 20, Worker: 20, EventSource: 20 },
                  pathKindCounts: { image: 30, script: 30 },
                  idCounts: currentIds,
                  firstSeen: 3,
                  lastSeen: 4,
                },
              },
            },
          },
        },
      }),
    { baselineIds, currentIds }
  );

  const logPage = await extension.context.newPage();
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);
  await expect(logPage.getByText("High drift")).toBeVisible();
  await logPage.getByText("https://drift.test").click();
  await expect(logPage.getByText("New probe vectors appeared: EventSource, Worker.")).toBeVisible();
  await expect(logPage.getByText("New path kinds appeared: image, script.")).toBeVisible();
  await expect(logPage.getByText(/One-shot ID pressure is high/)).toBeVisible();
  await expect(logPage.getByText("Probe playbook")).toBeVisible();
  await expect(logPage.getByText(/EventSource 20/)).toBeVisible();
  await expect(logPage.getByText(/Worker 20/)).toBeVisible();
  await expect(logPage.getByText(/fetch 20/)).toBeVisible();
  await expect(logPage.getByText("image 30, script 30")).toBeVisible();
});

test("log viewer origin details are keyboard accessible and expose their expanded state", async ({
  extension,
}) => {
  await setStorage(extension, {
    probe_log: {
      "https://first.test": { idCounts: { [PROBED_ID]: 2 }, lastUpdated: Date.now() },
      "https://second.test": { idCounts: { [OTHER_ID]: 1 }, lastUpdated: Date.now() },
    },
  });
  const logPage = await extension.context.newPage();
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);

  await expect(logPage.getByRole("table")).toBeVisible();
  await logPage.getByRole("button", { name: "Clear log" }).focus();
  for (const [origin, id, key] of [
    ["https://first.test", PROBED_ID, "Enter"],
    ["https://second.test", OTHER_ID, "Space"],
  ]) {
    const toggle = logPage.getByRole("button", { name: origin, exact: true });
    await logPage.keyboard.press("Tab");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS("outline-style", "solid");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const detail = logPage.locator(`tr#${await toggle.getAttribute("aria-controls")}`);
    await expect(detail).toBeAttached();
    await expect(detail).toBeHidden();

    await logPage.keyboard.press(key);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(detail.getByRole("cell", { name: id })).toBeVisible();
    await logPage.keyboard.press(key);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(detail).toBeHidden();
    await expect(toggle).toBeFocused();
  }
});

test("log viewer ranks origins by severity and explains adaptive reason tokens", async ({
  extension,
}) => {
  const now = Date.now();
  await extension.serviceWorker.evaluate(
    ({ now, otherId, probedId }) =>
      chrome.storage.local.set({
        adaptive_log: {
          "https://severe.test": {
            total: 2,
            scoreMax: 9,
            categories: { "session-replay": 2 },
            reasons: {
              dom_observer: 2,
              input_hooks: 2,
              "listener.keydown": 1,
              "listener.mousemove": 1,
              "mutation.subtree": 1,
              navigator: 1,
              "navigator.deviceMemory": 1,
            },
            endpoints: {},
            sources: { "inline-or-runtime": 2 },
            lastUpdated: now,
          },
        },
        probe_log: {
          "https://low.test": {
            idCounts: { [probedId]: 1, [otherId]: 1 },
            lastUpdated: now - 1000,
          },
        },
      }),
    { now, otherId: OTHER_ID, probedId: PROBED_ID }
  );

  const logPage = await extension.context.newPage();
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);

  await expect(logPage.getByText("ranked by severity")).toBeVisible();
  const rows = logPage.locator("tr.origin-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("https://severe.test");
  await expect(rows.nth(0)).toContainText("High");
  await expect(rows.nth(1)).toContainText("https://low.test");

  await rows.first().getByText("High").click();
  await expect(logPage.getByRole("button", { name: "https://severe.test" })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(logPage.getByText("Signal guide")).toBeVisible();
  await expect(logPage.getByText(/DOM observer/)).toBeVisible();
  await expect(logPage.getByText(/Input hooks/)).toBeVisible();
  await expect(logPage.getByText(/Global keydown listener/)).toBeVisible();
  await expect(logPage.getByText(/Device memory read/)).toBeVisible();
  await expect(logPage.getByText(/Whole-page mutation watch/)).toBeVisible();
  await expect(
    logPage
      .getByText(/Device signal poisoning can weaken this surface without blocking the read/)
      .first()
  ).toBeVisible();
  await expect(
    logPage.getByText(/Replay poisoning can mask detected recorder listeners/).first()
  ).toBeVisible();
});

test("log viewer shows local Noise readiness diagnostics", async ({ extension }) => {
  const knownOne = "nngceckbapebfimnlniiiahkandclblb";
  const knownTwo = "cjpalhdlnbpafiamejdnhcphjbkeiagm";
  const unknown = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  await extension.serviceWorker.evaluate(
    ({ knownOne, knownTwo, unknown }) =>
      chrome.storage.local.set({
        probe_log: {
          "https://noise.test": {
            idCounts: {
              [knownOne]: 2,
              [knownTwo]: 4,
              [unknown]: 20,
              bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: 1,
            },
            lastUpdated: Date.now(),
          },
        },
      }),
    { knownOne, knownTwo, unknown }
  );

  const logPage = await extension.context.newPage();
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);
  await logPage.getByText("https://noise.test").click();
  await expect(logPage.getByText("Noise readiness")).toBeVisible();
  await expect(logPage.getByText("3 IDs (2 known-list, 1 repeated unknown)")).toBeVisible();
  await expect(
    logPage.getByText("known IDs need 2 probes; unknown IDs need 20 probes")
  ).toBeVisible();
  await expect(logPage.getByText(/1 one-shot IDs out of 4 unique/)).toBeVisible();
  await expect(logPage.locator(".id-entry span").getByText(unknown, { exact: true })).toBeVisible();
});

test("QA diagnostics mode records local behavior and builds anonymized issue reports", async ({
  extension,
  server,
}) => {
  await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.set({ diagnostics_mode: true })
  );
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(100);
  await page.evaluate(
    async (url) => {
      await fetch(url).catch(() => {});
    },
    probedUrl(PROBED_ID, "/manifest.json?secret=should-not-export")
  );

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate((origin) => {
        return chrome.storage.local
          .get("diagnostic_log")
          .then(({ diagnostic_log }) => diagnostic_log && diagnostic_log[origin]);
      }, server.origin)
    )
    .toMatchObject({
      totals: { probe: 1 },
      events: [
        {
          action: "blocked",
          extensionId: PROBED_ID,
          extensionPath: "/manifest.json",
          pathKind: "manifest",
          type: "probe",
          vector: "fetch",
        },
      ],
    });

  const diagnosticEntry = await extension.serviceWorker.evaluate((origin) => {
    return chrome.storage.local
      .get("diagnostic_log")
      .then(({ diagnostic_log }) => diagnostic_log && diagnostic_log[origin]);
  }, server.origin);

  const serializedDiagnostic = JSON.stringify(diagnosticEntry);
  expect(serializedDiagnostic).toContain(PROBED_ID);
  expect(serializedDiagnostic).not.toContain("should-not-export");

  const logPage = await extension.context.newPage();
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);
  await expect(logPage.getByText(server.origin)).toBeVisible();
  await logPage.getByText(server.origin).click();
  await expect(logPage.locator(".drift-detail-title").getByText("QA diagnostics")).toBeVisible();
  await expect(logPage.getByText(/probe blocked/)).toBeVisible();
  await expect(
    logPage.locator(".id-entry span").getByText(PROBED_ID, { exact: true })
  ).toBeVisible();

  const issueReport = await logPage.evaluate("buildIssueReport(fullData)");
  const serializedIssue = JSON.stringify(issueReport);
  expect(issueReport.schema).toBe("static.issue-diagnostics.v1");
  expect(issueReport.diagnosticsMode).toBe(true);
  expect(issueReport.summary.diagnosticEvents).toBe(1);
  expect(serializedIssue).not.toContain(server.origin);
  expect(serializedIssue).not.toContain(PROBED_ID);
  expect(serializedIssue).not.toContain("should-not-export");
  expect(issueReport.origins[0].originHash).toMatch(/^[0-9a-f]{64}$/);
  expect(issueReport.origins[0].diagnostics.events[0]).toMatchObject({
    action: "blocked",
    extensionPath: "/manifest.json",
    pathKind: "manifest",
    type: "probe",
    vector: "fetch",
  });
  expect(issueReport.origins[0].diagnostics.events[0].extensionIdHash).toMatch(/^[0-9a-f]{64}$/);
});

test("scrubs extension DOM markers on initial parse and later mutations", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/dom.html"));
  await expect.poll(() => page.locator("grammarly-card").count()).toBe(0);

  const initial = await page.evaluate(() => {
    const target = document.getElementById("target");
    return {
      dataGrammarly: target.hasAttribute("data-grammarly-extension"),
      dataLastpass: target.hasAttribute("data-lastpass-root"),
      classes: [...target.classList],
    };
  });
  expect(initial.dataGrammarly).toBe(false);
  expect(initial.dataLastpass).toBe(false);
  expect(initial.classes).toEqual(["keep"]);

  const later = await page.evaluate(async () => {
    const node = document.createElement("div");
    node.id = "later";
    node.className = "keep dashlane-panel onepassword-pill";
    node.setAttribute("data-dashlanecreated", "1");
    document.body.appendChild(node);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    return {
      dataDashlane: node.hasAttribute("data-dashlanecreated"),
      classes: [...node.classList],
    };
  });
  expect(later.dataDashlane).toBe(false);
  expect(later.classes).toEqual(["keep"]);
});

test("scrubs KeePassXC, Dark Reader, Bitwarden, and LanguageTool DOM markers", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(async () => {
    const node = document.createElement("div");
    node.className = "keep keepassxc-field darkreader bitwarden-notification";
    node.setAttribute("data-keepassxc", "1");
    node.setAttribute("data-darkreader-mode", "dynamic");
    node.setAttribute("data-bw-theme", "light");
    node.setAttribute("data-lt-active", "true");
    document.body.appendChild(node);
    const tag = document.createElement("keepassxc-notification");
    document.body.appendChild(tag);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    return {
      attrs: [...node.attributes].map((attr) => attr.name),
      classes: [...node.classList],
      keepassTagCount: document.querySelectorAll("keepassxc-notification").length,
    };
  });

  expect(result.attrs).toEqual(["class"]);
  expect(result.classes).toEqual(["keep"]);
  expect(result.keepassTagCount).toBe(0);
});

test("scrubs extension DOM markers from open shadow roots attached after host insertion", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(async () => {
    const host = document.createElement("div");
    host.id = "late-shadow-host";
    document.body.appendChild(host);

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });

    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <div id="shadow-marker" data-grammarly-extension="1" class="keep grammarly-card"></div>
      <grammarly-card id="shadow-card"></grammarly-card>
    `;

    await new Promise((resolve) => {
      setTimeout(resolve, 350);
    });

    const marker = root.getElementById("shadow-marker");
    return {
      cardCount: root.querySelectorAll("grammarly-card").length,
      markerClasses: marker ? [...marker.classList] : [],
      markerHasData: marker ? marker.hasAttribute("data-grammarly-extension") : null,
    };
  });

  expect(result).toEqual({
    cardCount: 0,
    markerClasses: ["keep"],
    markerHasData: false,
  });
});

test("DOM marker scrubber hides transient markers from page MutationObservers", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(300);

  const result = await page.evaluate(async () => {
    const records = [];
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        records.push({
          added: [...(mutation.addedNodes || [])]
            .filter((node) => node.nodeType === Node.ELEMENT_NODE)
            .map((node) => ({
              attr: node.getAttribute("data-grammarly-extension"),
              className: node.className,
              id: node.id,
              tag: node.tagName,
            })),
          attributeName: mutation.attributeName,
          oldValue: mutation.oldValue,
          targetClass: mutation.target && mutation.target.className,
          targetId: mutation.target && mutation.target.id,
          targetTag: mutation.target && mutation.target.tagName,
          type: mutation.type,
        });
      }
    });
    observer.observe(document.documentElement, {
      attributeOldValue: true,
      attributes: true,
      childList: true,
      subtree: true,
    });

    const marker = document.createElement("grammarly-card");
    marker.id = "direct-marker";
    marker.setAttribute("data-grammarly-extension", "1");
    marker.className = "grammarly-card keep";
    document.body.appendChild(marker);

    const markedAttr = document.createElement("div");
    markedAttr.id = "marked-attr";
    document.body.appendChild(markedAttr);
    markedAttr.setAttribute("data-dashlanecreated", "1");
    markedAttr.className = "keep onepassword-pill";

    const safe = document.createElement("div");
    safe.id = "safe-observed";
    document.body.appendChild(safe);

    await new Promise((resolve) => {
      setTimeout(resolve, 80);
    });
    observer.disconnect();

    return {
      markedAttrClasses: [...markedAttr.classList],
      markedAttrHasData: markedAttr.hasAttribute("data-dashlanecreated"),
      markerConnected: marker.isConnected,
      records,
      safeSeen: records.some((record) => record.added.some((node) => node.id === "safe-observed")),
    };
  });

  expect(result.markerConnected).toBe(false);
  expect(result.markedAttrHasData).toBe(false);
  expect(result.markedAttrClasses).toEqual(["keep"]);
  expect(result.safeSeen).toBe(true);

  const serialized = JSON.stringify(result.records);
  expect(serialized).not.toContain("GRAMMARLY-CARD");
  expect(serialized).not.toContain("data-grammarly-extension");
  expect(serialized).not.toContain("data-dashlanecreated");
  expect(serialized).not.toContain("grammarly-card");
  expect(serialized).not.toContain("onepassword-pill");
});

test("DOM markers stay hidden from page MutationObservers with Research logging on", async ({
  extension,
  server,
}) => {
  // Both the adaptive logger and the decoy script wrap MutationObserver then.
  await enableResearchLogging(extension);
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const seen = await page.evaluate(async () => {
    const names = [];
    let calls = 0;
    const observer = new MutationObserver((records) => {
      calls += 1;
      for (const record of records) {
        names.push(...[...record.addedNodes].map((node) => node.nodeName));
      }
    });
    observer.observe(document.body, { childList: true });
    document.body.appendChild(document.createElement("grammarly-card"));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    const callsAfterMarkerOnly = calls;
    document.body.appendChild(document.createElement("section"));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    observer.disconnect();
    return { callsAfterMarkerOnly, names };
  });

  // A marker-only mutation never reaches the page callback; ordinary ones do.
  expect(seen).toEqual({ callsAfterMarkerOnly: 0, names: ["SECTION"] });
});

test("MutationObservers still see page nodes that carry extension opt-out attributes", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const result = await page.evaluate(async () => {
    // A detached root: the DOM scrubber never strips these attributes there.
    const root = document.createElement("div");
    const seen = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        seen.push([...record.addedNodes].map((node) => node.nodeName));
      }
    });
    observer.observe(root, { childList: true });

    const textarea = document.createElement("textarea");
    textarea.setAttribute("data-gramm", "false");
    root.appendChild(textarea);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const input = document.createElement("input");
    input.setAttribute("data-1p-ignore", "");
    root.replaceChildren(document.createElement("p"), input, document.createElement("p"));
    const taken = observer.takeRecords().map((record) => ({
      added: [...record.addedNodes].map((node) => node.nodeName),
      removed: [...record.removedNodes].map((node) => node.nodeName),
    }));

    // An injected widget stays hidden, but clearing it along with page nodes does not.
    root.appendChild(document.createElement("grammarly-card"));
    root.replaceChildren();
    const cleared = observer
      .takeRecords()
      .map((record) => [...record.removedNodes].map((node) => node.nodeName));
    observer.disconnect();
    return { cleared, seen, taken };
  });

  expect(result).toEqual({
    cleared: [["P", "INPUT", "P", "GRAMMARLY-CARD"]],
    seen: [["TEXTAREA"]],
    taken: [{ added: ["P", "INPUT", "P"], removed: ["TEXTAREA"] }],
  });
});

test("MutationObserver takeRecords hides transient extension markers", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  const taken = await page.evaluate(() => {
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { attributes: true, childList: true, subtree: true });
    const marker = document.createElement("grammarly-card");
    document.body.appendChild(marker);
    const safe = document.createElement("div");
    safe.id = "safe-taken";
    document.body.appendChild(safe);
    document.body.setAttribute("data-dashlanecreated", "1");
    const records = observer.takeRecords().map((record) => ({
      added: [...record.addedNodes].map((node) => node.nodeName),
      attributeName: record.attributeName,
      type: record.type,
    }));
    observer.disconnect();
    return records;
  });

  expect(taken).toEqual([{ added: ["DIV"], attributeName: null, type: "childList" }]);
});

test("per-site disable stops blocking extension probes", async ({ extension, server }) => {
  const probedId = "nngceckbapebfimnlniiiahkandclblb";
  const probeUrl = `chrome-extension://${probedId}/manifest.json`;

  // Pause the already-open page. After a reload a paused site gets no Static
  // code at all (content-script-registration.spec.js); this covers the
  // in-page pause that the open page relies on until then.
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );

  // Wait for the bridge to propagate the disabled state
  await page.waitForTimeout(500);

  // Fire a probe — when disabled, the fetch passes through to origFetch
  // (fails because extension not installed) and the error is swallowed.
  // Critically, our blocker's probe-logging path is NOT triggered.
  await page.evaluate(async (url) => {
    await fetch(url).catch(() => {});
  }, probeUrl);
  await page.waitForTimeout(600);

  // With disabled=true, the bridge's handleProbeBlocked should have been
  // a no-op, so no probe data should have reached the service worker.
  const storage = await extension.serviceWorker.evaluate(
    (origin) =>
      chrome.storage.local.get(["cumulative", "probe_log"]).then((stored) => ({
        cumulative: stored.cumulative || 0,
        logged: !!(stored.probe_log && stored.probe_log[origin]),
      })),
    server.origin
  );
  expect(storage.cumulative).toBe(0);
  expect(storage.logged).toBe(false);
});

test("per-site disable also stops global stripping and iframe attribute normalization", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  await page.waitForTimeout(500);

  const result = await page.evaluate(() => {
    Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
      configurable: true,
      value: { page: true },
    });
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts not-a-sandbox-token");
    return {
      hookKept: !!window.__REACT_DEVTOOLS_GLOBAL_HOOK__,
      sandbox: frame.getAttribute("sandbox"),
    };
  });

  expect(result).toEqual({ hookKept: true, sandbox: "allow-scripts not-a-sandbox-token" });
});

test("per-site disable stops blocking active vectors and CSSOM probes", async ({
  extension,
  server,
}) => {
  const probedId = "nngceckbapebfimnlniiiahkandclblb";
  const probeUrl = `chrome-extension://${probedId}/manifest.json`;

  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  await page.waitForTimeout(500);

  const vectors = await page.evaluate(async (url) => {
    const results = {};

    // EventSource
    try {
      const es = new EventSource(url);
      es.close();
      results.EventSource = "constructed";
    } catch (e) {
      results.EventSource = e.name;
    }

    // Worker
    try {
      // Worker constructor throws SecurityError for cross-origin URLs in most browsers
      // but when disabled it should attempt the real constructor.
      // We use a blob URL to avoid the cross-origin error and test the disabled path.
      // Instead, test that the wrapped constructor does not throw our custom error.
      new Worker(url);
      results.Worker = "constructed";
    } catch (e) {
      results.Worker = e.name;
    }

    // serviceWorker.register
    try {
      await navigator.serviceWorker.register(url);
      results.serviceWorker = "registered";
    } catch (e) {
      results.serviceWorker = e.name;
    }

    // CSSOM insertRule
    try {
      const sheet = new CSSStyleSheet();
      sheet.insertRule(`@import url("${url}");`);
      results.cssInsertRule = "inserted";
    } catch (e) {
      results.cssInsertRule = e.name;
    }

    // CSSOM replace
    try {
      const sheet = new CSSStyleSheet();
      await sheet.replace(`@import url("${url}");`);
      results.cssReplace = "replaced";
    } catch (e) {
      results.cssReplace = e.name;
    }

    // sendBeacon
    try {
      navigator.sendBeacon(url);
      results.sendBeacon = "sent";
    } catch (e) {
      results.sendBeacon = e.name;
    }

    // Style attribute MutationObserver: setAttribute passes through when
    // disabled, and the observer must not scrub the extension URL.
    const div = document.createElement("div");
    div.setAttribute("style", `background-image: url("${url}");`);
    document.body.appendChild(div);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    results.styleAttr = div.style.backgroundImage;

    return results;
  }, probeUrl);

  // When disabled, these should NOT produce our custom blocking behavior.
  // The only strict invariant is that no probes are logged.  The exact
  // native exception (or success) for chrome-extension:// URLs varies by
  // browser and vector, so we only assert against Static's own shapes.

  // Worker: real constructor throws SecurityError for chrome-extension URLs
  expect(vectors.Worker).toBe("SecurityError");

  // CSSOM: when disabled the real browser parses the rule.  Chromium may
  // throw SyntaxError for @import with chrome-extension:// URLs in
  // constructed stylesheets — that is native behavior, not our blocker.
  // We only care that the probe was not logged.

  // EventSource and serviceWorker.register should not have been intercepted
  // by Static's wrappers when disabled. We don't assert specific native
  // behavior because it varies by Chromium version.

  // Style attribute MutationObserver must not scrub the extension URL.
  expect(vectors.styleAttr).toContain("chrome-extension://");

  await page.waitForTimeout(300);
  const storage = await extension.serviceWorker.evaluate(
    (origin) =>
      chrome.storage.local.get(["cumulative", "probe_log"]).then((stored) => ({
        cumulative: stored.cumulative || 0,
        logged: !!(stored.probe_log && stored.probe_log[origin]),
      })),
    server.origin
  );
  expect(storage.cumulative).toBe(0);
  expect(storage.logged).toBe(false);
});

test("per-site disable stops DOM scrubber from stripping extension markers", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  // The scrubber hears about a live pause through the persona update the
  // worker's pause handler sends to the site's tabs, as the popup does.
  await extension.serviceWorker.evaluate(
    (origin) =>
      new Promise((resolve) => {
        messageHandlers.static_set_site_disabled({ disabled: true, origin }, {}, resolve);
      }),
    server.origin
  );
  await page.waitForTimeout(500);

  const result = await page.evaluate(async () => {
    // Same markers as /dom.html, added after the pause reached the page.
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="target" data-grammarly-extension="1" data-lastpass-root="1" class="keep grammarly-card lastpass-panel"></div>' +
        '<grammarly-card id="custom-card"></grammarly-card>'
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    const target = document.getElementById("target");
    const custom = document.getElementById("custom-card");
    return {
      hasGrammarlyAttr: target && target.hasAttribute("data-grammarly-extension"),
      hasLastpassAttr: target && target.hasAttribute("data-lastpass-root"),
      hasGrammarlyClass: target && target.classList.contains("grammarly-card"),
      customCardPresent: !!custom,
    };
  });

  // When disabled, the DOM scrubber should NOT remove markers
  expect(result.hasGrammarlyAttr).toBe(true);
  expect(result.hasLastpassAttr).toBe(true);
  expect(result.hasGrammarlyClass).toBe(true);
  expect(result.customCardPresent).toBe(true);
});

test("per-site disable stops replay poisoning while allowing detection logging", async ({
  extension,
  server,
}) => {
  await extension.serviceWorker.evaluate(() => chrome.storage.local.set({ replay_mode: "mask" }));
  const page = await extension.context.newPage();
  await page.goto(server.url("/replay.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  await page.waitForTimeout(500);

  const result = await page.evaluate(() => {
    document.getElementById("secret").value = "real@example.com";
    document.getElementById("secret").dispatchEvent(new Event("input", { bubbles: true }));
    return {
      appValue: window.__appValues.at(-1),
      replayValue: window.__replayRecords.at(-1)?.value,
    };
  });

  // When disabled, replay listeners should see the REAL value (no masking)
  expect(result.appValue).toBe("real@example.com");
  expect(result.replayValue).toBe("real@example.com");
});

test("per-site disable stops fingerprint masking", async ({ extension, server }) => {
  await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.set({ fingerprint_mode: "mask" })
  );
  const page = await extension.context.newPage();
  // Playwright's emulated page UA can differ from the service worker's.
  const nativeUserAgent = await page.evaluate(() => navigator.userAgent);
  await page.goto(server.url("/blank.html"));
  // Let the bridge finish its startup config first; a late reply to its
  // first request would otherwise undo the pause below.
  await page.waitForTimeout(500);
  await extension.serviceWorker.evaluate(
    (origin) => chrome.storage.local.set({ disabled_origins: { [origin]: true } }),
    server.origin
  );
  await page.waitForTimeout(500);

  const result = await page.evaluate(() => ({
    platform: navigator.platform,
    userAgent: navigator.userAgent,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));

  // When disabled, native values should be returned, not the masked personas
  expect(["Win32", "MacIntel", "Linux x86_64"]).toContain(result.platform);
  expect(result.userAgent).toBe(nativeUserAgent);
});

test("Clear log removes probe state and Noise identity while preserving preferences", async ({
  extension,
}) => {
  await extension.serviceWorker.evaluate(
    ({ id }) =>
      chrome.storage.local.set({
        cumulative: 42,
        diagnostics_mode: true,
        fingerprint_mode: "mask",
        noise_enabled: true,
        replay_mode: "chaos",
        replay_log: {
          "https://example.test": {
            total: 2,
            signals: { "global:LogRocket": 2 },
            lastUpdated: Date.now(),
          },
        },
        adaptive_log: {
          "https://example.test": {
            total: 1,
            scoreMax: 9,
            categories: { "anti-bot": 1 },
            reasons: { canvas: 1, crypto: 1, network: 1 },
            endpoints: { "https://example.test/collect": 1 },
            sources: { "inline-or-runtime": 1 },
            lastUpdated: Date.now(),
          },
        },
        diagnostic_log: {
          "https://example.test": {
            events: [
              {
                action: "blocked",
                at: Date.now(),
                extensionId: id,
                extensionPath: "/manifest.json",
                pathKind: "manifest",
                type: "probe",
                vector: "fetch",
              },
            ],
            lastUpdated: Date.now(),
            totals: { probe: 1 },
          },
        },
        compat_log: {
          "https://example.test": {
            kinds: { unhandled_blocked_fetch: 1 },
            lastUpdated: Date.now(),
            pathKinds: { manifest: 1 },
            total: 1,
            vectors: { fetch: 1 },
          },
        },
        user_secret: "secret",
        probe_log: {
          "https://example.test": {
            idCounts: { [id]: 3 },
            lastUpdated: Date.now(),
          },
        },
      }),
    { id: PROBED_ID }
  );

  const logPage = await extension.context.newPage();
  logPage.on("dialog", (dialog) => dialog.accept());
  await logPage.goto(`chrome-extension://${extension.extensionId}/log.html`);
  await logPage.getByRole("button", { name: "Clear log" }).click();

  await expect
    .poll(() =>
      extension.serviceWorker.evaluate(() =>
        chrome.storage.local.get([
          "cumulative",
          "diagnostic_log",
          "compat_log",
          "diagnostics_mode",
          "fingerprint_mode",
          "noise_enabled",
          "replay_mode",
          "probe_log",
          "replay_log",
          "adaptive_log",
          "user_secret",
        ])
      )
    )
    .toEqual({
      diagnostics_mode: true,
      fingerprint_mode: "mask",
      noise_enabled: true,
      replay_mode: "chaos",
    });
});

test("html sinks block probes that a quoted attribute or entity hides from the markup scan", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await resetStorage(extension);

  const url = probedUrl();
  // A quoted ">" ends a naive tag scan early, and the parser decodes these
  // character references after any text scan, so all three reach a live element.
  await page.evaluate(
    ([u]) => {
      const host = document.createElement("div");
      host.innerHTML = `<img alt="a > b" src="${u}">`;
      document.body.appendChild(host);
      const named = document.createElement("div");
      named.innerHTML = `<img src="${u.replace("chrome-extension:", "chrome-extension&colon;")}">`;
      document.body.appendChild(named);
      const numeric = new DOMParser().parseFromString(
        `<input src="${u.replace("chrome-extension:", "chrome&#45;extension:")}">`,
        "text/html"
      );
      document.body.appendChild(numeric.querySelector("input"));
      const range = document.createRange();
      const frag = range.createContextualFragment(
        `<video poster="${u.replace("chrome-extension:", "chrome&#x2d;extension:")}"></video>`
      );
      document.body.appendChild(frag);
    },
    [url]
  );
  await page.waitForTimeout(250);

  const storage = await extension.serviceWorker.evaluate(() =>
    chrome.storage.local.get(["probe_log"])
  );
  const entry = Object.values(storage.probe_log || {}).find(
    (e) => e && e.idCounts && e.idCounts[PROBED_ID]
  );
  expect(entry).toBeTruthy();
  // Visible surfaces report the original again (stealth), so check the block
  // at the level that matters: every probe was recorded by the sink.
  expect(entry.idCounts[PROBED_ID]).toBeGreaterThanOrEqual(4);
});

test("normalizes iframe policy attributes that a quoted angle bracket precedes in markup", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await page.waitForTimeout(100);

  const result = await page.evaluate(() => {
    const sandboxFor = (markup) => {
      const host = document.createElement("div");
      host.innerHTML = markup;
      document.body.appendChild(host);
      return host.querySelector("iframe").getAttribute("sandbox");
    };
    const unsupported = "allow-downloads-without-user-activation";
    return {
      plain: sandboxFor(`<iframe sandbox="allow-scripts ${unsupported}"></iframe>`),
      quotedBefore: sandboxFor(
        `<iframe title="a > b" sandbox="allow-scripts ${unsupported}"></iframe>`
      ),
      quotedAfter: sandboxFor(
        `<iframe sandbox="allow-scripts ${unsupported}" title="a > b"></iframe>`
      ),
    };
  });

  expect(result).toEqual({
    plain: "allow-scripts",
    quotedBefore: "allow-scripts",
    quotedAfter: "allow-scripts",
  });
});
