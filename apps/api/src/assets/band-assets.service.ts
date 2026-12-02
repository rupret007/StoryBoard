import { createHash, randomUUID } from "node:crypto";
import { ConflictException, Injectable, NotFoundException, PayloadTooLargeException, UnsupportedMediaTypeException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { BAND_ASSET_MAX_BYTES, sniffBandAsset, type BAND_ASSET_KINDS } from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { BandAsset } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { socialMediaStorageKey } from "../social/social-media.store";
import { bandAssetsRoot, openBandAsset, removeBandAsset, writeBandAsset } from "./band-asset.store";

type Kind = (typeof BAND_ASSET_KINDS)[number];
const MAX_ASSETS = 200;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

export function bandAssetFilename(name: string) {
  const basename = name.split(/[\\/]/).pop() ?? "";
  const clean = basename.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "").trim();
  return Array.from(clean).slice(0, 200).join("").replace(/^\.+$/, "") || "file";
}

export function bandAssetHeaders(asset: Pick<BandAsset, "filename" | "mimeType">, inline: boolean) {
  const disposition = inline && ["image/png", "image/jpeg", "image/webp"].includes(asset.mimeType) ? "inline" : "attachment";
  const name = encodeURIComponent(bandAssetFilename(asset.filename))
    .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return {
    "content-type": asset.mimeType,
    "content-disposition": `${disposition}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
    "cache-control": "private, no-store"
  };
}

function present({ id, kind, title, filename, mimeType, byteSize, sha256, createdAt, updatedAt }: BandAsset) {
  return { id, kind, title, filename, mimeType, byteSize, sha256, createdAt, updatedAt };
}

@Injectable()
export class BandAssetsService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly audit: AuditService) {}

  async list(artistId: string, kind?: Kind) {
    const rows = await this.prisma.client.bandAsset.findMany({
      where: { artistId, ...(kind ? { kind } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    return rows.map(present);
  }

  async upload(artistId: string, input: { kind: Kind; title: string; filename: string }, body: unknown, contentType: string | undefined, op: RequestOperator) {
    if (Buffer.isBuffer(body) && body.length > BAND_ASSET_MAX_BYTES) throw new PayloadTooLargeException("Files must be at most 10 MB.");
    const mimeType = Buffer.isBuffer(body) ? sniffBandAsset(body) : undefined;
    const declared = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (!Buffer.isBuffer(body) || !mimeType || (declared !== "application/octet-stream" && declared !== mimeType)) {
      throw new UnsupportedMediaTypeException("Files must be PDF, PNG, JPEG, or WebP and match their declared type.");
    }

    const id = randomUUID();
    const storageKey = socialMediaStorageKey(artistId, id);
    const root = bandAssetsRoot(this.config.get<string>("BAND_ASSETS_DIR"));
    const byteSize = body.length;
    const sha256 = createHash("sha256").update(body).digest("hex");
    let written = false;
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        // Serialize quota checks for uploads to the same band.
        await tx.$queryRaw`SELECT id FROM "Artist" WHERE id = ${artistId} FOR NO KEY UPDATE`;
        const usage = await tx.bandAsset.aggregate({ where: { artistId }, _count: true, _sum: { byteSize: true } });
        if (usage._count >= MAX_ASSETS || (usage._sum.byteSize ?? 0) + byteSize > MAX_TOTAL_BYTES) {
          throw new ConflictException("This band has reached its file quota (200 files or 500 MB). Delete a file and try again.");
        }
        const row = await tx.bandAsset.create({ data: {
          ...input, id, artistId, filename: bandAssetFilename(input.filename), mimeType, byteSize, sha256, storageKey,
          uploadedByOperatorId: op.id
        } });
        await this.audit.log({
          artistId, aggregateType: "band_asset", aggregateId: id, action: "asset.uploaded",
          actorOperatorId: op.id, metadata: { assetId: id, kind: input.kind, byteSize }
        }, tx);
        await writeBandAsset(root, storageKey, body);
        written = true;
        return present(row);
      }, { isolationLevel: "ReadCommitted" });
    } catch (error) {
      // A lost commit response is ambiguous. Keep the file unless rollback is confirmed.
      if (written) {
        const row = await this.prisma.client.bandAsset.findUnique({ where: { id, artistId } }).catch(() => undefined);
        if (row === null) await removeBandAsset(root, storageKey);
      }
      throw error;
    }
  }

  async download(artistId: string, id: string, inline: boolean) {
    const asset = await this.prisma.client.bandAsset.findUnique({ where: { id, artistId } });
    if (!asset || asset.storageKey !== socialMediaStorageKey(artistId, id)) throw new NotFoundException("File not found.");
    const root = bandAssetsRoot(this.config.get<string>("BAND_ASSETS_DIR"));
    try {
      return { stream: await openBandAsset(root, asset.storageKey), headers: bandAssetHeaders(asset, inline) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new NotFoundException("File not found.");
      throw error;
    }
  }

  async patch(artistId: string, id: string, { title, kind }: { title?: string | undefined; kind?: Kind | undefined }, op: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      const [row] = await tx.bandAsset.updateManyAndReturn({ where: { id, artistId },
        data: { ...(title !== undefined ? { title } : {}), ...(kind !== undefined ? { kind } : {}) }
      });
      if (!row) throw new NotFoundException("File not found.");
      await this.audit.log({
        artistId, aggregateType: "band_asset", aggregateId: id, action: "asset.updated",
        actorOperatorId: op.id, metadata: { assetId: id, kind: row.kind }
      }, tx);
      return present(row);
    });
  }

  async remove(artistId: string, id: string, op: RequestOperator) {
    await this.prisma.client.$transaction(async (tx) => {
      if (!(await tx.bandAsset.deleteMany({ where: { id, artistId } })).count) throw new NotFoundException("File not found.");
      await this.audit.log({
        artistId, aggregateType: "band_asset", aggregateId: id, action: "asset.deleted",
        actorOperatorId: op.id, metadata: { assetId: id }
      }, tx);
    });
    await removeBandAsset(bandAssetsRoot(this.config.get<string>("BAND_ASSETS_DIR")), socialMediaStorageKey(artistId, id));
    return { deleted: true };
  }
}
