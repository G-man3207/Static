// Read the shipping profile in isolation so version bumps need no test edits.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "../../ua_profile.js"), "utf8"), context);
module.exports = context.__static_ua_profile__.clientHintsFor();
