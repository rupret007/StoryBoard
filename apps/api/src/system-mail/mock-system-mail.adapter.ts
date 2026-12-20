import { randomUUID } from "node:crypto";
import type { SystemMailAdapter, SystemMailEnvelope } from "./system-mail.types";

export type MockOutboxEntry = SystemMailEnvelope & { id: string; sentAt: Date };

/** In-memory outbox for development and tests. Nothing leaves the process. */
export class MockSystemMailAdapter implements SystemMailAdapter {
  readonly kind = "mock" as const;
  private readonly entries: MockOutboxEntry[] = [];

  constructor(private readonly limit = 200) {}

  async send(envelope: SystemMailEnvelope) {
    const id = `mock-${randomUUID()}`;
    this.entries.push({ ...envelope, headers: { ...envelope.headers }, id, sentAt: new Date() });
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    return { providerMessageId: id };
  }

  outbox(): readonly MockOutboxEntry[] {
    return this.entries;
  }

  clear() {
    this.entries.length = 0;
  }
}
