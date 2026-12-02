import assert from "node:assert/strict";
import test from "node:test";
import { BAND_ASSET_MAX_BYTES } from "@storyboard/shared";
import { validateAssetFile, assetFileError } from "../src/app/(app)/assets/asset-file.ts";

test("client validates extension, signature, MIME and inclusive upload size", async () => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const max = new Uint8Array(BAND_ASSET_MAX_BYTES);
  max.set(png);
  assert.equal(await validateAssetFile(new File([max], "Example.PNG")), null);
  assert.equal(await validateAssetFile(new File(["%PDF-1.7"], "Example.pdf", { type: "application/pdf" })), null);
  for (const file of [
    new File([max, "x"], "Example.png"), new File([], "Example.png"),
    new File(["<svg>"], "Example.svg"), new File(["<svg>"], "Example.png"),
    new File([png], "Example.pdf"), new File([png], "Example.png", { type: "text/html" })
  ]) assert.equal(await validateAssetFile(file), assetFileError);
});
