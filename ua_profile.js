// Static - the page, request headers and popup share one desktop UA profile.
(() => {
  const DEFAULT_PERSONA = {
    architecture: "x86",
    bitness: "64",
    os: "windows",
    platform: "Win32",
    uaDataPlatform: "Windows",
    uaOs: "Windows NT 10.0; Win64; x64",
  };
  const FULL_VERSION = "152.0.0.0";
  const FULL_VERSION_LIST = [
    { brand: "Chromium", version: FULL_VERSION },
    { brand: "Google Chrome", version: FULL_VERSION },
    { brand: "Not.A/Brand", version: "24.0.0.0" },
  ];
  const BRANDS = FULL_VERSION_LIST.map(({ brand, version }) => ({
    brand,
    version: version.split(".")[0],
  }));

  const appVersionFor = (p) =>
    `5.0 (${p.uaOs || DEFAULT_PERSONA.uaOs}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FULL_VERSION} Safari/537.36`;
  const userAgentFor = (p) => `Mozilla/${appVersionFor(p)}`;

  // Page callers can mutate the returned arrays and entries between reads.
  const copyBrands = (list) => list.map(({ brand, version }) => ({ brand, version }));
  const lowEntropyFor = (p) => ({
    brands: copyBrands(BRANDS),
    mobile: false,
    platform: p.uaDataPlatform,
  });
  const clientHintsFor = (p = DEFAULT_PERSONA) => ({
    ...lowEntropyFor(p),
    architecture: p.architecture,
    bitness: p.bitness,
    formFactors: ["Desktop"],
    fullVersionList: copyBrands(FULL_VERSION_LIST),
    model: "",
    platformVersion: p.os === "windows" ? "10.0.0" : "15.0.0",
    uaFullVersion: FULL_VERSION,
    wow64: false,
  });

  const profile = { DEFAULT_PERSONA, appVersionFor, clientHintsFor, lowEntropyFor, userAgentFor };
  // MAIN-world scripts share a temporary object removed by block_globals.js.
  // The worker and popup load this file as a standalone classic script.
  const utils = globalThis.__static_block_utils__;
  if (utils) utils.uaProfile = profile;
  else globalThis.__static_ua_profile__ = profile;
})();
