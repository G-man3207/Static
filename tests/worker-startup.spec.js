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
  const local = {
    async get(keys, callback) {
      const result = typeof keys === "string" ? { [keys]: state[keys] } : { ...keys, ...state };
      callback?.(result);
      return result;
    },
    async set(updates) {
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
  const chrome = {
    declarativeNetRequest: {
      getDynamicRules: async () => [...rules.values()],
      getEnabledRulesets: async () => ["fingerprint_vendors"],
      async updateEnabledRulesets() {
        calls.lists++;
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
  const context = vm.createContext({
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
  };
  load("service_worker.js");
  return { calls, local, rules, runtime, settle };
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
