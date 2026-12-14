const { expect, test: base } = require("./extension-fixture");
const { enableFingerprintMask, setStorage } = require("./extension");

const hasWebGL = (page) =>
  page.evaluate(() => !!document.createElement("canvas").getContext("webgl"));

const test = base.extend({
  // Turning off fingerprint_mode alone still loads the UA wrapper. Exclude the
  // origin for the control document, then resume it for the masking reload.
  page: async ({ extension, server }, use) => {
    await setStorage(extension, { disabled_origins: { [server.origin]: true } });
    const page = await extension.context.newPage();
    await page.goto(server.url("/blank.html"));
    await setStorage(extension, { disabled_origins: {} });
    await use(page);
  },
  webglPage: async ({ extension, page }, use) => {
    test.skip(!(await hasWebGL(page)), "Chromium cannot create a WebGL context without Static");
    await enableFingerprintMask(extension, page);
    expect(await hasWebGL(page), "Masking removed WebGL context support").toBe(true);
    await use(page);
  },
});

module.exports = { expect, hasWebGL, test };
