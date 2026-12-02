import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { BAND_ASSET_MAX_BYTES, sniffBandAsset } from "@storyboard/shared";
import assetsMod from "../dist/assets/band-assets.service.js";
import storeMod from "../dist/assets/band-asset.store.js";
import adapterMod from "../dist/social/social-media-upload-adapter.js";
import controllersMod from "../dist/operations/operations.controller.js";
import guardMod from "../dist/auth/session-auth.guard.js";
import membershipMod from "../dist/auth/membership.service.js";
import roleMod from "../dist/auth/role-policy.service.js";

const { BandAssetsService, bandAssetFilename } = assetsMod;
const artistId = "test-band";
const operator = { id: "test-owner" };
const png = Buffer.from("89504e470d0a1a0a", "hex");
const pdf = Buffer.from("%PDF-1.7");
const query = new URLSearchParams({ kind: "stage_plot", title: "Private plot", filename: "../Private π.png" });
const rows = new Map();
const audits = [];
let usage = { _count: 0, _sum: { byteSize: null } };
const db = {
  $transaction: (fn) => fn(db), $queryRaw: async () => [],
  bandAsset: {
    aggregate: async ({ where }) => { assert.deepEqual(where, { artistId }); return usage; },
    create: async ({ data }) => { rows.set(data.id, data); return data; },
    findUnique: async ({ where }) => {
      assert.deepEqual(where.artistId, artistId);
      return rows.get(where.id) ?? null;
    }
  }
};
let root, app;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "band-assets-"));
  const service = new BandAssetsService({ client: db }, new ConfigService({ BAND_ASSETS_DIR: root }), {
    log: async (event, tx) => { assert.equal(tx, db); audits.push(event); }
  });
  const module = await Test.createTestingModule({
    controllers: [controllersMod.BandAssetsController],
    providers: [
      { provide: BandAssetsService, useValue: service },
      { provide: membershipMod.MembershipService, useValue: { resolveArtistId: () => artistId } },
      { provide: roleMod.RolePolicyService, useValue: { assertCanMutateWorkflow: () => {} } }
    ]
  }).overrideGuard(guardMod.SessionAuthGuard).useValue({
    canActivate: (ctx) => { ctx.switchToHttp().getRequest().storyboardOperator = operator; return true; }
  }).compile();
  app = module.createNestApplication(new adapterMod.SocialMediaUploadAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
after(async () => {
  await app?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

function upload(payload, contentType = "application/octet-stream") {
  return app.inject({ method: "POST", url: `/assets?${query}`, headers: { "content-type": contentType }, payload });
}

test("sniffs allowed signatures and rejects SVG, HTML, ZIP, empty and incomplete headers", async () => {
  const jpeg = Buffer.from("ffd8ff", "hex");
  const webp = Buffer.from("RIFF\x00\x00\x00\x00WEBP");
  for (const [bytes, mime] of [[pdf, "application/pdf"], [png, "image/png"], [jpeg, "image/jpeg"], [webp, "image/webp"]]) {
    assert.equal(sniffBandAsset(bytes), mime);
    assert.equal((await upload(bytes, mime)).statusCode, 201);
  }
  for (const bytes of [Buffer.from("<svg>"), Buffer.from("<html>"), Buffer.from("504b0304", "hex"), Buffer.alloc(0), png.subarray(0, 7)]) {
    assert.equal(sniffBandAsset(bytes), undefined);
    assert.equal((await upload(bytes)).statusCode, 415);
  }
  for (const type of ["application/pdf", "image/svg+xml", "text/html", "application/json"]) {
    assert.equal((await upload(png, type)).statusCode, 415);
  }
});

test("checks both quotas and accepts exactly 10 MiB on the upload route", async () => {
  const limit = BAND_ASSET_MAX_BYTES;
  for (const [count, total] of [[200, 0], [199, 500 * 1024 * 1024]]) {
    usage = { _count: count, _sum: { byteSize: total } };
    const response = await upload(png);
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /quota/);
  }
  usage = { _count: 199, _sum: { byteSize: 500 * 1024 * 1024 - limit } };
  const exact = Buffer.alloc(limit);
  png.copy(exact);
  assert.equal((await upload(exact)).statusCode, 201);
  assert.equal((await upload(Buffer.alloc(limit + 1))).statusCode, 413);
  usage = { _count: 0, _sum: { byteSize: null } };
});

test("the neighboring PATCH route keeps the default parser and body limit", async () => {
  const patch = (contentType, payload) => app.inject({
    method: "PATCH", url: "/assets/example", headers: { "content-type": contentType }, payload
  });
  assert.equal((await patch("application/octet-stream", png)).statusCode, 415);
  assert.equal((await patch("application/json", JSON.stringify({ title: "x".repeat(1024 * 1024) }))).statusCode, 413);
});

test("uses private download headers and file permissions, omits storage keys and audits only metadata", async () => {
  const result = await upload(png, "image/png");
  assert.equal(result.statusCode, 201);
  const { id, filename, ...metadata } = result.json();
  assert.equal(filename, "Private π.png");
  assert.equal("storageKey" in metadata, false);
  assert.match(metadata.sha256, /^[a-f0-9]{64}$/);
  assert.equal(audits.at(-1).action, "asset.uploaded");
  assert.deepEqual(audits.at(-1).metadata, { assetId: id, kind: "stage_plot", byteSize: png.length });
  assert.equal((await stat(join(root, artistId))).mode & 0o777, 0o700);
  assert.equal((await stat(join(root, artistId, id))).mode & 0o777, 0o600);

  const download = (assetId, query = "") => app.inject({ method: "GET", url: `/assets/${assetId}/download${query}` });
  const response = await download(id);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.rawPayload, png);
  for (const [name, value] of Object.entries({
    "content-type": "image/png", "content-disposition": "attachment; filename*=UTF-8''Private%20%CF%80.png",
    "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
    "cache-control": "private, no-store"
  })) assert.equal(response.headers[name], value, name);
  assert.match((await download(id, "?inline=1")).headers["content-disposition"], /^inline;/);
  const pdfId = (await upload(pdf)).json().id;
  assert.match((await download(pdfId, "?inline=1")).headers["content-disposition"], /^attachment;/);

  assert.equal(bandAssetFilename("C:\\fakepath\\example\r\n\u202e.png"), "example.png");
  assert.equal(bandAssetFilename("../.."), "file");
  assert.equal(bandAssetFilename("x".repeat(300)).length, 200);
});

test("storage rejects escaped paths and symlinked band directories", async () => {
  for (const key of ["../outside", "test-band/../../outside", "/absolute"]) {
    await assert.rejects(storeMod.writeBandAsset(root, key, png), /storage key/);
  }
  await symlink(tmpdir(), join(root, "linked-band"), "dir");
  await assert.rejects(storeMod.writeBandAsset(root, "linked-band/file", png), /asset directory/);
});
