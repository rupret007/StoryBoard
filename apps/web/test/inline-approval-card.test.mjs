import assert from "node:assert/strict";
import test from "node:test";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

class ApiHttpError extends Error { status = 409; }
const base = { artistId: "a", approvalId: "1", revision: 1, contentHash: "a".repeat(64), mailbox: "mock",
  message: { to: "buyer@example.test", subject: "Pitch", body: "Original" }, canDecide: true, canEdit: true,
  canSend: true, report: { verdict: "pass", findings: [] }, status: "pending", delivery: "none" };

async function mount(initial = base, mutate = () => ({ ...base, status: "rejected", canDecide: false })) {
  const calls = [];
  let current = initial;
  let mounted = false;
  const hooks = mountComponent(() => useApprovalDecision(initial.artistId, initial.approvalId));
  const { useApprovalDecision } = loadWebModule("../src/components/approval-card/use-approval-decision.ts", {
    globals: { AbortController },
    imports: { react: { ...hooks, useEffect(fn) { if (!mounted) { mounted = true; fn(); } } },
      "@/lib/api": { ApiHttpError, scopedApiFetch: () => async (_, options) => {
        if (options.method === "PATCH") { calls.push(options.json); current = await mutate(); }
        return current;
      } } }
  });
  hooks.render();
  await new Promise(resolve => setImmediate(resolve));
  const { InlineApprovalCard } = loadWebModule("../src/components/approval-card/inline-approval-card.tsx", {
    imports: { react: { useRef: () => ({ current: null }) }, "./use-approval-decision": { useApprovalDecision: () => hooks.render() } }
  });
  const tree = () => elements(InlineApprovalCard(initial));
  return { calls, state: () => hooks.render(), update: row => { current = row; }, tree,
    button: label => tree().find(el => el.type === "button" && el.props.children === label)?.props,
    heading: () => tree().find(el => el.type === "h3").props.children };
}

test("viewer has no edit, approve or reject path", async () => {
  const ui = await mount({ ...base, canDecide: false, canEdit: false, canSend: false });
  for (const label of ["Edit draft", "Approve only", "Reject"]) assert.equal(ui.button(label), undefined);
  for (const op of ["edit", "approve", "reject"]) await ui.state().run(op);
  assert.equal(ui.calls.length, 0);
});

test("409 refresh preserves unsaved text and requires explicit review before approving", async () => {
  const ui = await mount(base, () => { throw new ApiHttpError(); });
  ui.state().setDraft({ ...base.message, body: "My unsaved words" });
  ui.update({ ...base, revision: 2, contentHash: "b".repeat(64) });
  await ui.state().run("edit");
  assert.equal(ui.state().card.revision, 2);
  assert.match(ui.state().notice, /Updated to revision 2.*review before approving/);
  assert.equal(ui.state().draft.body, "My unsaved words");
  assert.equal(ui.state().needsRefresh, true);
  await ui.state().run("approve");
  assert.equal(ui.calls.length, 1);
  ui.state().acknowledgeRefresh();
  assert.equal(ui.state().needsRefresh, false);
  assert.equal(ui.state().notice, "");
  // Review text is preserved. Reviewing the fresh revision does not discard it.
  assert.equal(ui.state().draft.body, "My unsaved words");
});

test("a pitch refused for missing Gmail says so and stays ready to approve", async () => {
  const refusal = Object.assign(new ApiHttpError(GMAIL_NOT_CONNECTED), { status: 400 });
  for (const operation of ["approve_and_send", "approve"]) {
    const ui = await mount(base, () => { throw refusal; });
    await ui.state().run(operation);
    assert.match(ui.state().notice, /^Gmail is not connected\. Nothing was drafted or sent\..*copy the message/);
    assert.equal(ui.state().needsRefresh, false);
    assert.equal(ui.button("Approve only").disabled, false);
    assert.ok(ui.tree().some(el => el.props?.role === "alert" && el.props.children === GMAIL_NOT_CONNECTED));
  }
  // Any other refusal still asks for a fresh look first.
  const other = await mount(base, () => { throw Object.assign(new ApiHttpError("No"), { status: 400 }); });
  await other.state().run("approve");
  assert.match(other.state().notice, /Could not confirm the change/);
  assert.equal(other.state().needsRefresh, true);
});

test("rejection binds the displayed version", async () => {
  const ui = await mount();
  await ui.state().run("reject");
  assert.equal(ui.calls[0].decision, "reject");
  assert.equal(ui.calls[0].contentHash, base.contentHash);
  assert.equal(ui.calls[0].expectedRevision, 1);
  assert.match(ui.heading(), /rejected/);
});

test("same tick double tap sends one decision", async () => {
  const ui = await mount();
  const { run } = ui.state();
  await Promise.all([run("approve_and_send"), run("approve_and_send")]);
  assert.equal(ui.calls.length, 1);
});

