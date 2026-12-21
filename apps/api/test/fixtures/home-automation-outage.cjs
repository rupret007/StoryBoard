// Home is server rendered, so a browser route cannot intercept this read.
// Limit the failure to the disposable band created by the mobile visual spec.
const { AutomationService } = require("../../dist/automation/automation.service.js");
const view = AutomationService.prototype.view;
AutomationService.prototype.view = function (artistId, ...args) {
  if (artistId.startsWith("e2e-home-outage-")) throw new Error("Home automation fixture unavailable");
  return view.call(this, artistId, ...args);
};

// Count and optionally fail the real Home aggregate for synthetic browser bands.
// Paths stay inside the ephemeral Playwright test directory. Band ids are the
// only variable, and they must match the same safe alphabet as Home itself.
const fs = require("node:fs");
const path = require("node:path");
const homeExports = require("../../dist/dashboard/dashboard-home.service.js");
const DashboardHomeService = homeExports.DashboardHomeService;
if (typeof DashboardHomeService !== "function") {
  throw new Error("Home aggregate fixture could not find DashboardHomeService");
}

const markerDir = path.resolve(__dirname, "../../../web/test-results/bandmate-home");

function safeBandId(artistId) {
  return typeof artistId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(artistId) ? artistId : null;
}

function markerFile(artistId, suffix) {
  const id = safeBandId(artistId);
  if (!id) return null;
  const file = path.resolve(markerDir, id + suffix);
  if (file !== path.join(markerDir, id + suffix) || !file.startsWith(markerDir + path.sep)) return null;
  return file;
}

function noteHomeRead(artistId) {
  const file = markerFile(artistId, ".reads");
  if (!file) return;
  try {
    fs.mkdirSync(markerDir, { recursive: true });
    fs.appendFileSync(file, "1\n");
  } catch {
    // The browser journey still fails later if the marker never appears.
  }
}

function homeForcedUnavailable(artistId) {
  const file = markerFile(artistId, ".unavailable");
  if (!file) return false;
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

const read = DashboardHomeService.prototype.read;
DashboardHomeService.prototype.read = function (artistId, ...args) {
  noteHomeRead(artistId);
  if (homeForcedUnavailable(artistId)) throw new Error("Home aggregate fixture unavailable");
  return read.call(this, artistId, ...args);
};
