#!/usr/bin/env node
// Build the Chrome release zip, or stage the same files for Firefox to adapt.
// Usage: node build-zip.js [output.zip]

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

// Exact paths only: even icons/ and rules/ can contain local or generated files.
const PACKAGE_FILES = [
  "manifest.json",
  "block.js",
  "block_adaptive.js",
  "block_element_decoys.js",
  "block_fingerprint.js",
  "block_globals.js",
  "block_iframe_attrs.js",
  "block_replay.js",
  "block_style_vectors.js",
  "block_ua.js",
  "block_utils.js",
  "block_vectors.js",
  "bridge.js",
  "dom_scrubber.js",
  "icons/icon.png",
  "icons/icon-16.png",
  "icons/icon-32.png",
  "icons/icon-48.png",
  "icons/icon-128.png",
  "lists.js",
  "log.html",
  "log.js",
  "log_diagnostics.js",
  "popup.html",
  "popup.js",
  "rules/META.json",
  "rules/captcha_vendors.json",
  "rules/fingerprint_vendors.json",
  "scout.js",
  "scout_probes.js",
  "scout_signals.js",
  "service_worker.js",
  "service_worker_utils.js",
  "signals.js",
  "site_dnr.js",
  "site_signals.js",
  "site_state.js",
  "sites.html",
  "sites.js",
  "ua_profile.js",
  "CHANGELOG.md",
  "LICENSE",
  "PRIVACY.md",
  "README.md",
];

/**
 * @param {string} zipName Output archive path.
 * @param {(stage: string) => void} [prepare] Adapt the staged copies before zipping.
 */
function buildZip(zipName, prepare) {
  const output = path.resolve(zipName);
  if (!output.toLowerCase().endsWith(".zip")) throw new Error("Output must be a .zip file");

  // zip updates existing archives in place, retaining stale entries. Build a
  // fresh archive beside the destination and replace it only after success.
  const stage = fs.mkdtempSync(path.join(path.dirname(output), ".static-build-"));
  try {
    for (const file of PACKAGE_FILES) {
      const source = path.join(__dirname, file);
      if (fs.realpathSync(source) !== source || !fs.statSync(source).isFile()) {
        throw new Error(`Expected a regular package file without symlinks: ${file}`);
      }
      const target = path.join(stage, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
    if (prepare) prepare(stage);
    execFileSync("zip", ["-q", "-MM", "package.zip", ...PACKAGE_FILES], { cwd: stage });
    fs.renameSync(path.join(stage, "package.zip"), output);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  console.log(`Created ${output}`);
}

if (require.main === module) {
  buildZip(process.argv[2] || `static-v${require("./manifest.json").version}.zip`);
}

module.exports = buildZip;
module.exports.PACKAGE_FILES = PACKAGE_FILES;
