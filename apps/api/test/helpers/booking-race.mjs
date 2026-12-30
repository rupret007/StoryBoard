import { randomUUID } from "node:crypto";

/** Give a second bandmate the same snapshot of the booking before either row lock can win. */
export async function bookingRace(client, artistId, created) {
  const member = await client.operator.create({ data: { email: `member-${randomUUID()}@example.test` } });
  created.operators.push(member.id);
  await client.artistMembership.create({ data: { artistId, operatorId: member.id, role: "member" } });

  // Pin both serializable snapshots before SELECT FOR UPDATE. Replays get a fresh snapshot.
  const ready = Promise.withResolvers();
  let snapshots = 0;
  const db = { client: {
    bandEvent: client.bandEvent,
    $transaction: (work, options) => client.$transaction(async tx => {
      if (snapshots < 2) {
        await tx.$queryRaw`SELECT 1`;
        if (++snapshots === 2) ready.resolve();
        await ready.promise;
      }
      return work(tx);
    }, options)
  } };
  return { db, bandmate: { actorLabel: member.email, actorOperatorId: member.id } };
}
