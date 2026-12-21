// Derives the exact set of BullMQ job names the queue worker dispatches, by
// reading the processor's own switch statement rather than hand-maintaining
// a parallel list. A new job name that is not added to JOB_SCOPE below fails
// tenant-inventory.test.mjs with an actionable diagnostic.
import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const processorPath = fileURLToPath(new URL("../src/workflow-automation/workflow-job-processor.service.ts", import.meta.url));
const queuePath = fileURLToPath(new URL("../src/queue/storyboard-queue.service.ts", import.meta.url));
export const processorSource = readFileSync(processorPath, "utf8");
export const queueSource = readFileSync(queuePath, "utf8");

function parse(source) {
  const tree = ts.createSourceFile("worker.ts", source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) throw new Error("Invalid worker source");
  return tree;
}

function nodes(tree, predicate) {
  const result = [];
  function visit(node) {
    if (predicate(node)) result.push(node);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return result;
}

function method(tree, name) {
  const matches = nodes(tree, n => ts.isMethodDeclaration(n) && n.name.getText() === name);
  if (matches.length !== 1) throw new Error(`Expected one ${name} method`);
  return matches[0].body;
}

export function discoverJobs(processor, queue, extraSources = []) {
  const processorTree = parse(processor);
  const dispatch = method(processorTree, "dispatch");
  const switches = nodes(dispatch, ts.isSwitchStatement);
  const branch = switches[0];
  if (switches.length !== 1 || branch.parent !== dispatch || branch.expression.getText() !== "job.name" ||
      dispatch.statements.length !== 7 || dispatch.statements[4] !== branch ||
      !ts.isVariableStatement(dispatch.statements[0]) || !ts.isVariableStatement(dispatch.statements[3]) ||
      !ts.isExpressionStatement(dispatch.statements[5]) || !ts.isReturnStatement(dispatch.statements[6]) ||
      nodes(dispatch, ts.isIfStatement).length !== 4 || nodes(dispatch, ts.isConditionalExpression).length) {
    throw new Error("Unexpected dispatch form");
  }
  const names = branch.caseBlock.clauses.map(clause => {
    if (!ts.isCaseClause(clause) || !ts.isStringLiteral(clause.expression)) throw new Error("Expected literal job case");
    return clause.expression.text;
  });
  const tree = parse(queue);
  function workers(source) {
    const names = new Set(["Worker"]);
    for (const spec of nodes(source, ts.isImportSpecifier)) {
      if (spec.propertyName?.text === "Worker") names.add(spec.name.text);
    }
    return nodes(source, n => ts.isNewExpression(n) && names.has(n.expression.getText().split(".").at(-1)));
  }
  const sites = workers(tree);
  if (sites.length !== 1 || sites[0].parent.parent !== method(tree, "createWorker") ||
      sites[0].arguments[1]?.getText() !== "(job) => this.processJob(job)" ||
      workers(processorTree).length || extraSources.some(source => workers(parse(source)).length)) {
    throw new Error("Unaccounted Worker site");
  }
  const constants = nodes(tree, n => ts.isVariableDeclaration(n) && n.name.getText() === "BOOKING_AGENT_RUN_JOB");
  const job = constants[0];
  const processJob = method(tree, "processJob");
  const conditions = nodes(processJob, ts.isIfStatement).map(n => n.expression.getText());
  if (constants.length !== 1 || !(job.parent.flags & ts.NodeFlags.Const) ||
      !job.initializer || !ts.isStringLiteral(job.initializer) || job.initializer.text !== "booking-agent.run" ||
      conditions.length !== 4 || conditions[1] !== "job.name === BOOKING_AGENT_RUN_JOB" ||
      conditions[3] !== "isScan(job.name) && job.opts.repeat" ||
      nodes(processJob, n => ts.isSwitchStatement(n) || ts.isConditionalExpression(n)).length) {
    throw new Error("Unexpected queue dispatch or booking constant");
  }
  return [...names, job.initializer.text];
}

const root = new URL("../src/", import.meta.url);
const extraSources = readdirSync(root, { recursive: true })
  .filter(file => /\.[cm]?[jt]sx?$/.test(file) && ![processorPath, queuePath].includes(fileURLToPath(new URL(file, root))))
  .map(file => readFileSync(new URL(file, root), "utf8"))
  .filter(source => source.includes("Worker"));
export const allJobNames = discoverJobs(processorSource, queueSource, extraSources);


export const SCANNED_BAND_SCOPE =
  "band: a parent scan tick carries no artistId; scanTargets() fans it out into one child job per band, " +
  "each stamped with that band's artistId before dispatch";

/** name -> justification string. Every entry must name how the job is tenant-scoped, or an explicit global reason. */
export const JOB_SCOPE = {
  "task.check-overdue": SCANNED_BAND_SCOPE,
  "followup.check-stale": SCANNED_BAND_SCOPE,
  "digest.generate.daily": SCANNED_BAND_SCOPE,
  "digest.generate.weekly": SCANNED_BAND_SCOPE,
  "urgent.telegram.scan": SCANNED_BAND_SCOPE,
  "showday.telegram.scan": SCANNED_BAND_SCOPE,
  "manager.schedule.scan": SCANNED_BAND_SCOPE,
  "booking-replies.sync": SCANNED_BAND_SCOPE,
  "integrations.token-health": SCANNED_BAND_SCOPE,
  "band.deletion.execute": SCANNED_BAND_SCOPE,
  "invite.send": "band: carries artistId; re-verified against the ArtistMembershipInvite row before sending",
  "approval.notify": "band: carries artistId; re-verified against the ApprovalRequest row before notifying",
  "membership.invite_accepted": "band: carries artistId",
  "integration.connection_changed": "band: carries artistId",
  "research.refresh": "band: carries artistId",
  "booking-agent.run": "band: carries artistId; checked against bandJobsPaused before running",
  "venue.enrich": "indirect: carries venueId only; venueEnrich() resolves the owning band's Venue.artistId before writing its audit event"
};
