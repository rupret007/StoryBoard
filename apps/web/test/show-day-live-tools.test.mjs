import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");

test("show day offers stage mode and calendar subscribe without sending", () => {
  let mounted;
  function Sheet() {
    return null;
  }
  const { ShowDayLiveTools } = loadWebModule("../src/components/show-day-live-tools.tsx", {
    imports: {
      react: { useState: (value) => mounted.useState(value) },
      "@/components/mobile/BottomSheet": { BottomSheet: Sheet }
    }
  });
  mounted = mountComponent(ShowDayLiveTools);
  const stageHref = "/setlists/example-set/stage";
  const attachHref = "/operations?tab=events&event=show-1&focus=details";
  const closed = mounted.render({ stageHref, attachHref });
  const links = elements(closed).filter((node) => node.type === "a");
  assert.equal(links.find((node) => text(node) === "Open Stage mode").props.href, stageHref);
  assert.equal(links.find((node) => text(node) === "Subscribe to calendar (.ics)").props.href, "/calendar#subscribe-calendar");
  const closedSheet = elements(closed).find((node) => node.type === Sheet);
  assert.equal(closedSheet.props.open, false);
  assert.match(closedSheet.props.description, /Nothing is sent/);
  elements(closed).find((node) => node.type === "button" && text(node) === "Show actions").props.onClick();
  const open = mounted.render({ stageHref, attachHref });
  const sheet = elements(open).find((node) => node.type === Sheet);
  assert.equal(sheet.props.open, true);
  assert.equal(sheet.props.title, "Show actions");
  assert.equal(elements(sheet).find((node) => text(node) === "Open Stage mode").props.href, stageHref);
  const missing = mounted.render({ stageHref: null, attachHref });
  const attach = elements(missing).find((node) => text(node) === "Attach a setlist for Stage mode");
  assert.equal(attach.props.href, attachHref);
  assert.equal(elements(missing).some((node) => /mailto:|sms:/.test(node.props?.href ?? "")), false);
});
