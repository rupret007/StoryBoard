// Prisma 7's generated TypeScript client omits relationFromFields. Use the
// generator protocol to capture the complete DMMF before runtime pruning.
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { dmmfToRuntimeDataModel } = require("@prisma/client/runtime/client");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "generate") {
    const { models } = dmmfToRuntimeDataModel(params.dmmf.datamodel);
    writeFileSync(params.generator.output.value, JSON.stringify(models));
  }
  const result = method === "getManifest" ? { manifest: { prettyName: "Artist relations" } } : {};
  process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
