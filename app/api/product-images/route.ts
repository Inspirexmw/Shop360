import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { getRoleDefinitions } from "@/lib/role-store";
import { canRunIntent, normalizeRole } from "@/lib/roles";
import {
  deleteProductImage,
  getProductImage,
  saveProductImage,
} from "@/lib/product-image-storage";

export const runtime = "nodejs";

const PRODUCT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VARIANT_SKU = /^[A-Za-z0-9_-]{1,80}$/;

function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(req.url).origin;
  } catch {
    return false;
  }
}

async function canManageImages(user: NonNullable<Awaited<ReturnType<typeof currentUser>>>) {
  const definitions = await getRoleDefinitions();
  const role = normalizeRole(user.role, definitions.map((definition) => definition.key));
  return canRunIntent(role, "inventory", definitions);
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  if (!(await canManageImages(user))) {
    return NextResponse.json({ error: "Your role cannot upload product images" }, { status: 403 });
  }

  try {
    const form = await req.formData();
    const productId = String(form.get("productId") ?? "");
    const variantSku = String(form.get("variantSku") ?? "");
    const file = form.get("file");

    if (!PRODUCT_ID.test(productId)) {
      return NextResponse.json({ error: "A valid product ID is required" }, { status: 400 });
    }
    if (variantSku && !VARIANT_SKU.test(variantSku)) {
      return NextResponse.json({ error: "Invalid product variant" }, { status: 400 });
    }
    if (!(file instanceof File) || file.type !== "image/webp") {
      return NextResponse.json({ error: "Upload an optimised WebP image" }, { status: 400 });
    }
    if (file.size < 1 || file.size > 350 * 1024) {
      return NextResponse.json({ error: "Image must be smaller than 350 KB" }, { status: 413 });
    }

    const key = await saveProductImage({
      userId: user.id,
      productId,
      variantSku: variantSku || undefined,
      bytes: Buffer.from(await file.arrayBuffer()),
    });
    return NextResponse.json({ ok: true, key });
  } catch (error) {
    console.error("POST /api/product-images error:", error);
    const message = error instanceof Error ? error.message : "Could not save product image";
    const status = message.includes("SHOP360_STORAGE_DIR") ? 503 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const key = new URL(req.url).searchParams.get("key");
  if (!key) return NextResponse.json({ error: "Image reference is required" }, { status: 400 });

  try {
    const image = await getProductImage(user.id, key);
    if (!image) return NextResponse.json({ error: "Product image not found" }, { status: 404 });
    return new NextResponse(new Uint8Array(image.bytes), {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(image.bytes.byteLength),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("GET /api/product-images error:", error);
    const message = error instanceof Error ? error.message : "Could not read product image";
    const status = message.includes("SHOP360_STORAGE_DIR") ? 503 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  if (!(await canManageImages(user))) {
    return NextResponse.json({ error: "Your role cannot remove product images" }, { status: 403 });
  }

  try {
    const body = (await req.json()) as { productId?: string | number; key?: string };
    const productId = String(body.productId ?? "");
    const key = typeof body.key === "string" ? body.key : "";
    if (!PRODUCT_ID.test(productId)) {
      return NextResponse.json({ error: "A valid product ID is required" }, { status: 400 });
    }
    await deleteProductImage(user.id, productId, key);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/product-images error:", error);
    const message = error instanceof Error ? error.message : "Could not remove product image";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
