import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { deriveUnsubscribeToken, hashUnsubscribeToken } from "./notification-token";
import type { SystemMailCategory } from "./system-mail.types";

export type NotificationPreferenceView = {
  productUpdates: boolean;
  weeklyDigest: boolean;
  unsubscribedAt: string | null;
};

function present(row: { productUpdates: boolean; weeklyDigest: boolean; unsubscribedAt: Date | null }): NotificationPreferenceView {
  return { productUpdates: row.productUpdates, weeklyDigest: row.weeklyDigest, unsubscribedAt: row.unsubscribedAt?.toISOString() ?? null };
}

@Injectable()
export class NotificationPreferenceService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private secret() {
    return this.config.getOrThrow<string>("SESSION_SECRET");
  }

  /** Creates the row on first use. Safe under a concurrent first call. */
  async ensure(operatorId: string) {
    const existing = await this.prisma.client.notificationPreference.findUnique({ where: { operatorId } });
    if (existing) return existing;
    const id = randomUUID();
    try {
      return await this.prisma.client.notificationPreference.create({
        data: { id, operatorId, unsubscribeTokenHash: hashUnsubscribeToken(deriveUnsubscribeToken(this.secret(), id, 1)), tokenVersion: 1 }
      });
    } catch (error) {
      const raced = await this.prisma.client.notificationPreference.findUnique({ where: { operatorId } });
      if (raced) return raced;
      throw error;
    }
  }

  async unsubscribeTokenFor(operatorId: string): Promise<string> {
    const row = await this.ensure(operatorId);
    const token = deriveUnsubscribeToken(this.secret(), row.id, row.tokenVersion);
    const unsubscribeTokenHash = hashUnsubscribeToken(token);
    // Rebind the link on the first send after a session secret rotation.
    if (unsubscribeTokenHash !== row.unsubscribeTokenHash) {
      await this.prisma.client.notificationPreference.update({ where: { id: row.id }, data: { unsubscribeTokenHash } });
    }
    return token;
  }

  async get(operatorId: string) {
    return present(await this.ensure(operatorId));
  }

  async update(operatorId: string, input: { productUpdates?: boolean | undefined; weeklyDigest?: boolean | undefined }) {
    const row = await this.ensure(operatorId);
    const productUpdates = input.productUpdates ?? row.productUpdates;
    const weeklyDigest = input.weeklyDigest ?? row.weeklyDigest;
    const updated = await this.prisma.client.notificationPreference.update({
      where: { id: row.id },
      data: { productUpdates, weeklyDigest, unsubscribedAt: productUpdates || weeklyDigest ? null : row.unsubscribedAt ?? new Date() }
    });
    return present(updated);
  }

  /** Idempotent. Returns false for an unknown token so the caller can answer generically. */
  async unsubscribeByToken(token: string): Promise<boolean> {
    const trimmed = token.trim();
    if (trimmed.length < 20 || trimmed.length > 200) return false;
    const row = await this.prisma.client.notificationPreference.findUnique({ where: { unsubscribeTokenHash: hashUnsubscribeToken(trimmed) } });
    if (!row) return false;
    if (row.productUpdates || row.weeklyDigest) {
      await this.prisma.client.notificationPreference.update({
        where: { id: row.id },
        data: { productUpdates: false, weeklyDigest: false, unsubscribedAt: row.unsubscribedAt ?? new Date() }
      });
    }
    return true;
  }

  async allows(operatorId: string, category: SystemMailCategory): Promise<boolean> {
    if (category === "security" || category === "invite") return true;
    const row = await this.prisma.client.notificationPreference.findUnique({ where: { operatorId } });
    if (!row) return true;
    return category === "product_updates" ? row.productUpdates : row.weeklyDigest;
  }
}
