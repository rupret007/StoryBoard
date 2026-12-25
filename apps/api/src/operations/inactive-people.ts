import type { Prisma } from "../generated/prisma/client";

/** Only needed when nobody is active: it tells "nobody recorded" apart from "everyone deactivated". */
export async function inactivePeopleWhenNoneActive(db: Pick<Prisma.TransactionClient, "bandMember">, artistId: string, activeCount: number) {
  if (activeCount) return 0;
  return (await db.bandMember.findMany({ where: { artistId, active: false }, select: { id: true }, take: 1 })).length;
}
