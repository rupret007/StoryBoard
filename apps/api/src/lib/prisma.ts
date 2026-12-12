import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

type PgAdapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type PgTransaction = Awaited<ReturnType<PgAdapter["startTransaction"]>>;

function serializeTransaction(transaction: PgTransaction): PgTransaction {
  let pending = Promise.resolve();
  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = pending.then(run);
    // A query error still needs to reach its caller and let rollback run.
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  const queryRaw = transaction.queryRaw.bind(transaction);
  const executeRaw = transaction.executeRaw.bind(transaction);
  const commit = transaction.commit.bind(transaction);
  const rollback = transaction.rollback.bind(transaction);

  transaction.queryRaw = (query) => enqueue(() => queryRaw(query));
  // PrismaPg also sends savepoint commands through executeRaw.
  transaction.executeRaw = (query) => enqueue(() => executeRaw(query));
  transaction.commit = () => enqueue(commit);
  transaction.rollback = () => enqueue(rollback);
  return transaction;
}

class PrismaPgWithSerialTransactions extends PrismaPg {
  override async connect(): Promise<PgAdapter> {
    const adapter = await super.connect();
    const startTransaction = adapter.startTransaction.bind(adapter);
    // Prisma can load sibling relations concurrently on one pinned pg client.
    adapter.startTransaction = async (isolationLevel) =>
      serializeTransaction(await startTransaction(isolationLevel));
    return adapter;
  }
}

export function createPrismaClient(): PrismaClient {
  // Pooled DATABASE_URL serves the app. DIRECT_DATABASE_URL is for Prisma CLI only.
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }

  const adapter = new PrismaPgWithSerialTransactions({ connectionString });
  return new PrismaClient({ adapter });
}
