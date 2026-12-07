import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const KEY_PATTERN =
  /^shop360\/users\/([0-9a-f-]{36})\/products\/([A-Za-z0-9_-]{1,64})\/(main|variants\/[A-Za-z0-9_-]{1,80})\/([0-9a-f-]{36})\.webp$/i;

function storageRoot() {
  const configured = process.env.SHOP360_STORAGE_DIR;
  if (process.env.NODE_ENV === "production" && !configured) {
    throw new Error("SHOP360_STORAGE_DIR must point to persistent VPS storage before production uploads are enabled.");
  }
  return path.resolve(configured || path.join(process.cwd(), ".shop360-storage"));
}

function resolveKey(key: string, expectedUserId: string) {
  const match = KEY_PATTERN.exec(key);
  if (!match || match[1] !== expectedUserId) {
    throw new Error("Invalid or unauthorised product image reference");
  }
  const absolute = path.resolve(storageRoot(), ...key.split("/"));
  const root = storageRoot() + path.sep;
  if (!absolute.startsWith(root)) throw new Error("Invalid product image path");
  return absolute;
}

export async function saveProductImage(input: {
  userId: string;
  productId: string;
  variantSku?: string;
  bytes: Buffer;
}) {
  const folder = input.variantSku ? `variants/${input.variantSku}` : "main";
  const key = `shop360/users/${input.userId}/products/${input.productId}/${folder}/${randomUUID()}.webp`;
  const destination = resolveKey(key, input.userId);
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = destination + ".uploading";
  try {
    await writeFile(temporary, input.bytes, { flag: "wx", mode: 0o640 });
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return key;
}

export async function getProductImage(userId: string, key: string) {
  const absolute = resolveKey(key, userId);
  try {
    return { bytes: await readFile(absolute) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function deleteProductImage(userId: string, productId: string, key: string) {
  const absolute = resolveKey(key, userId);
  const match = KEY_PATTERN.exec(key);
  if (!match || match[2] !== productId) {
    throw new Error("Image does not belong to this product");
  }
  await rm(absolute, { force: true });
}
