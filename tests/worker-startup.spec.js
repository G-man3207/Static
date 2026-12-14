// Run the real worker entry point with controllable lifecycle and storage
// events. Browser fixtures normally change the protection mode on launch,
// which makes a single wake hard to distinguish from a settings refresh.
const { expect, test } = require("@playwright/test");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { fullVersionList } = require("./helpers/ua-profile");

const read = (file) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const event = () => ({
  addListener(listener) {
    this.fire = listener;
  },
});

const bootWorker = (state, live = []) => {
  const onChanged = event();
  const runtime = {
    getURL: (file) => file,
    onInstalled: event(),
    onMessage: event(),
    onStartup: event(),
  };
  const storageCalls = [];
  const local = {
    async get(keys, callback) {
      const names =
        typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || state);
      storageCalls.push(["get", ...names]);
      const result = structuredClone(
        Object.fromEntries(
          names.map((key) => [key, Object.hasOwn(state, key) ? state[key] : keys?.[key]])
        )
      );
      callback?.(result);
      return result;
    },
    async remove(keys) {
      const names = Array.isArray(keys) ? keys : [keys];
      storageCalls.push(["remove", ...names]);
      const changes = {};
      for (const key of names) {
        changes[key] = { oldValue: state[key] };
        delete state[key];
      }
      onChanged.fire(changes, "local");
    },
    async set(updates) {
      storageCalls.push(["set", ...Object.keys(updates)]);
      const changes = {};
      for (const [key, newValue] of Object.entries(updates)) {
        changes[key] = { oldValue: state[key], newValue };
        state[key] = newValue;
      }
      onChanged.fire(changes, "local");
    },
  };
  const rules = new Map(live.map((rule) => [rule.id, rule]));
  const calls = { badges: 0, headers: 0, lists: 0, timings: [] };
  const enabled = new Set(["fingerprint_vendors"]);
  const chrome = {
    declarativeNetRequest: {
      getDynamicRules: async () => [...rules.values()],
      getEnabledRulesets: async () => [...enabled],
      async updateEnabledRulesets({ enableRulesetIds = [], disableRulesetIds = [] }) {
        calls.lists++;
        for (const id of enableRulesetIds) enabled.add(id);
        for (const id of disableRulesetIds) enabled.delete(id);
      },
      async updateDynamicRules({ addRules = [], removeRuleIds = [] }) {
        if (addRules.some((rule) => rule.action.type === "modifyHeaders")) calls.headers++;
        for (const id of removeRuleIds) rules.delete(id);
        for (const rule of addRules) rules.set(rule.id, rule);
      },
    },
    runtime,
    scripting: {
      getRegisteredContentScripts: async () => [],
      registerContentScripts: async () => {},
    },
    storage: { local, onChanged },
    tabs: {
      onRemoved: event(),
      onUpdated: event(),
      async query() {
        calls.badges++;
        return [];
      },
    },
  };
  const load = (file) => vm.runInContext(read(file), context, { filename: file });
  const timers = new Set();
  const context = vm.createContext({
    // Drive retries explicitly without waiting on the badge debounce.
    setTimeout(callback) {
      timers.add(callback);
      return callback;
    },
    clearTimeout: (callback) => timers.delete(callback),
    TextEncoder,
    URL,
    chrome,
    crypto: webcrypto,
    fetch: async (file) => JSON.parse(read(file)),
    importScripts: (...files) => files.forEach(load),
    performance: {
      now: () => 1,
      measure: (name, options) => calls.timings.push({ name, options }),
    },
  });
  const settle = async () => {
    await vm.runInContext("startupPromise", context);
    await vm.runInContext("protectionRuntimeChain", context);
    await vm.runInContext("writeChain", context);
  };
  load("service_worker.js");
  const send = (msg) =>
    new Promise((resolve) => {
      runtime.onMessage.fire(msg, {}, resolve);
    });
  return {
    calls,
    dnr: chrome.declarativeNetRequest,
    local,
    rules,
    runtime,
    send,
    settle,
    storageCalls,
    timers,
  };
};

const prefs = { captcha_vendors: false, fingerprint_vendors: true };

test("one per-site wake rebuilds headers and scoped rules once, even on first install", async () => {
  const state = { site_decisions: { "site.test": { state: "on" } } };
  const worker = bootWorker(state);
  worker.runtime.onInstalled.fire({ reason: "install" });
  await worker.settle();
  expect(state.ruleset_prefs).toEqual(prefs);
  expect(worker.calls).toMatchObject({ badges: 1, headers: 1, lists: 1 });
  expect(worker.calls.timings).toEqual([{ name: "Static: worker startup", options: { start: 1 } }]);
  expect(state.header_rules_mode).toBe("per_site");
  const { requestRuleId, initiatorRuleId } = state.header_rules["site.test"];
  expect(worker.rules.get(requestRuleId).condition.requestDomains).toEqual(["site.test"]);
  expect(worker.rules.get(initiatorRuleId).condition.initiatorDomains).toEqual(["site.test"]);

  // A real preference edit must still be applied after the capture notification.
  await worker.local.set({ ruleset_prefs: { ...prefs, captcha_vendors: true } });
  await worker.settle();
  expect(worker.calls).toMatchObject({ badges: 2, headers: 2, lists: 2 });
  expect(worker.rules.has(51001)).toBe(true);
});

