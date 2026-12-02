import { constants } from "node:fs";
import { mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { socialMediaAbsolutePath, socialMediaRoot } from "../social/social-media.store";

export function bandAssetsRoot(dir?: string) {
  return dir?.trim() ? resolve(dir.trim()) : resolve(dirname(socialMediaRoot()), "band-assets");
}

async function assetPath(root: string, key: string, create = false) {
  if (!/^[\w-]+\/[\w-]+$/.test(key)) throw new Error("Invalid band asset storage key.");
  if (create) await mkdir(root, { recursive: true, mode: 0o700 });
  const path = socialMediaAbsolutePath(await realpath(root), key);
  const folder = dirname(path);
  if (create) await mkdir(folder, { recursive: true, mode: 0o700 });
  if (await realpath(folder) !== folder) throw new Error("Invalid band asset directory.");
  return path;
}

export async function removeBandAsset(root: string, key: string) {
  try {
    await unlink(await assetPath(root, key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function writeBandAsset(root: string, key: string, bytes: Buffer) {
  const path = await assetPath(root, key, true);
  const temp = `${path}.tmp`;
  const file = await open(temp, "wx", 0o600);
  try {
    await file.writeFile(bytes).finally(() => file.close());
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

export async function openBandAsset(root: string, key: string) {
  const file = await open(await assetPath(root, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Invalid band asset file.");
    return file.createReadStream();
  } catch (error) {
    await file.close();
    throw error;
  }
}
