/** Pure helpers for the post-deploy browser smoke (`pnpm smoke:live`). */
import { join, resolve } from "node:path";

export const MIN_TAP_PX = 44;

export const SMOKE_PAGES = [
  { id: "B1", path: "/dashboard" },
  { id: "C1", path: "/venues" },
  { id: "C2", path: "/booking" },
  { id: "C3", path: "/booking?tab=replies" },
  { id: "E2", path: "/booking?tab=campaigns" },
  { id: "F1", path: "/show-day" },
  { id: "G3", path: "/team" },
  { id: "G4", path: "/grok-bot" },
  { id: "G5", path: "/duder" }
];

/** Stage mode lives at /setlists/:id/stage, so it is reached through a link on one of these. */
export const STAGE_LINK_PAGES = ["/show-day", "/operations?tab=music"];

export const TAP_TARGET_SELECTOR =
  "button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], summary";

/**
 * Runs inside the page through `page.evaluate`, so it must stay self-contained:
 * DOM access only, no references to anything outside its own body.
 */
export function collectTapFacts(selector) {
  const vw = document.documentElement.clientWidth;
  const overflow = document.documentElement.scrollWidth - vw;
  const describe = (el) =>
    el.tagName + "." + String(el.getAttribute("class") || "").split(" ")[0] + " '" + (el.textContent || "").trim().slice(0, 30) + "'";
  const wide = [];
  if (overflow > 0) {
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width > 0 && r.left < vw && getComputedStyle(el).position !== "fixed") {
        wide.push(describe(el) + " right=" + Math.round(r.right));
        if (wide.length > 4) break;
      }
    }
  }
  const candidates = [...document.querySelectorAll(selector)].map((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const label = ["checkbox", "radio"].includes(el.type) ? el.closest("label") : null;
    return {
      label: (el.getAttribute("aria-label") || el.textContent || el.placeholder || el.tagName).trim().replace(/\s+/g, " ").slice(0, 32),
      width: r.width,
      height: r.height,
      left: r.left,
      right: r.right,
      hidden: cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0,
      inHiddenTree: Boolean(el.closest("[aria-hidden=true],[inert]")),
      inlineTextLink: el.tagName === "A" && cs.display === "inline" && Boolean(el.closest("p, li")),
      checkboxLabelHeight: label ? label.getBoundingClientRect().height : null
    };
  });
  return { vw, overflow, wide, candidates };
}

/** Same rules and exceptions as the original hand-run sweep's mobile audit. */
export function findSmallTapTargets(candidates, vw, min = MIN_TAP_PX) {
  return candidates
    .filter((c) => {
      if (c.width === 0 || c.height === 0 || c.hidden) return false;
      if (c.right <= 0 || c.left >= vw) return false; // off-canvas drawer
      if (c.inHiddenTree) return false;
      if (c.inlineTextLink) return false; // WCAG 2.5.8 inline exception
      if (c.checkboxLabelHeight !== null && c.checkboxLabelHeight >= min) return false;
      return c.height < min;
    })
    .map((c) => `${c.label} ${Math.round(c.width)}x${Math.round(c.height)}`);
}

/** The only tolerated HTTP failure: the API refusing a signed-out visitor. */
export function isAllowedHttpFailure(status, url, { signedOut, apiBase }) {
  return Boolean(signedOut) && (status === 401 || status === 403) && url.startsWith(`${apiBase}/`);
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const firstLine = (message) =>
  String(message ?? "").replace(ANSI, "").split("\n")[0].replace(/^Error: /, "").slice(0, 240);

/** Flatten a Playwright JSON report into one row per test per project. */
export function summarizeResults(report) {
  const rows = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const [id, ...rest] = spec.title.split(" ");
      for (const run of spec.tests ?? []) {
        const last = run.results?.at(-1);
        const status = run.status === "skipped" ? "skip" : run.status === "unexpected" ? "fail" : "pass";
        const note = status === "skip"
          ? run.annotations?.find((item) => item.type === "skip")?.description
          : status === "fail" ? last?.error?.message ?? last?.status : "";
        rows.push({ project: run.projectName, id, title: rest.join(" "), status, ms: last?.duration ?? 0, detail: firstLine(note) });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  for (const error of report.errors ?? []) {
    rows.push({ project: "-", id: "RUN", title: "playwright", status: "fail", ms: 0, detail: firstLine(error.message) });
  }
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const row of rows) counts[row.status] += 1;
  return { rows, counts };
}

export function formatTable(rows) {
  const line = (cells) =>
    [cells[0].padEnd(6), cells[1].padEnd(13), cells[2].padEnd(3), cells[3].padEnd(22), cells[4].padStart(6), cells[5]].join("  ").trimEnd();
  return [
    line(["STATUS", "PROJECT", "ID", "TITLE", "ms", "detail"]),
    ...rows.map((r) => line([r.status.toUpperCase(), r.project, r.id, r.title, String(r.ms), r.detail]))
  ].join("\n");
}

export function redactSecrets(text, secrets) {
  return secrets
    .filter((secret) => typeof secret === "string" && secret.length >= 4)
    .reduce((output, secret) => output.split(secret).join("[redacted]"), text);
}

export class SmokeConfigError extends Error {}

function httpUrl(name, value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new SmokeConfigError(`${name} must be an absolute http(s) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SmokeConfigError(`${name} must be an absolute http(s) URL`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SmokeConfigError(`${name} must not contain credentials, a query or a fragment`);
  }
  return value.replace(/\/+$/, "");
}

export function resolveSmokeConfig(env, { root = process.cwd(), now = new Date() } = {}) {
  const baseUrl = httpUrl("SMOKE_BASE_URL", env.SMOKE_BASE_URL || "http://localhost:3000");
  const apiUrl = httpUrl("SMOKE_API_URL", env.SMOKE_API_URL || `${baseUrl}/api`);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  return {
    baseUrl,
    apiUrl,
    outDir: env.SMOKE_OUT_DIR ? resolve(env.SMOKE_OUT_DIR) : join(root, "smoke-artifacts", stamp),
    requireLogin: env.SMOKE_REQUIRE_LOGIN === "1",
    release: env.SMOKE_RELEASE || null
  };
}

/** 1 browser failure, 2 new Sentry issues, 3 Sentry query error, 4 Sentry config error, 0 otherwise. */
export function smokeExitCode({ browserFailed, sentryStatus }) {
  if (sentryStatus === "config") return 4;
  if (browserFailed) return 1;
  if (sentryStatus === "fail") return 2;
  if (sentryStatus === "error") return 3;
  return 0;
}
