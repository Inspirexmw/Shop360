import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { getRoleDefinitions } from "@/lib/role-store";
import { canRunIntent, normalizeRole } from "@/lib/roles";
import {
  createProductImageReadUrl,
  createProductImageUploadUrl,
  deleteProductImageObject,
} from "@/lib/r2";

export const runtime = "nodejs";

const IMAGE_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);
const PRODUCT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VARIANT_SKU = /^[A-Za-z0-9_-]{1,80}$/;
const IMAGE_PREFIX = "shop360/products/";

function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(req.url).origin;
  } catch {
    return false;
  }
}

function safeImageKey(value: string | null) {
  if (!value || value.length > 500 || !value.startsWith(IMAGE_PREFIX)) return false;
  if (value.includes("..") || value.includes("\\") || value.includes("?") || value.includes("#")) return false;
  return /^shop360\/products\/[A-Za-z0-9_-]{1,64}\/(?:main|variants\/[A-Za-z0-9_-]{1,80})\/[0-9a-f-]{36}\.(?:webp|jpg|png)$/.test(value);
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  const roleDefinitions = await getRoleDefinitions();
  const role = normalizeRole(user.role, roleDefinitions.map((definition) => definition.key));
  if (!canRunIntent(role, "inventory", roleDefinitions)) {
    return NextResponse.json({ error: "Your role cannot upload product images" }, { status: 403 });
  }

  try {
    const body = (await req.json()) as {
      productId?: string | number;
      variantSku?: string;
      contentType?: string;
    };
    const productId = String(body.productId ?? "");
    const contentType = String(body.contentType ?? "").toLowerCase();

    if (!PRODUCT_ID.test(productId)) {
      return NextResponse.json({ error: "A valid product ID is required" }, { status: 400 });
    }
    if (!IMAGE_TYPES.has(contentType)) {
      return NextResponse.json({ error: "Use a WebP, JPEG or PNG image" }, { status: 400 });
    }

    let folder = "main";
    if (body.variantSku !== undefined && body.variantSku !== "") {
      if (!VARIANT_SKU.test(body.variantSku)) {
        return NextResponse.json({ error: "Invalid product variant" }, { status: 400 });
      }
      folder = `variants/${body.variantSku}`;
    }

    const extension =
      contentType === "image/webp" ? "webp" : contentType === "image/png" ? "png" : "jpg";
    const key = `${IMAGE_PREFIX}${productId}/${folder}/${randomUUID()}.${extension}`;
    const uploadUrl = await createProductImageUploadUrl(key, contentType);

    return NextResponse.json({
      ok: true,
      key,
      uploadUrl,
      method: "PUT",
      headers: { "Content-Type": contentType },
      expiresIn: 300,
    });
  } catch (error) {
    console.error("POST /api/product-images error:", error);
    return NextResponse.json({ error: "Could not prepare product image upload" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const key = new URL(req.url).searchParams.get("key");
  if (typeof key !== "string" || !safeImageKey(key)) {
    return NextResponse.json({ error: "Invalid product image reference" }, { status: 400 });
  }

  try {
    const url = await createProductImageReadUrl(key);
    return NextResponse.json({ ok: true, url, expiresIn: 300 });
  } catch (error) {
    console.error("GET /api/product-images error:", error);
    return NextResponse.json({ error: "Could not prepare product image" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  const roleDefinitions = await getRoleDefinitions();
  const role = normalizeRole(user.role, roleDefinitions.map((definition) => definition.key));
  if (!canRunIntent(role, "inventory", roleDefinitions)) {
    return NextResponse.json({ error: "Your role cannot remove product images" }, { status: 403 });
  }
  try {
    const body = (await req.json()) as { productId?: string | number; key?: string };
    const productId = String(body.productId ?? "");
    const key = typeof body.key === "string" ? body.key : "";
    if (!PRODUCT_ID.test(productId) || !safeImageKey(key) || !key.startsWith(IMAGE_PREFIX + productId + "/")) {
      return NextResponse.json({ error: "Invalid product image reference" }, { status: 400 });
    }
    await deleteProductImageObject(key);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/product-images error:", error);
    return NextResponse.json({ error: "Could not remove product image from storage" }, { status: 500 });
  }
}
