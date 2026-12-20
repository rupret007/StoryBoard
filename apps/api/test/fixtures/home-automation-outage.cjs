// Home is server rendered, so a browser route cannot intercept this read.
// Limit the failure to the disposable band created by the mobile visual spec.
const { AutomationService } = require("../../dist/automation/automation.service.js");
const view = AutomationService.prototype.view;
AutomationService.prototype.view = function (artistId, ...args) {
  if (artistId.startsWith("e2e-home-outage-")) throw new Error("Home automation fixture unavailable");
  return view.call(this, artistId, ...args);
};
