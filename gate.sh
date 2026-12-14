#!/usr/bin/env bash
set -euo pipefail

# gate.sh — Quality gates for the Static Chrome extension.
# Run with no flags for the full suite.
#  --fast    Skip browser E2E tests (static-only check).
#  --lint    Only formatting + linting (no tests).
#  --e2e     Only browser E2E tests (skips static checks).
#  --docker  Run E2E tests inside a Docker container (xvfb).

cd "$(dirname "$0")"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

GATE_FAILED=0

pass()  { echo -e "${GREEN}[PASS]${NC} $1"; }
fail()  { echo -e "${RED}[FAIL]${NC} $1"; GATE_FAILED=1; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
header() { echo ""; echo "=== $1 ==="; }

RUN_FAST=false
RUN_LINT=false
RUN_E2E=false

for arg in "$@"; do
  case "$arg" in
    --fast|--quick) RUN_FAST=true; RUN_LINT=true ;;
    --lint|--lint-strict) RUN_LINT=true ;;
    --static) RUN_FAST=true ;;
    --e2e|--e2e-xvfb) RUN_E2E=true ;;
    --ci|--all) RUN_FAST=true; RUN_LINT=true; RUN_E2E=true ;;
    --docker) USE_DOCKER=true ;;
    --format) ;;
    *) echo "Unknown flag: $arg"; exit 1 ;;
  esac
done

# If no selective flags, run everything.
if ! $RUN_FAST && ! $RUN_LINT && ! $RUN_E2E; then
  RUN_FAST=true
  RUN_LINT=true
  RUN_E2E=true
fi

# ---------------------------------------------------------------------------
# Gate 1 — Manifest / JSON validation (static)
# ---------------------------------------------------------------------------
header "Manifest & JSON validation"
node -e "
  const fs = require('fs');
  const path = require('path');
  let errors = 0;

  // manifest.json
  try {
    const m = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
    if (m.manifest_version !== 3) { console.log('manifest_version must be 3'); errors++; }
    if (!m.name)                   { console.log('manifest missing name'); errors++; }
    if (!m.version)                { console.log('manifest missing version'); errors++; }
    // Content scripts are registered by the service worker (static validation
    // checks their files), which needs the scripting permission.
    if (!(m.permissions || []).includes('scripting')) {
      console.log('manifest missing scripting permission'); errors++;
    }
    // Verify service worker exists
    if (!m.background || !fs.existsSync(m.background.service_worker || '')) {
      console.log('missing or invalid background.service_worker'); errors++;
    }
    // Verify DNR rule resources exist
    for (const r of (m.declarative_net_request?.rule_resources || [])) {
      if (!fs.existsSync(r.path)) { console.log('missing DNR ruleset: ' + r.path); errors++; }
    }
  } catch (e) { console.log('manifest.json parse error: ' + e.message); errors++; }

  // rules/ JSON validation
  for (const f of ['rules/fingerprint_vendors.json', 'rules/captcha_vendors.json']) {
    try {
      const rules = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!Array.isArray(rules)) { console.log(f + ' is not an array'); errors++; }
    } catch (e) { console.log(f + ' parse error: ' + e.message); errors++; }
  }

  // rules/META.json
  try {
    const meta = JSON.parse(fs.readFileSync('rules/META.json', 'utf8'));
  } catch (e) { console.log('rules/META.json parse error: ' + e.message); errors++; }

  if (errors > 0) process.exit(1);
" && pass "JSON validation" || fail "JSON validation"

# ---------------------------------------------------------------------------
# Gate 2 — Formatting check
# ---------------------------------------------------------------------------
if $RUN_LINT || $RUN_FAST; then
  header "Prettier format check"
  find . \( -path ./node_modules -o -path ./_metadata -o -path ./test-results -o -path ./playwright-report -o -path ./.git \) -prune -o -type f \( -name '*.js' -o -name '*.html' -o -name '*.json' -o -name '*.md' -o -name '*.yml' \) -print0 | xargs -0 npx prettier --check 2>&1 && pass "Formatting" || fail "Formatting"
fi

# ---------------------------------------------------------------------------
# Gate 3 — ESLint
# ---------------------------------------------------------------------------
if $RUN_LINT || $RUN_FAST; then
  header "ESLint"
  npx eslint . --max-warnings=0 2>&1 && pass "Linting" || fail "Linting"
fi

# ---------------------------------------------------------------------------
# Gate 4 — Static tests (no browser)
# ---------------------------------------------------------------------------
if $RUN_FAST; then
  header "Static validation tests"
  npx playwright test tests/static-validation.spec.js 2>&1 && pass "Static tests" || fail "Static tests"
fi

# ---------------------------------------------------------------------------
# Gate 4b — Firefox package build + web-ext lint (no browser)
# ---------------------------------------------------------------------------
if $RUN_FAST; then
  header "Firefox package validation"
  # mktemp creates an empty file; zip refuses to overwrite a non-zip. Use a
  # directory + explicit zip path instead.
  FX_DIR="$(mktemp -d /tmp/static-fx-gate-XXXXXX)"
  FX_ZIP="$FX_DIR/package.zip"
  FX_SRC="$FX_DIR/src"
  mkdir -p "$FX_SRC"
  if node build-firefox.js "$FX_ZIP" 2>&1 \
    && unzip -q "$FX_ZIP" -d "$FX_SRC" \
    && npx web-ext lint --source-dir "$FX_SRC" 2>&1; then
    pass "Firefox package (build + web-ext lint)"
  else
    fail "Firefox package (build + web-ext lint)"
  fi
  rm -rf "$FX_DIR"
fi

# ---------------------------------------------------------------------------
# Gate 5 — Browser E2E tests
if $RUN_E2E; then
  header "Browser E2E tests"
  # Spec list lives in tests/e2e-specs.txt (shared with package.json's
  # test:e2e) so the two never drift apart.
  E2E_SPECS="$(grep -v '^#' tests/e2e-specs.txt | grep -v '^$' | tr '\n' ' ')"
  if ${USE_DOCKER:-false}; then
    # The image must contain the browser revision expected by the locked CLI.
    PW_VERSION="$(node -p "require('./package-lock.json').packages['node_modules/playwright'].version")"
    docker run --rm --user "$(id -u):$(id -g)" --ipc=host -v "$PWD":/work -w /work --network host \
      "mcr.microsoft.com/playwright:v${PW_VERSION}-resolute" \
      xvfb-run -a npx playwright test $E2E_SPECS --project=chromium 2>&1 && pass "E2E (Docker)" || fail "E2E (Docker)"
  else
    xvfb-run npx playwright test $E2E_SPECS --project=chromium 2>&1 && pass "E2E" || fail "E2E"
  fi
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
if [ "$GATE_FAILED" -eq 0 ]; then
  echo -e "${GREEN}All gates passed${NC}"
  exit 0
else
  echo -e "${RED}Some gates failed${NC}"
  exit 1
fi