test("blocked or missing checks never enable approval", async () => {
  for (const report of [undefined, { verdict: "block", findings: [] }]) {
    const ui = await mount({ ...base, report });
    assert.ok(ui.button("Approve only").disabled);
    assert.ok(ui.button("Approve & Send").disabled);
    assert.equal(ui.button("Reject").disabled, false);
  }
});

test("a mailbox change since scheduling never enables approve, but reject still works", async () => {
  const ui = await mount({ ...base, mailboxChanged: true, canSend: false });
  assert.ok(ui.button("Approve only").disabled);
  assert.equal(ui.button("Reject").disabled, false);
  await ui.state().run("approve");
  assert.equal(ui.calls.length, 0);
  await ui.state().run("reject");
  assert.equal(ui.calls.length, 1);
});

test("uncertain delivery after a decision announces a warning, not a confirmation", async () => {
  const ui = await mount(base, () => ({ ...base, status: "approved", canDecide: false, delivery: "uncertain" }));
  await ui.state().run("approve");
  assert.equal(ui.state().notice, "Delivery uncertain. Check Gmail before retrying.");
});

test("mailbox renders a human label, never the raw hashed mailbox id", async () => {
  const hash = "f".repeat(64);
  for (const [mailbox, label] of [["mock", "No Gmail to send from"], ["env", "Configured mailbox"], [hash, "Connected Gmail"]]) {
    const ui = await mount({ ...base, mailbox });
    const mailboxLine = ui.tree().find(el => el.type === "p" && JSON.stringify(el.props.children).includes("Mailbox"));
    const rendered = JSON.stringify(mailboxLine.props.children);
    assert.ok(rendered.includes(label), rendered);
    assert.ok(!rendered.includes(hash), rendered);
  }
});

test("only verified delivery reads Sent", async () => {
  for (const delivery of ["none", "simulated", "pending", "failed", "uncertain", "drafted", "sent"]) {
    const ui = await mount({ ...base, status: "executed", delivery });
    assert.equal(ui.heading().includes("Sent"), delivery === "sent");
  }
});

test("new band mount starts without the previous edit", async () => {
  const old = await mount();
  old.state().setDraft(base.message);
  const next = await mount({ ...base, artistId: "b" });
  assert.equal(next.state().card.artistId, "b");
  assert.equal(next.state().draft, undefined);
});

test("artistId changing on the same hook instance resets draft, history, notice and needsRefresh before refetching", async () => {
  let artistId = "a";
  const cardFor = (id) => ({ ...base, artistId: id, canReadHistory: true });
  let current = cardFor(artistId);
  const hooks = mountComponent(() => useApprovalDecision(artistId, base.approvalId));
  let lastDeps;
  const { useApprovalDecision } = loadWebModule("../src/components/approval-card/use-approval-decision.ts", {
    globals: { AbortController },
    imports: {
      react: { ...hooks, useEffect: (fn, deps) => {
        if (!lastDeps || deps.some((value, index) => value !== lastDeps[index])) { lastDeps = deps; fn(); }
      } },
      "@/lib/api": { ApiHttpError, scopedApiFetch: () => async (path) =>
        path.endsWith("/decisions") ? [{ id: "d1", kind: "approve", expectedRevision: 1, outcome: "accepted" }] : current }
    }
  });
  hooks.render();
  await new Promise(resolve => setImmediate(resolve));
  let state = hooks.render();
  assert.equal(state.card.artistId, "a");
  state.setDraft(base.message);
  await state.toggleHistory();
  state = hooks.render();
  assert.ok(state.history?.length);

  artistId = "b";
  current = cardFor("b");
  state = hooks.render();
  // The reset happens synchronously on the render that observes the new artistId,
  // before the new card's fetch has a chance to resolve.
  assert.equal(state.card, undefined);
  assert.equal(state.draft, undefined);
  assert.equal(state.history, undefined);
  assert.equal(state.notice, "");
  assert.equal(state.needsRefresh, false);

  await new Promise(resolve => setImmediate(resolve));
  state = hooks.render();
  assert.equal(state.card.artistId, "b");
});

test("unverified refresh hides stale actions and requires review after recovery", async () => {
  const ui = await mount(base, () => { throw new ApiHttpError(); });
  ui.update(undefined);
  await ui.state().run("approve");
  assert.equal(ui.state().card, undefined);
  assert.equal(ui.button("I've reviewed this"), undefined);
  ui.update({ ...base, revision: 2 });
  await ui.state().run("refresh");
  await ui.state().run("refresh");
  assert.equal(ui.state().needsRefresh, true);
  assert.equal(ui.button("Edit draft").disabled, true);
  assert.equal(ui.button("Approve only").disabled, true);
  assert.equal(ui.tree().filter(el => el.props.role === "alert").length, 1);
  ui.state().acknowledgeRefresh();
  assert.equal(ui.button("Approve only").disabled, false);
});
