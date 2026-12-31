import { randomUUID } from "node:crypto";

/** Give a second bandmate the same snapshot of the booking before either row lock can win. */
export async function bookingRace(client, artistId, created, lockFirst) {
  const member = await client.operator.create({ data: { email: `member-${randomUUID()}@example.test` } });
  created.operators.push(member.id);
  await client.artistMembership.create({ data: { artistId, operatorId: member.id, role: "member" } });

  // Pin both snapshots before either save runs. For different actions, let the
  // first caller take the row lock so the losing path is deterministic.
  const ready = Promise.withResolvers();
  let started = 0;
  let snapshots = 0;
  const db = { client: {
    bandEvent: client.bandEvent,
    $transaction(work, options) {
      const position = ++started;
      if (position > 2) return client.$transaction(work, options);
      return client.$transaction(async tx => {
        if (position === 1 && lockFirst) await lockFirst(tx);
        else await tx.$queryRaw`SELECT 1`;
        if (++snapshots === 2) ready.resolve();
        await ready.promise;
        return work(tx);
      }, options);
    }
  } };
  return { db, bandmate: { actorLabel: member.email, actorOperatorId: member.id } };
}