const rejectScopedWrites = (worker) => {
  const update = worker.dnr.updateDynamicRules;
  worker.dnr.updateDynamicRules = async (change) => {
    if (change.addRules?.some((rule) => rule.id >= 50000)) throw new Error("quota exceeded");
    await update(change);
  };

  return () => {
    worker.dnr.updateDynamicRules = update;
  };
};

const runOnlyRetry = async (worker) => {
  expect(worker.timers.size).toBe(1);
  const [retry] = worker.timers;
  worker.timers.delete(retry);
  retry();
  await worker.settle();
  expect(worker.timers.size).toBe(0);
};

test("a failed site decision reports the error, keeps blocking and retries the saved sites", async () => {
  const state = { ruleset_prefs: prefs, site_decisions: { "old.test": { state: "on" } } };
  const worker = bootWorker(state);
  await worker.settle();
  const scoped = () => [...worker.rules.values()].filter((rule) => rule.id >= 50000);
  const original = scoped();
  expect(original.length).toBeGreaterThan(0);
  const restore = rejectScopedWrites(worker);

  const response = await worker.send({
    type: "static_set_site_decision",
    site: "new.test",
    state: "on",
  });
  await worker.settle();
  expect(response).toMatchObject({
    ok: false,
    saved: true,
    error: expect.stringMatching(/network/i),
  });
  const overview = () => worker.send({ type: "static_get_sites_overview" });
  expect((await overview()).protectionError).toBe(response.error);
  expect(scoped()).toEqual(original);
  expect(state.site_decisions["new.test"].state).toBe("on");
  expect(state.header_rules["new.test"]).toBeDefined();

  restore();
  await runOnlyRetry(worker);
  expect(scoped()).toHaveLength(original.length);
  for (const rule of scoped()) {
    expect(rule.condition.initiatorDomains).toEqual(["new.test", "old.test"]);
  }
  expect((await overview()).protectionError).toBeNull();
});

test("a permanent rejection retries once and a later mode change supersedes the failure", async () => {
  const worker = bootWorker({
    ruleset_prefs: prefs,
    site_decisions: { "old.test": { state: "on" } },
  });
  await worker.settle();
  rejectScopedWrites(worker);
  const enable = () =>
    worker.send({ type: "static_set_ruleset_enabled", id: "captcha_vendors", enabled: true });
  expect(await enable()).toMatchObject({ ok: false, saved: true });
  await runOnlyRetry(worker);
  expect((await worker.send({ type: "static_get_sites_overview" })).protectionError).toMatch(
    /network/i
  );

  expect(await enable()).toMatchObject({ ok: false });
  expect(worker.timers.size).toBe(1);
  const result = await worker.send({ type: "static_set_protection_mode", mode: "always" });
  expect(result.ok).toBe(true);
  expect(worker.timers.size).toBe(0);
  expect(await worker.dnr.getEnabledRulesets()).toHaveLength(2);
});

test("an idle wake with saved preferences only writes one batch for all sites", async () => {
  const site_decisions = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [`site${index}.test`, { state: "on" }])
  );
  const state = { header_rules_mode: "per_site", ruleset_prefs: prefs, site_decisions };
  const worker = bootWorker(state);
  await worker.settle();
  expect(worker.calls).toMatchObject({ badges: 1, headers: 1, lists: 1 });
  expect(Object.keys(state.header_rules)).toEqual(Object.keys(site_decisions));
});

