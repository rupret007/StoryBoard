import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { MONEY_MINOR_MAX } from "@storyboard/shared";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { MerchItem, Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const whole = z.number().int().min(0).max(MONEY_MINOR_MAX);
const lowStockAt = z.number().int().min(0).max(100000);
export const merchItemCreate = z.object({
  name: z.string().trim().min(1).max(120),
  variant: z.string().trim().max(80).nullable().optional(),
  priceMinor: whole,
  onHand: whole.optional(),
  lowStockAt: lowStockAt.optional(),
  active: z.boolean().optional()
});
export const merchItemPatch = merchItemCreate.partial().extend({ lowStockAt: lowStockAt.nullable().optional() });
export const merchSaleCreate = z.object({
  itemId: z.string().min(1), eventId: z.string().min(1).optional(), quantity: whole.min(1)
});

export function isLowStock(item: Pick<MerchItem, "active" | "lowStockAt" | "onHand">) {
  return item.active && item.lowStockAt !== null && item.onHand <= item.lowStockAt;
}

type SummarySale = { itemId: string; item: Pick<MerchItem, "name" | "variant">; quantity: number; unitPriceMinor: number };

export function summarizeMerchSales(sales: SummarySale[]) {
  const byItem = new Map<string, SummarySale["item"] & { itemId: string; units: number; grossMinor: number }>();
  let units = 0;
  let grossMinor = 0;
  for (const { itemId, item: { name, variant }, quantity, unitPriceMinor } of sales) {
    const total = byItem.get(itemId) ?? { itemId, name, variant, units: 0, grossMinor: 0 };
    const saleGross = quantity * unitPriceMinor;
    total.units += quantity;
    total.grossMinor += saleGross;
    byItem.set(itemId, total);
    units += quantity;
    grossMinor += saleGross;
  }
  if (!Number.isSafeInteger(grossMinor)) throw new ConflictException("Merch gross exceeds the supported total");
  return { units, grossMinor, byItem: [...byItem.values()] };
}

@Injectable()
export class MerchService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async items(artistId: string) {
    const items = await this.prisma.client.merchItem.findMany({ where: { artistId }, orderBy: [{ name: "asc" }, { variant: "asc" }] });
    return items.map((item) => ({ ...item, lowStock: isLowStock(item) }));
  }

  async lowStockItems(artistId: string) {
    const items = await this.prisma.client.merchItem.findMany({
      where: { artistId, active: true, lowStockAt: { not: null } },
      select: { id: true, name: true, variant: true, onHand: true, lowStockAt: true, active: true },
      orderBy: [{ onHand: "asc" }, { name: "asc" }]
    });
    return items.filter(isLowStock).map(({ id, name, variant, onHand, lowStockAt }) => ({ id, name, variant, onHand, lowStockAt }));
  }

  createItem(artistId: string, input: z.infer<typeof merchItemCreate>, actor: RequestOperator) {
    return this.inventoryTransaction(async (tx) => {
      const variant = input.variant || null;
      await this.assertItemAvailable(tx, artistId, input.name, variant);
      const item = await tx.merchItem.create({ data: {
        artistId, name: input.name, variant, priceMinor: input.priceMinor, onHand: input.onHand ?? 0,
        lowStockAt: input.lowStockAt ?? null, active: input.active ?? true
      } });
      await this.logItem(tx, item, actor, "merch.item_created");
      return { ...item, lowStock: isLowStock(item) };
    });
  }

  patchItem(artistId: string, id: string, input: z.infer<typeof merchItemPatch>, actor: RequestOperator) {
    return this.inventoryTransaction(async (tx) => {
      const where = { id, artistId };
      const existing = await tx.merchItem.findFirst({ where });
      if (!existing) throw new NotFoundException("Merch item not found");
      const name = input.name ?? existing.name;
      const variant = input.variant === undefined ? existing.variant : input.variant || null;
      await this.assertItemAvailable(tx, artistId, name, variant, id);
      const item = await tx.merchItem.update({ where, data: {
        name, variant, priceMinor: input.priceMinor ?? existing.priceMinor,
        onHand: input.onHand ?? existing.onHand, active: input.active ?? existing.active,
        lowStockAt: input.lowStockAt === undefined ? existing.lowStockAt : input.lowStockAt
      } });
      await this.logItem(tx, item, actor, input.onHand === undefined ? "merch.item_updated" : "merch.restocked");
      return { ...item, lowStock: isLowStock(item) };
    });
  }

  private async assertItemAvailable(tx: Prisma.TransactionClient, artistId: string, name: string, variant: string | null, id?: string) {
    const duplicate = await tx.merchItem.findFirst({ where: {
      artistId, name, ...(id === undefined ? {} : { id: { not: id } }), OR: variant ? [{ variant }] : [{ variant: null }, { variant: "" }]
    } });
    if (duplicate) throw new ConflictException("A merch item with that name and variant already exists");
  }

  private async inventoryTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      // Serializable keeps the service-level name/variant check valid across concurrent edits.
      return await this.prisma.client.$transaction(work, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
        throw new ConflictException("Merch inventory changed. Refresh and try again.");
      }
      throw error;
    }
  }

  private async requireEvent(db: Pick<Prisma.TransactionClient, "bandEvent">, artistId: string, eventId?: string) {
    if (eventId !== undefined && !await db.bandEvent.findFirst({ where: { artistId, id: eventId }, select: { id: true } })) {
      throw new NotFoundException("Event not found");
    }
  }

  async sales(artistId: string, eventId?: string) {
    const db = this.prisma.client;
    await this.requireEvent(db, artistId, eventId);
    return db.merchSale.findMany({
      where: { artistId, ...(eventId === undefined ? {} : { eventId }) },
      include: { item: { select: { name: true, variant: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
  }

  async summary(artistId: string, eventId?: string) {
    return { ...summarizeMerchSales(await this.sales(artistId, eventId)), currency: "USD" };
  }

  recordSale(artistId: string, input: z.infer<typeof merchSaleCreate>, actor: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      const { itemId, eventId, quantity } = input;
      await this.requireEvent(tx, artistId, eventId);
      const where = { id: itemId, artistId };
      // The guarded update locks the item and returns the price used by this sale.
      const [item] = await tx.merchItem.updateManyAndReturn({
        where: { ...where, active: true, onHand: { gte: quantity } }, data: { onHand: { decrement: quantity } }
      });
      if (!item) {
        if (!await tx.merchItem.findFirst({ where })) throw new NotFoundException("Merch item not found");
        throw new ConflictException("Merch item is inactive or has insufficient stock");
      }
      if (!Number.isSafeInteger(quantity * item.priceMinor)) throw new ConflictException("Merch sale exceeds the supported total");
      const sale = await tx.merchSale.create({ data: { artistId, itemId, eventId: eventId ?? null, quantity, unitPriceMinor: item.priceMinor } });
      await this.log(tx, artistId, actor, "MerchSale", sale.id, "merch.sale_recorded", { itemId, eventId: sale.eventId, quantity, unitPriceMinor: sale.unitPriceMinor });
      return sale;
    });
  }

  private logItem(tx: Prisma.TransactionClient, item: MerchItem, actor: RequestOperator, action: string) {
    const { artistId, id, onHand, priceMinor, active, lowStockAt } = item;
    return this.log(tx, artistId, actor, "MerchItem", id, action, { onHand, priceMinor, active, lowStockAt });
  }

  undoSale(artistId: string, id: string, actor: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      const where = { artistId, id };
      const sale = await tx.merchSale.findFirst({ where });
      if (!sale || !(await tx.merchSale.deleteMany({ where })).count) throw new NotFoundException("Merch sale not found");
      const restored = await tx.merchItem.updateMany({
        where: { artistId, id: sale.itemId, onHand: { lte: MONEY_MINOR_MAX - sale.quantity } },
        data: { onHand: { increment: sale.quantity } }
      });
      if (!restored.count) throw new ConflictException("Merch inventory could not be restored");
      await this.log(tx, artistId, actor, "MerchSale", id, "merch.sale_undone", { itemId: sale.itemId, eventId: sale.eventId, quantity: sale.quantity });
      return { ok: true };
    });
  }

  private log(tx: Prisma.TransactionClient, artistId: string, actor: RequestOperator, aggregateType: string, aggregateId: string, action: string, metadata: Record<string, unknown>) {
    return this.audit.log({ artistId, aggregateType, aggregateId, action, actorLabel: actor.email, actorOperatorId: actor.id, metadata }, tx);
  }
}
