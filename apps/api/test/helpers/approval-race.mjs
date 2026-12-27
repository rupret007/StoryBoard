import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import db from "../../dist/lib/prisma.js";
import api from "../../dist/approvals/approvals.service.js";
import { review } from "./approval-review.mjs";

export async function fixture(t, provider) {
  process.env.DATABASE_URL = requireTestDatabaseUrl();
  const client = db.createPrismaClient();
  const actor = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  const artistId = randomUUID();
  const other = randomUUID();
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artistId, other] } } });
    await client.artist.deleteMany({ where: { id: { in: [artistId, other] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  for (const id of [artistId, other]) {
    await client.artist.create({ data: { id, slug: id, name: "Example" } });
    await client.artistMembership.create({ data: { artistId: id, operatorId: actor.id, role: "owner" } });
  }
  const service = new api.ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => ({ gmailSimulation: true, gmail: { mode: "mock", draftMessage: provider } })
  }, { enqueueApprovalNotify: async () => {} });
  const { id } = await client.approvalRequest.create({ data: { artistId, title: "Draft", status: "pending", actionType: "outbound_email_batch",
    payload: { drafts: [{ message: { to: "to@example.test", subject: "A date", body: "Friday?" } }] } } });
  const row = await service.get(artistId, id);
  const input = { ...review(row), decision: "approve", surface: "web_approvals" };
  const decide = (patch = {}) => service.decisions.decide(artistId, id, actor, { ...input, ...patch });
  return { client, service, id, artistId, actor, input, decide, other };
}
