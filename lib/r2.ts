import { createHash, createHmac } from "node:crypto";

type R2Config = {
  endpoint: URL;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

function config(): R2Config {
  const accountId = process.env.R2_ACCOUNT_ID;
  const endpointValue = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET_NAME;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

  if (!accountId || !endpointValue || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Cloudflare R2 is not fully configured");
  }

  const endpoint = new URL(endpointValue);
  if (endpoint.protocol !== "https:") {
    throw new Error("R2_ENDPOINT must use HTTPS");
  }
  if (endpoint.hostname !== `${accountId}.r2.cloudflarestorage.com`) {
    throw new Error("R2_ENDPOINT does not match R2_ACCOUNT_ID");
  }

  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

const hash = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

const hmac = (key: Buffer | string, value: string) =>
  createHmac("sha256", key).update(value, "utf8").digest();

function awsEncode(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function signingKey(secret: string, date: string) {
  const dateKey = hmac("AWS4" + secret, date);
  const regionKey = hmac(dateKey, "auto");
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

function signedUrl(method: "GET" | "PUT" | "DELETE", key: string, contentType?: string) {
  const cfg = config();
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/auto/s3/aws4_request`;
  const canonicalUri =
    `/${awsEncode(cfg.bucket)}/` + key.split("/").map(awsEncode).join("/");

  const signedHeaders = contentType ? "content-type;host" : "host";
  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": "300",
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.entries(query)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${awsEncode(name)}=${awsEncode(value)}`)
    .join("&");
  const canonicalHeaders = contentType
    ? `content-type:${contentType.trim()}\nhost:${cfg.endpoint.host}\n`
    : `host:${cfg.endpoint.host}\n`;
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    hash(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(cfg.secretAccessKey, date))
    .update(stringToSign, "utf8")
    .digest("hex");

  const url = new URL(cfg.endpoint);
  url.pathname = canonicalUri;
  url.search = canonicalQuery + "&X-Amz-Signature=" + signature;
  return url.toString();
}

export function createProductImageUploadUrl(key: string, contentType: string) {
  return signedUrl("PUT", key, contentType);
}

export function createProductImageReadUrl(key: string) {
  return signedUrl("GET", key);
}


export async function deleteProductImageObject(key: string) {
  const response = await fetch(signedUrl("DELETE", key), { method: "DELETE", cache: "no-store" });
  if (!response.ok && response.status !== 404) {
    throw new Error("R2 image deletion failed with status " + response.status);
  }
}
