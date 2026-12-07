import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

type R2Config = {
  endpoint: string;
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
  if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
    throw new Error("R2_ENDPOINT must be the account endpoint without a path or query");
  }

  return { endpoint: endpoint.origin, bucket, accessKeyId, secretAccessKey };
}

function client() {
  const cfg = config();
  return new S3Client({
    region: "auto",
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

export async function createProductImageUploadUrl(key: string, contentType: string) {
  const cfg = config();
  return getSignedUrl(
    client(),
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      ContentType: contentType,
    }),
    {
      expiresIn: 300,
      // The browser must send the same Content-Type that was included in the signature.
      signableHeaders: new Set(["content-type"]),
    },
  );
}

export async function createProductImageReadUrl(key: string) {
  const cfg = config();
  return getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    }),
    { expiresIn: 300 },
  );
}

export async function deleteProductImageObject(key: string) {
  const cfg = config();
  await client().send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    }),
  );
}
