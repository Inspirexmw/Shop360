import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const KEY_PATTERN =
  /^shop360\/shops\/([A-Za-z0-9_-]{1,64})\/products\/([A-Za-z0-9_-]{1,64})\/(main|variants\/[A-Za-z0-9_-]{1,80})\/([0-9a-f-]{36})\.webp$/i;

function storageRoot() {
  const configured = process.env.SHOP360_STORAGE_DIR;
  if (process.env.NODE_ENV === "production" && !configured) {
    throw new Error("SHOP360_STORAGE_DIR must point to persistent VPS storage before production uploads are enabled.");
  }
  return path.resolve(configured || path.join(process.cwd(), ".shop360-storage"));
}

// The current Shop360 deployment represents one shop shared by its owner and staff.
// Use one server-controlled namespace so staff accounts see the same product images.
// Replace "default" with the authenticated business ID when multi-business tenancy is introduced.
function shopNamespace() {
  const value = process.env.SHOP360_STORAGE_NAMESPACE || "default";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error("SHOP360_STORAGE_NAMESPACE contains invalid characters.");
  }
  return value;
}

function resolveKey(key: string) {
  const match = KEY_PATTERN.exec(key);
  if (!match || match[1] !== shopNamespace()) {
    throw new Error("Invalid product image reference");
  }
  const root = storageRoot();
  const absolute = path.resolve(root, ...key.split("/"));
  if (!absolute.startsWith(root + path.sep)) throw new Error("Invalid product image path");
  return absolute;
}

export async function saveProductImage(input: {
  productId: string;
  variantSku?: string;
  bytes: Buffer;
}) {
  const folder = input.variantSku ? `variants/${input.variantSku}` : "main";
  const key = `shop360/shops/${shopNamespace()}/products/${input.productId}/${folder}/${randomUUID()}.webp`;
  const destination = resolveKey(key);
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

export async function getProductImage(key: string) {
  const absolute = resolveKey(key);
  try {
    return { bytes: await readFile(absolute) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function deleteProductImage(productId: string, key: string) {
  const absolute = resolveKey(key);
  const match = KEY_PATTERN.exec(key);
  if (!match || match[2] !== productId) {
    throw new Error("Image does not belong to this product");
  }
  await rm(absolute, { force: true });
}