test("browser startup keeps current origin headers, drops stale rules and restores pauses", async () => {
  const origin = "https://kept.test";
  const entry = { requestRuleId: 10000, initiatorRuleId: 10001 };
  const stale = "https://old-profile.test";
  const state = {
    disabled_origins: { "https://paused.test": true },
    header_rules: { [origin]: entry, [stale]: { requestRuleId: 10003, initiatorRuleId: 10004 } },
    header_rules_mode: "always",
    protection_mode: "always",
    ruleset_prefs: prefs,
  };
  const versions = fullVersionList
    .map(({ brand, version }) => `"${brand}";v="${version}"`)
    .join(", ");
  const liveRule = (id, value) => ({
    id,
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "Sec-CH-UA-Full-Version-List", operation: "set", value }],
    },
  });
  const worker = bootWorker(state, [
    liveRule(10000, versions),
    liveRule(10001, versions),
    liveRule(10002, versions),
    liveRule(10003, '"Chromium";v="100.0.0.0"'),
    liveRule(10004, '"Chromium";v="100.0.0.0"'),
  ]);
  worker.runtime.onStartup.fire();
  await worker.settle();
  expect(worker.calls.badges).toBe(1);
  expect(state.header_rules[origin]).toEqual(entry);
  expect(worker.rules.has(10000)).toBe(true);
  expect(worker.rules.has(10001)).toBe(true);
  expect(worker.rules.has(10002)).toBe(false);
  expect(state.header_rules[stale]).toBeUndefined();
  expect(worker.rules.has(10003)).toBe(false);
  expect(worker.rules.has(10004)).toBe(false);
  expect(worker.rules.get(9999).condition.excludedRequestDomains).toEqual(["paused.test"]);
  expect([...worker.rules.values()].filter((rule) => rule.priority === 1000)).toHaveLength(2);
});

test("a mode change while asleep resets the differently keyed header map", async () => {
  const state = {
    header_rules: { "site.test": { requestRuleId: 10000, initiatorRuleId: 10001 } },
    header_rules_mode: "per_site",
    protection_mode: "always",
    ruleset_prefs: prefs,
  };
  const worker = bootWorker(state, [{ id: 10000 }, { id: 10001 }]);
  await worker.settle();
  expect(state.header_rules_mode).toBe("always");
  expect(Object.keys(state.header_rules)).toEqual(["*"]);
  expect([...worker.rules.keys()]).toEqual([9999]);
});

const probeId = "a".repeat(32);
const scoutBatch = {
  type: "static_site_evidence",
  probes: [{ url: `chrome-extension://${probeId}/manifest.json`, count: 2, where: "fetch" }],
};
const tab = { id: 42, url: "https://site.test/" };
const siteKey = "site_evidence:site.test";

test("queued frame batches each read and write only their site and tab counters once", async () => {
  const state = {
    "site_evidence:other.test": { lastSeen: 5 },
    tab_seen: Object.fromEntries(Array.from({ length: 30 }, (_, at) => [at, { at, total: 1 }])),
  };
  const worker = bootWorker(state);
  await worker.settle();
  worker.storageCalls.length = 0;
  for (let frameId = 0; frameId < 8; frameId++) {
    worker.runtime.onMessage.fire(scoutBatch, { tab, frameId });
  }
  await worker.settle();
  const perBatch = [
    ["get", siteKey, "tab_seen"],
    ["set", siteKey, "tab_seen"],
  ];
  expect(worker.storageCalls).toEqual(Array(8).fill(perBatch).flat());
  expect(state[siteKey]).toMatchObject({ pages: 1, probes: { total: 16, ids: { [probeId]: 16 } } });
  expect(state.tab_seen[tab.id]).toMatchObject({ total: 16, ids: [[probeId, 16]] });
  expect(Object.keys(state.tab_seen)).toHaveLength(30);
  expect(state.tab_seen[0]).toBeUndefined();
});

test("a signal-only batch without probes skips the tab counter read and write", async () => {
  const state = {};
  const worker = bootWorker(state);
  await worker.settle();
  worker.storageCalls.length = 0;
  worker.runtime.onMessage.fire({ type: "static_site_evidence", signals: { uaReads: 3 } }, { tab });
  await worker.settle();
  expect(worker.storageCalls).toEqual([
    ["get", siteKey],
    ["set", siteKey],
  ]);
  expect(state[siteKey].uaReads).toBe(3);
  expect(state.tab_seen).toBeUndefined();
});

test("a cold wake migrates legacy evidence before merging the first frame and restores eviction order", async () => {
  const state = {
    site_evidence: {
      ...Object.fromEntries(
        Array.from({ length: 199 }, (_, i) => [`old${i}.test`, { lastSeen: i + 2 }])
      ),
      "site.test": { firstSeen: 1, lastSeen: 1, pages: 2, probes: { total: 7 } },
    },
  };
  const worker = bootWorker(state);
  worker.runtime.onMessage.fire(scoutBatch, { tab });
  await worker.settle();
  expect(state.site_evidence).toBeUndefined();
  expect(state[siteKey]).toMatchObject({ firstSeen: 1, pages: 3, probes: { total: 9 } });

  const reboot = bootWorker(state);
  reboot.runtime.onMessage.fire(scoutBatch, { tab: { id: 43, url: "https://new.test/" } });
  await reboot.settle();
  expect(state[siteKey].probes.total).toBe(9);
  expect(state["site_evidence:old0.test"]).toBeUndefined();
  expect(state["site_evidence:old1.test"]).toEqual({ lastSeen: 3 });
  expect(state["site_evidence:new.test"].probes.total).toBe(2);
  expect(Object.keys(state).filter((key) => key.startsWith("site_evidence:"))).toHaveLength(200);
});
