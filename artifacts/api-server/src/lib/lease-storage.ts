/**
 * Lease document storage — upload/download tenant lease documents to/from GCS Object Storage.
 *
 * Documents are stored as `lease-agreements/<uuid>-<sanitized-filename>` in the
 * DEFAULT_OBJECT_STORAGE_BUCKET_ID bucket.
 */

import { randomUUID } from "crypto";
import { Storage as GCSStorage } from "@google-cloud/storage";

const SIDECAR = "http://127.0.0.1:1106";
const LEASE_PREFIX = "lease-agreements/";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function getStorage() {
  return new GCSStorage({
    credentials: {
      audience: "replit",
      subject_token_type: "access_token",
      token_url: `${SIDECAR}/token`,
      type: "external_account",
      credential_source: {
        url: `${SIDECAR}/credential`,
        format: { type: "json", subject_token_field_name: "access_token" },
      },
      universe_domain: "googleapis.com",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    projectId: "",
  });
}

function getBucket() {
  const id = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!id) throw new Error("DEFAULT_OBJECT_STORAGE_BUCKET_ID not set — provision Object Storage first");
  return getStorage().bucket(id);
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
}

export function isAllowedMimeType(mimeType: string): boolean {
  return ALLOWED_MIME_TYPES.has(mimeType);
}

export async function uploadLeaseDocument(
  buffer: Buffer,
  mimeType: string,
  originalName: string,
): Promise<{ storagePath: string; originalName: string }> {
  const uuid = randomUUID();
  const sanitized = sanitizeFilename(originalName);
  const storagePath = `${LEASE_PREFIX}${uuid}-${sanitized}`;

  const file = getBucket().file(storagePath);
  await file.save(buffer, {
    contentType: mimeType,
    resumable: false,
    metadata: { metadata: { originalName } },
  });

  return { storagePath, originalName };
}

export async function downloadLeaseDocument(
  storagePath: string,
): Promise<{ stream: NodeJS.ReadableStream; contentType: string; originalName: string }> {
  if (!storagePath.startsWith(LEASE_PREFIX)) {
    throw new Error("Invalid lease document path");
  }
  const file = getBucket().file(storagePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Lease document not found");

  const [meta] = await file.getMetadata();
  const contentType = String(meta.contentType ?? "application/octet-stream");
  const originalName = String(meta.metadata?.["originalName"] ?? storagePath.split("/").pop() ?? "document");

  return { stream: file.createReadStream(), contentType, originalName };
}
