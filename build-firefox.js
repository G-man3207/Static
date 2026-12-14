#!/usr/bin/env node
// build-firefox.js — Build a Firefox-compatible extension zip.
//
// Firefox DNR does not support "webtransport" or "webbundle" resource types.
// This script adapts the shared release files, stripping those unsupported
// types from the DNR rule JSON files and the service worker's
// ALL_RESOURCE_TYPES array, then produces a zip ready for AMO submission.
//
// Usage:  node build-firefox.js [output.zip]

const fs = require("fs");
const path = require("path");
const buildZip = require("./build-zip");

const UNSUPPORTED_RESOURCE_TYPES = ["webtransport", "webbundle"];

function stripUnsupportedTypes(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  const rules = JSON.parse(content);
  let modified = false;
  for (const rule of rules) {
    if (rule.condition && Array.isArray(rule.condition.resourceTypes)) {
      const before = rule.condition.resourceTypes.length;
      rule.condition.resourceTypes = rule.condition.resourceTypes.filter(
        (t) => !UNSUPPORTED_RESOURCE_TYPES.includes(t)
      );
      if (rule.condition.resourceTypes.length !== before) modified = true;
    }
  }
  if (modified) {
    fs.writeFileSync(filePath, `${JSON.stringify(rules, null, 2)}\n`);
  }
  return modified;
}

function stripTypesFromServiceWorker(filePath) {
  let content = fs.readFileSync(filePath, "utf8");
  const before = content;
  for (const typeName of UNSUPPORTED_RESOURCE_TYPES) {
    // Remove lines like:  "webtransport",
    content = content.replace(new RegExp(`^\\s*"${typeName}",\\s*\\n`, "gm"), "");
  }
  // Blank any leftover quoted type names (comparisons, comments, retries)
  // so the packaged worker cannot mention types Firefox DNR rejects.
  for (const typeName of UNSUPPORTED_RESOURCE_TYPES) {
    content = content.split(`"${typeName}"`).join('""');
  }
  if (content !== before) {
    fs.writeFileSync(filePath, content);
    return true;
  }
  return false;
}

// --- Main ---
const fxManifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
const zipName = process.argv[2] || `static-v${fxManifest.version}-firefox.zip`;

// AMO rejects packages without a gecko ID or the built-in data-consent keys.
const gecko = fxManifest.browser_specific_settings?.gecko;
if (!gecko || !gecko.id) {
  console.error("FAIL: browser_specific_settings.gecko.id missing from manifest.json");
  process.exit(1);
}
const dataCollection = gecko.data_collection_permissions;
if (!dataCollection || !(dataCollection.required || []).includes("none")) {
  console.error(
    "FAIL: gecko.data_collection_permissions.required must include 'none' (AMO requirement)"
  );
  process.exit(1);
}

buildZip(zipName, (stage) => {
  const rulesDir = path.join(stage, "rules");
  for (const file of fs.readdirSync(rulesDir)) {
    if (!file.endsWith(".json") || file === "META.json") continue;
    if (stripUnsupportedTypes(path.join(rulesDir, file))) {
      console.log(`  Stripped types from rules/${file}`);
    }
  }
  if (stripTypesFromServiceWorker(path.join(stage, "service_worker.js"))) {
    console.log("  Stripped types from service_worker.js");
  }

  // Firefox falls back to an event page when service workers are unavailable.
  // Load the dependencies before service_worker.js, in importScripts order.
  fxManifest.background.scripts = [
    "lists.js",
    "signals.js",
    "site_state.js",
    "site_signals.js",
    "site_dnr.js",
    "ua_profile.js",
    "service_worker_utils.js",
    "service_worker.js",
  ];
  // Chrome-only key; Firefox warns about unknown manifest keys.
  delete fxManifest.minimum_chrome_version;
  fs.writeFileSync(path.join(stage, "manifest.json"), `${JSON.stringify(fxManifest, null, 2)}\n`);
  console.log("  Added background.scripts fallback to manifest");
});
