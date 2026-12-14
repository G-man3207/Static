// Static — shared site decisions and pause scope. No storage or browser APIs.
globalThis.__static_site_state__ = (() => {
  const normalizeDecisionState = (state) =>
    state === "on" || state === "off" ? state : "undecided";
  const normalizeProtectionMode = (mode) => (mode === "always" ? "always" : "per_site");
  const protectionModeFor = (settings) => normalizeProtectionMode(settings?.protection_mode);

  const decisionStateFor = (siteKey, decisions) =>
    normalizeDecisionState(siteKey ? decisions?.[siteKey]?.state : undefined);

  const siteDecisionsOn = (decisions) =>
    Object.keys(decisions || {})
      .filter((siteKey) => decisionStateFor(siteKey, decisions) === "on")
      .sort();

  const pausedOrigins = (disabledOrigins) =>
    Object.keys(disabledOrigins || {}).filter((origin) => disabledOrigins[origin]);

  const PATTERN_HOST_RE = /^[a-z0-9.-]+$/;

  // Firefox never matches patterns with ports, and one malformed pattern makes
  // the browser reject the whole registration. Only plain http(s) hostnames
  // become patterns; any other paused origin keeps the in-page pause.
  const pausedOriginPattern = (origin) => {
    let url;
    try {
      url = new URL(origin);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!PATTERN_HOST_RE.test(url.hostname)) return null;
    return `${url.protocol}//${url.hostname}/*`;
  };

  // Pause entries match across ports only when a browser pattern exists.
  const matchesPauseFor = (origin) => {
    const pattern = pausedOriginPattern(origin);
    return (key) => key === origin || (!!pattern && pausedOriginPattern(key) === pattern);
  };

  const pausedOriginsLike = (origin, disabledOrigins) =>
    pausedOrigins(disabledOrigins).filter(matchesPauseFor(origin));

  const isOriginPaused = (origin, disabledOrigins) =>
    !!origin && pausedOrigins(disabledOrigins).some(matchesPauseFor(origin));

  // Both settings survive mode switches. Only the active one determines
  // protection, and an extension page without a web origin is never masked.
  const siteStateFor = (origin, siteKey, settings) => {
    const mode = protectionModeFor(settings);
    const decision = decisionStateFor(siteKey, settings.site_decisions);
    const paused = isOriginPaused(origin, settings.disabled_origins);
    const protectedHere = !!origin && (mode === "always" ? !paused : decision === "on");
    return { decision, mode, paused, protectedHere };
  };

  return {
    decisionStateFor,
    isOriginPaused,
    matchesPauseFor,
    normalizeDecisionState,
    normalizeProtectionMode,
    pausedOriginPattern,
    pausedOrigins,
    pausedOriginsLike,
    protectionModeFor,
    siteDecisionsOn,
    siteStateFor,
  };
})();
