// Converting résumé files to and from the stored base64 form. Bytes are kept exactly; nothing is logged.
import type { StoredResumeFile } from "./types";

export const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function mimeFor(fileName: string, declared?: string): string {
  if (declared) return declared;
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** Stores any blob (an export, for example) under the given file name. */
export async function encodeBlob(blob: Blob, fileName: string, mimeType?: string): Promise<StoredResumeFile> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { fileName, mimeType: mimeFor(fileName, mimeType || blob.type), size: bytes.byteLength, dataBase64: bytesToBase64(bytes) };
}

export function encodeFile(file: File): Promise<StoredResumeFile> {
  return encodeBlob(file, file.name, file.type);
}

export function decodeFile(f: StoredResumeFile): File {
  return new File([base64ToBytes(f.dataBase64)], f.fileName, { type: f.mimeType });
}

/** A file name that is safe on every OS and in upload fields: letters, digits, `_`, `-`, `.`. */
export function safeFileName(name: string, ext: string): string {
  const extension = ext.replace(/^\.+/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  if (extension && base.toLowerCase().endsWith(`.${extension}`)) base = base.slice(0, -(extension.length + 1));
  base = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 80).replace(/[._-]+$/g, "");
  return `${base || "resume"}${extension ? `.${extension}` : ""}`;
}

/** Triggers a browser download of a stored file (the bytes are not changed). */
export function downloadStoredFile(f: StoredResumeFile): void {
  const url = URL.createObjectURL(decodeFile(f));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = f.fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
