/**
 * Homework file upload/view helpers (GP-A, D-#70).
 *
 * Upload: pick ONE jpeg/png/pdf ≤ 5 MB → POST /files/hw (multipart, bearer
 * auth) → { fileId }. The caller then binds it with an attach mutation.
 * Upload failure NEVER blocks declare/check — callers show the Bangla notice
 * and move on (GP-J8).
 *
 * View: fetch the bytes (with auth) from GET /files/:id and open them. WEB opens a
 * blob URL; ANDROID downloads to the cache and hands a content:// URI to the OS viewer
 * (D-#474). iOS remains unsupported — it needs expo-sharing, which is not in the
 * shipped binary. The server streams the bytes — no Drive URL ever appears here.
 */
import { Platform } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { REST_BASE } from "../graphql/client";
import { getToken } from "./tokenStore";
import { STR } from "./labels";
import { openPdf } from "./pdf";
import * as FileSystem from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";

export const FILE_MIMES = ["image/jpeg", "image/png", "application/pdf"];
export const FILE_MAX_BYTES = 5 * 1024 * 1024;
/** D-#474: Android joins web. Attachments were web-only because openStoredFile was
 *  built on blob + URL.createObjectURL + window.open, none of which exist in RN — so
 *  every screen that guards on this constant (guardian homework, chat, archive,
 *  class-test queue) simply hid its button on a phone. Android now downloads through
 *  the SAME authenticated /files/:id route and hands the file to the OS viewer.
 *  iOS stays off: it needs expo-sharing, which is NOT in the shipped binary, and
 *  adding it would force an APK + runtimeVersion bump rather than an OTA. */
export const FILE_VIEW_SUPPORTED = Platform.OS === "web" || Platform.OS === "android";

export class FileUploadError extends Error {}

/** The words to show when opening a stored file fails: our own Bangla message, else a generic one (GlitchTip #62). */
export function fileOpenErrorText(e: unknown): string {
  return e instanceof FileUploadError && e.message ? e.message : STR.errGeneric;
}

/**
 * The filename for a React Native FormData file part. RN 0.74 sends it twice —
 * `filename="<name>"; filename*=utf-8''<encodeURI(name)>` — and encodeURI leaves
 * `( ) ' , ; @ = * : ? /` raw, which are illegal in an RFC 5987 ext-value. busboy
 * (multer) then rejects the whole Content-Disposition and SKIPS the part, so a phone
 * upload of "paper (1).pdf" reached the server as "file field missing". Swap those
 * characters (and the `"` / `\` that would break the quoted form) for safe ones;
 * Bangla and spaces are percent-encoded fine and stay as they are.
 */
export function rnUploadName(name: string): string {
  return name
    .replace(/\(/g, "[")
    .replace(/\)/g, "]")
    .replace(/[',;@=*:?/"\\]/g, "_");
}

export interface UploadedFile {
  fileId: string;
  originalName: string;
  mime: string;
}

/** Maximum declare-form attachments per homework item (mirrors the server cap). */
export const HW_MAX_ATTACHMENTS = 5;

/** Pick one allowed file and upload it; null when the picker is cancelled.
 *  Throws FileUploadError with a server Bangla message on rejection/failure. */
export async function pickAndUploadHomeworkFile(
  kind: "question" | "answer",
): Promise<UploadedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  return uploadHomeworkAsset(picked.assets[0], kind);
}

/**
 * Pick SEVERAL jpeg/png/pdf files at once and upload each as a homework QUESTION
 * file (the print multi-pick pattern). At most `maxFiles` are taken — extras are
 * reported as skipped, never silently dropped. Empty result when cancelled.
 */
export async function pickAndUploadHomeworkFiles(maxFiles: number): Promise<MultiUploadResult> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return { uploaded: [], failures: [] };

  const take = picked.assets.slice(0, Math.max(0, maxFiles));
  const skipped = picked.assets.slice(Math.max(0, maxFiles));
  const uploaded: UploadedFile[] = [];
  const failures: string[] = skipped.map((a) => `${a.name}: limit`);
  for (const asset of take) {
    try {
      uploaded.push(await uploadHomeworkAsset(asset, "question"));
    } catch (e) {
      failures.push(`${asset.name}: ${e instanceof FileUploadError ? e.message : String(e)}`);
    }
  }
  return { uploaded, failures };
}

/** Upload ONE picked asset to POST /files/hw. */
async function uploadHomeworkAsset(
  asset: DocumentPicker.DocumentPickerAsset,
  kind: "question" | "answer",
): Promise<UploadedFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append(
      "file",
      new File([blob], asset.name, { type: asset.mimeType ?? blob.type }),
    );
  } else {
    // React Native FormData file part: { uri, name, type }
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  form.append("kind", kind);

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/hw`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

// ---------------------------------------------------------------------------
// Chat attachments (M-5 → M-4 server: POST /files/chat). image/pdf/video/audio
// ≤ 10 MB; the server validates again + binds the file at sendMessage time.
// ---------------------------------------------------------------------------

export const CHAT_FILE_MIMES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
];
export const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;

export interface UploadedChatFile {
  fileId: string;
  kind: string; // IMAGE | PDF | VIDEO | AUDIO
  originalName: string;
  mime: string;
  sizeBytes: number;
}

/** Pick one allowed attachment and upload it to a conversation; null if the
 *  picker is cancelled. Throws FileUploadError with the server's Bangla message
 *  on rejection/failure (the caller shows a notice and the send is never blocked). */
export async function pickAndUploadChatFile(
  conversationId: string,
): Promise<UploadedChatFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: CHAT_FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  form.append("conversationId", conversationId);

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/chat`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as UploadedChatFile;
  return body;
}

// ---------------------------------------------------------------------------
// Class-test uploaded papers (CT-1 server: POST /files/classtest). jpeg/png/pdf
// ≤ 5 MB; the teacher uploads their own paper, then files the print request with
// the returned fileId as questionFileId.
// ---------------------------------------------------------------------------

/** Class-test papers additionally accept Word documents (D-#342 — the office
 *  authors papers in Word); the server enforces the same list. */
export const CLASSTEST_FILE_MIMES = [
  ...FILE_MIMES,
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

/** Pick one jpeg/png/pdf/doc/docx and upload it as a class-test question paper; null
 *  if the picker is cancelled. Throws FileUploadError with the server's Bangla message
 *  on rejection/failure (the caller shows a notice; the request is filed after). */
export async function pickAndUploadClassTestPaper(): Promise<UploadedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: CLASSTEST_FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/classtest`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

/** Pick one jpeg/png photo and upload it as an archive bundle photo (AR-3 —
 *  a photo of the bundle / its cover sheet); null if the picker is cancelled.
 *  Throws FileUploadError with the server's Bangla message on rejection. */
export async function pickAndUploadArchivePhoto(): Promise<UploadedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["image/jpeg", "image/png"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/archive`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

// ---------------------------------------------------------------------------
// Class-note attachments (server: POST /files/classnote). jpeg/png/pdf ≤ 10 MB,
// up to 5 per note (the cap is enforced when the fileIds are bound to the note).
// ---------------------------------------------------------------------------

export const CLASSNOTE_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const CLASSNOTE_MAX_FILES = 5;

/** Pick one jpeg/png/pdf and upload it as a class-note attachment; null if cancelled.
 *  Throws FileUploadError with the server's Bangla message on rejection/failure. */
export async function pickAndUploadClassNoteAttachment(): Promise<UploadedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/classnote`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

// ---------------------------------------------------------------------------
// Assignment attachments (D-#298 server: POST /files/assignment). jpeg/png/pdf
// ≤ 10 MB, ≤5 per item (cap enforced when the ids are bound at deliver).
// ---------------------------------------------------------------------------

export const AS_MAX_ATTACHMENTS = 5;

/** Upload ONE picked asset to POST /files/assignment. */
async function uploadAssignmentAsset(asset: DocumentPicker.DocumentPickerAsset): Promise<UploadedFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/assignment`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

/**
 * Pick SEVERAL jpeg/png/pdf files at once and upload each as an assignment
 * attachment (the print multi-pick pattern). At most `maxFiles` are taken —
 * extras are reported as skipped, never silently dropped. Empty when cancelled.
 */
export async function pickAndUploadAssignmentFiles(maxFiles: number): Promise<MultiUploadResult> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return { uploaded: [], failures: [] };

  const take = picked.assets.slice(0, Math.max(0, maxFiles));
  const skipped = picked.assets.slice(Math.max(0, maxFiles));
  const uploaded: UploadedFile[] = [];
  const failures: string[] = skipped.map((a) => `${a.name}: limit`);
  for (const asset of take) {
    try {
      uploaded.push(await uploadAssignmentAsset(asset));
    } catch (e) {
      failures.push(`${asset.name}: ${e instanceof FileUploadError ? e.message : String(e)}`);
    }
  }
  return { uploaded, failures };
}

// ---------------------------------------------------------------------------
// Print-request uploads (PQ-2 server: POST /files/print). jpeg/png/pdf ≤ 10 MB,
// ≤5 per request. Afterwards readable by the uploader and the Office only.
// ---------------------------------------------------------------------------

export const PRINT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const PRINT_MAX_FILES = 5;

/** Upload ONE picked asset to POST /files/print. */
async function uploadPrintAsset(asset: DocumentPicker.DocumentPickerAsset): Promise<UploadedFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/print`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

/** Pick one jpeg/png/pdf and upload it as a print-request document; null if cancelled.
 *  Throws FileUploadError with the server's Bangla message on rejection/failure. */
export async function pickAndUploadPrintFile(): Promise<UploadedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  return uploadPrintAsset(picked.assets[0]);
}

export interface MultiUploadResult {
  uploaded: UploadedFile[];
  /** Per-file failures ("name: reason") — partial success keeps the good ones. */
  failures: string[];
}

/**
 * Pick SEVERAL jpeg/png/pdf files at once (D-#294 follow-up: one-at-a-time picking
 * was a chore) and upload each to /files/print. At most `maxFiles` are taken —
 * extras are reported as skipped, never silently dropped. Empty result when the
 * picker is cancelled.
 */
export async function pickAndUploadPrintFiles(maxFiles: number): Promise<MultiUploadResult> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return { uploaded: [], failures: [] };

  const take = picked.assets.slice(0, Math.max(0, maxFiles));
  const skipped = picked.assets.slice(Math.max(0, maxFiles));
  const uploaded: UploadedFile[] = [];
  const failures: string[] = skipped.map((a) => `${a.name}: limit`);
  for (const asset of take) {
    try {
      uploaded.push(await uploadPrintAsset(asset));
    } catch (e) {
      failures.push(`${asset.name}: ${e instanceof FileUploadError ? e.message : String(e)}`);
    }
  }
  return { uploaded, failures };
}

// ---------------------------------------------------------------------------
// Student-comment attachments (CM-2 server: POST /files/comment). image/pdf/video/
// audio ≤ 10 MB (same CHAT_FILE_MIMES list); the comment must exist and be
// undelivered. The fileId is $addToSet'ed onto the comment's attachmentIds.
// ---------------------------------------------------------------------------

/** Pick one allowed attachment and upload it to a (undelivered) comment; null if the
 *  picker is cancelled. Throws FileUploadError with the server's Bangla message on
 *  rejection/failure (the caller shows a notice). */
export async function pickAndUploadCommentFile(
  commentId: string,
): Promise<UploadedChatFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: CHAT_FILE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  form.append("commentId", commentId);

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/comment`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as UploadedChatFile;
  return body;
}

// ---------------------------------------------------------------------------
// English Drive binary documents (owner 2026-07-25 server: POST /files/english-drive).
// PDF or Word (DOC/DOCX) only, ≤ 10 MB; Office/Principal upload. The returned fileId
// is carried into uploadEnglishDriveDoc with format=PDF|DOCX.
// ---------------------------------------------------------------------------

export const ENGLISH_DRIVE_BINARY_MIMES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

/** Map a picked binary's mime/name to the doc format (PDF | DOCX). */
export function englishDriveFormatOf(mime: string, name: string): "PDF" | "DOCX" | null {
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "PDF";
  if (
    mime === "application/msword" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    /\.docx?$/i.test(name)
  ) {
    return "DOCX";
  }
  return null;
}

/** English Drive upload result — a DOCX also carries the server-converted PDF. */
export interface UploadedEnglishDriveFile extends UploadedFile {
  /** DOCX: the LibreOffice-converted PDF StoredFile id; null for PDF / on failure. */
  pdfFileId: string | null;
}

/** Upload ONE picked binary to POST /files/english-drive. */
export async function uploadEnglishDriveAsset(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<UploadedEnglishDriveFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/english-drive`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; pdfFileId?: string | null; originalName: string; mime: string };
  return { fileId: body.fileId, pdfFileId: body.pdfFileId ?? null, originalName: body.originalName, mime: body.mime };
}

// ---------------------------------------------------------------------------
// Teaching-note binaries (TN-1, server: POST /files/teaching-note). Same rule as
// an English Drive binary — PDF or Word (DOC/DOCX) ≤ 10 MB, Office/Principal.
// Markdown is the primary path for this library and does NOT come through here;
// it rides `contentMd` on the mutation, so it stays searchable and diff-able.
// ---------------------------------------------------------------------------

/** Upload ONE picked binary to POST /files/teaching-note. */
export async function uploadTeachingNoteAsset(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<UploadedEnglishDriveFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/teaching-note`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as {
    fileId: string;
    pdfFileId?: string | null;
    originalName: string;
    mime: string;
  };
  return {
    fileId: body.fileId,
    pdfFileId: body.pdfFileId ?? null,
    originalName: body.originalName,
    mime: body.mime,
  };
}

// ---------------------------------------------------------------------------
// Drag-and-drop uploads (web): the UploadDropZone hands the screens browser
// File objects directly — same multipart POSTs (and server-side validation +
// Bangla error messages) as the pickers, minus DocumentPicker. Web only; on
// native the zone never fires.
// ---------------------------------------------------------------------------

/** POST one browser File to a /files/* endpoint; parses the JSON body. */
async function postWebFileForm<T>(path: string, file: File, extra?: Record<string, string>): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  for (const [k, v] of Object.entries(extra ?? {})) form.append(k, v);
  const token = getToken();
  const res = await fetch(`${REST_BASE}${path}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  return (await res.json()) as T;
}

export const uploadHomeworkWebFile = (file: File, kind: "question" | "answer"): Promise<UploadedFile> =>
  postWebFileForm<UploadedFile>("/files/hw", file, { kind });

export const uploadChatWebFile = (conversationId: string, file: File): Promise<UploadedChatFile> =>
  postWebFileForm<UploadedChatFile>("/files/chat", file, { conversationId });

export const uploadClassTestPaperWebFile = (file: File): Promise<UploadedFile> =>
  postWebFileForm<UploadedFile>("/files/classtest", file);

export const uploadClassNoteWebFile = (file: File): Promise<UploadedFile> =>
  postWebFileForm<UploadedFile>("/files/classnote", file);

/** Web drag-drop of a PDF/DOCX English Drive doc — carries the converted pdfFileId. */
export const uploadEnglishDriveWebFile = (file: File): Promise<UploadedEnglishDriveFile> =>
  postWebFileForm<UploadedEnglishDriveFile>("/files/english-drive", file);

/** Web drag-drop of a PDF/DOCX teaching note — carries the converted pdfFileId. */
export const uploadTeachingNoteWebFile = (file: File): Promise<UploadedEnglishDriveFile> =>
  postWebFileForm<UploadedEnglishDriveFile>("/files/teaching-note", file);

export const uploadCommentWebFile = (commentId: string, file: File): Promise<UploadedChatFile> =>
  postWebFileForm<UploadedChatFile>("/files/comment", file, { commentId });

/** Multi-file web upload with the pickers' cap + per-file failure semantics:
 *  at most `maxFiles` are taken, extras land in `failures` ("name: limit"),
 *  and one bad file never sinks the rest. */
async function uploadWebFilesCapped(
  path: string,
  files: File[],
  maxFiles: number,
  extra?: Record<string, string>,
): Promise<MultiUploadResult> {
  const take = files.slice(0, Math.max(0, maxFiles));
  const skipped = files.slice(Math.max(0, maxFiles));
  const uploaded: UploadedFile[] = [];
  const failures: string[] = skipped.map((f) => `${f.name}: limit`);
  for (const file of take) {
    try {
      uploaded.push(await postWebFileForm<UploadedFile>(path, file, extra));
    } catch (e) {
      failures.push(`${file.name}: ${e instanceof FileUploadError ? e.message : String(e)}`);
    }
  }
  return { uploaded, failures };
}

export const uploadPrintWebFiles = (files: File[], maxFiles: number): Promise<MultiUploadResult> =>
  uploadWebFilesCapped("/files/print", files, maxFiles);

export const uploadAssignmentWebFiles = (files: File[], maxFiles: number): Promise<MultiUploadResult> =>
  uploadWebFilesCapped("/files/assignment", files, maxFiles);

export const uploadHomeworkQuestionWebFiles = (files: File[], maxFiles: number): Promise<MultiUploadResult> =>
  uploadWebFilesCapped("/files/hw", files, maxFiles, { kind: "question" });

// ---------------------------------------------------------------------------
// Class-test script scans (CS-2, POST /files/ctscript, D-#716). jpeg/png/pdf ≤ 10 MB,
// Office only. A scan is UNTAGGED until attachClassTestScriptPages binds it.
// ---------------------------------------------------------------------------

/** A whole class's scripts in one go — generous, the server caps per-file size. */
export const CT_SCRIPT_MAX_FILES = 200;

async function uploadCtScriptAsset(
  asset: DocumentPicker.DocumentPickerAsset,
  endpoint: "ctscript" | "examscript" = "ctscript",
): Promise<UploadedFile> {
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/${endpoint}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { fileId: string; originalName: string; mime: string };
  return { fileId: body.fileId, originalName: body.originalName, mime: body.mime };
}

/**
 * Pick several scans and upload each, in the order picked SORTED BY FILE NAME — a
 * scanner names its output scan_0001, scan_0002 … in roll order, and the roll-order
 * auto-match depends on that order. Per-file failures never sink the rest.
 */
export async function pickAndUploadCtScripts(
  maxFiles = CT_SCRIPT_MAX_FILES,
  endpoint: "ctscript" | "examscript" = "ctscript",
): Promise<MultiUploadResult> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: FILE_MIMES,
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return { uploaded: [], failures: [] };
  const sorted = [...picked.assets].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const take = sorted.slice(0, Math.max(0, maxFiles));
  const uploaded: UploadedFile[] = [];
  const failures: string[] = sorted.slice(Math.max(0, maxFiles)).map((a) => `${a.name}: limit`);
  for (const asset of take) {
    try {
      uploaded.push(await uploadCtScriptAsset(asset, endpoint));
    } catch (e) {
      failures.push(`${asset.name}: ${e instanceof FileUploadError ? e.message : String(e)}`);
    }
  }
  return { uploaded, failures };
}

/** Fetch a stored file (with auth) and open it in a new browser tab. Web only. */
/** Open a bundle's printable cover sheet (AR-4, GET /pdf/archive-cover/:id) in a
 *  new tab. Web-only, like openStoredFile. */
export async function openArchiveCoverPdf(bundleId: string): Promise<void> {
  if (Platform.OS !== "web") {
    throw new FileUploadError("File viewing is web-only in this build");
  }
  const token = getToken();
  const res = await fetch(`${REST_BASE}/pdf/archive-cover/${encodeURIComponent(bundleId)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `pdf request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  if (typeof window !== "undefined") {
    window.open(blobUrl, "_blank");
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  }
}

/**
 * Android: download through the authenticated route into the CACHE directory (the OS
 * reclaims it; documentDirectory would grow forever), then hand a content:// URI to
 * whatever viewer the phone has. FLAG_GRANT_READ_URI_PERMISSION (1) is required or the
 * receiving app cannot read our file.
 */
/** D-#475: Android viewers key off the FILE EXTENSION, not just the intent type. A
 *  content:// URI with no extension is why the chooser offered Google/Wallet/Word
 *  instead of a PDF reader (owner, 2026-08-12). The name only becomes knowable after
 *  the response headers arrive, so the download lands on a temp name and is renamed. */
const MIME_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "weba",
  "audio/x-m4a": "m4a",
};

/** Header names are not case-stable across platforms — look up case-insensitively. */
function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === want) return v;
  return undefined;
}

/** Monotonic suffix so two opens of the SAME file never share a temp path. */
let tmpSeq = 0;

/** Download an authenticated REST url to `target` (Android). Resumable only so a stalled
 *  download can be STOPPED; a denial arrives as a JSON body, surfaced as its Bangla message. */
async function androidDownload(url: string, target: string): Promise<FileSystem.FileSystemDownloadResult> {
  const token = getToken();
  const download = FileSystem.createDownloadResumable(
    url,
    target,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), FILE_OPEN_TIMEOUT_MS);
  });
  const outcome = await Promise.race([download.downloadAsync(), timedOut]).finally(() => clearTimeout(timer));
  if (outcome === "timeout" || !outcome) {
    await download.pauseAsync().catch(() => undefined);
    await FileSystem.deleteAsync(target, { idempotent: true });
    throw new FileUploadError(STR.fileOpenTimeout);
  }
  const res = outcome;
  if (res.status !== 200) {
    // The route answers a denial as JSON — downloadAsync writes that body to the file,
    // so surface the server's own Bangla message rather than a bare status code.
    let message = `file request failed (${res.status})`;
    try {
      const body = JSON.parse(await FileSystem.readAsStringAsync(res.uri)) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    await FileSystem.deleteAsync(res.uri, { idempotent: true });
    throw new FileUploadError(message);
  }
  return res;
}

/** Hand a cached file to the Android viewer (content:// URI, read grant). */
async function androidView(uri: string, mime: string): Promise<void> {
  const contentUri = await FileSystem.getContentUriAsync(uri);
  try {
    await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
      data: contentUri,
      flags: 1,
      type: mime || "*/*",
    });
  } catch (e) {
    // "IntentLauncher activity is already started" — Android allows ONE launched activity
    // at a time; user-recoverable, so a notice rather than an app fault (GlitchTip).
    if (e instanceof Error && /already started/i.test(e.message)) {
      throw new FileUploadError("A file is already opening — wait for it to finish");
    }
    throw e;
  }
}

/**
 * Open a server-generated PDF (e.g. `/pdf/syllabus/<id>?studentId=<id>`) on the device:
 * web → new tab / save; Android → download with the Bearer token, then VIEW. `fileStem`
 * names the cached copy. Other platforms get a clear message.
 */
export async function openPdfOnDevice(path: string, fileStem: string): Promise<void> {
  if (Platform.OS === "web") return openPdf(path);
  if (Platform.OS !== "android") throw new FileUploadError("PDF download is available on Android and web only");
  const stem = fileStem.replace(/[^A-Za-z0-9_-]/g, "_");
  const tmp = `${FileSystem.cacheDirectory}scdhub-tmp-${stem}-${++tmpSeq}`;
  const res = await androidDownload(`${REST_BASE}${path}`, tmp);
  const uri = `${FileSystem.cacheDirectory}scdhub-${stem}.pdf`;
  await FileSystem.deleteAsync(uri, { idempotent: true });
  await FileSystem.moveAsync({ from: res.uri, to: uri });
  await androidView(uri, "application/pdf");
}

/**
 * A local, playable address for a stored file's bytes (voice clips, VN-1): a blob URL on web,
 * a cache file on Android. Goes through the same authenticated GET /files/:id route as every
 * other file — the read gate decides, no Drive URL ever reaches the phone. Android keeps the
 * cache copy (a clip never changes once saved), so a replay needs no second download.
 */
export async function localUriForStoredFile(fileId: string, ext: string): Promise<string> {
  const url = `${REST_BASE}/files/${encodeURIComponent(fileId)}`;
  if (Platform.OS === "android") {
    const target = `${FileSystem.cacheDirectory}scdhub-voice-${fileId}.${ext}`;
    const have = await FileSystem.getInfoAsync(target);
    if (have.exists) return target;
    const tmp = `${FileSystem.cacheDirectory}scdhub-tmp-${fileId}-${++tmpSeq}`;
    const res = await androidDownload(url, tmp);
    await FileSystem.moveAsync({ from: res.uri, to: target });
    return target;
  }
  if (Platform.OS !== "web") throw new FileUploadError("File playback is not supported in this build");
  const token = getToken();
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    let message = `file request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  return URL.createObjectURL(await res.blob());
}

async function openStoredFileAndroid(fileId: string): Promise<void> {
  // Per-call suffix: two overlapping opens of the same attachment must not share a temp
  // path (the first move would break the second — GlitchTip, prod).
  const target = `${FileSystem.cacheDirectory}scdhub-tmp-${fileId}-${++tmpSeq}`;
  const res = await androidDownload(`${REST_BASE}/files/${encodeURIComponent(fileId)}`, target);
  const rawMime = (headerValue(res.headers, "content-type") ?? "").split(";")[0].trim().toLowerCase();
  // Rename onto a real extension — without it Android matches nothing sensible and the
  // chooser degrades to whatever handles */*. An unknown mime keeps the bytes and lets
  // the OS decide, which is still better than a bare name.
  const ext = MIME_EXT[rawMime];
  let uri = res.uri;
  if (ext) {
    uri = `${FileSystem.cacheDirectory}scdhub-file-${fileId}.${ext}`;
    await FileSystem.deleteAsync(uri, { idempotent: true }); // a stale copy would block the move
    await FileSystem.moveAsync({ from: res.uri, to: uri });
  }
  await androidView(uri, rawMime);
}

/**
 * Opens in flight, keyed by file id — a double-tap gets the SAME promise back rather
 * than starting a second download.
 *
 * `useFileOpen` (BUG-014) already guards re-entry, but only within the component that
 * uses it: `ClassNoteAttachments` and `DeliverAssignmentScreen` call `openStoredFile`
 * directly, and two different components cannot see each other's busy state anyway.
 * The guard belongs HERE, at the one choke point every caller passes through — the
 * same reason the blank-academic-year check sits in its service rather than a resolver.
 */
const openInFlight = new Map<string, Promise<void>>();

export function openStoredFile(fileId: string): Promise<void> {
  const existing = openInFlight.get(fileId);
  if (existing) return existing;
  const run = openStoredFileOnce(fileId).finally(() => openInFlight.delete(fileId));
  openInFlight.set(fileId, run);
  return run;
}

async function openStoredFileOnce(fileId: string): Promise<void> {
  if (Platform.OS === "android") return openStoredFileAndroid(fileId);
  if (Platform.OS !== "web") {
    throw new FileUploadError("File viewing is web-only in this build");
  }
  const token = getToken();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FILE_OPEN_TIMEOUT_MS);
  let res: Response;
  let blob: Blob;
  try {
    res = await fetch(`${REST_BASE}/files/${encodeURIComponent(fileId)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: abort.signal,
    });
    if (!res.ok) {
      let message = `file request failed (${res.status})`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // keep the generic message
      }
      throw new FileUploadError(message);
    }
    blob = await res.blob();
  } catch (e) {
    if (abort.signal.aborted) throw new FileUploadError(STR.fileOpenTimeout);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const blobUrl = URL.createObjectURL(blob);
  if (typeof window !== "undefined") {
    // A phone browser opened NOTHING here (owner report 2026-10-04: Jasi tapped "View
    // question" again and again — the button spun, then nothing). `window.open` after
    // an await is outside the tap's user activation, so mobile Chrome's popup blocker
    // drops it silently (it returns null); and even an allowed tab cannot show a PDF
    // blob on Android Chrome. So a phone SAVES the file — the OS then offers to open
    // it — and a desktop falls back to the same save when its new tab is blocked.
    const tab = isMobileBrowser() ? null : window.open(blobUrl, "_blank");
    if (!tab) saveBlobUrl(blobUrl, downloadName(res.headers.get("content-disposition"), fileId, blob.type));
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  }
}

/** Long enough for a large scan on a slow phone line; short enough that a stalled
 *  download ends with a message instead of a button that spins forever. */
const FILE_OPEN_TIMEOUT_MS = 60_000;

function isMobileBrowser(): boolean {
  return typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Save a blob URL under a real file name (a programmatic download needs no popup). */
function saveBlobUrl(blobUrl: string, name: string): void {
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** The server's own name (`inline; filename="<encoded>"`), else id + extension. */
function downloadName(disposition: string | null, fileId: string, mime: string): string {
  const m = disposition ? /filename="([^"]+)"/i.exec(disposition) : null;
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      // a malformed escape — fall through to the generated name
    }
  }
  const ext = MIME_EXT[mime.split(";")[0].trim().toLowerCase()];
  return ext ? `scdhub-${fileId}.${ext}` : `scdhub-${fileId}`;
}

// ---------------------------------------------------------------------------
// Support-book artwork (SB-2 → POST /files/book). png/jpeg ≤ 25 MB per image.
//
// A DIFFERENT ROUTE FROM THE ONES ABOVE, because the upload does more than store
// bytes: it registers a lineage row at a named stage, which is what makes a
// re-approval invalidate everything downstream (D-#417). So the request carries
// bookId + lessonNo + slotId + stage, and the server answers with the ASSET it
// created, not just a fileId.
// ---------------------------------------------------------------------------

export const BOOK_IMAGE_MIMES = ["image/png", "image/jpeg"];
export const BOOK_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

export interface UploadedBookImage {
  fileId: string;
  assetId: string;
  stage: string;
  slotId: string;
  lessonNo: number;
}

export interface BookImageUploadTarget {
  bookId: string;
  lessonNo: number;
  slotId: string;
  /** APPROVED | CROPPED | UPSCALED | COMPLIANT. */
  stage: string;
  /** APPROVED rows only — which tool drew it, for the audit trail (D-#419). */
  generatorTool?: string;
}

/** Pick one png/jpeg and upload it against a slot+stage. null when cancelled. */
export async function pickAndUploadBookImage(
  target: BookImageUploadTarget,
): Promise<UploadedBookImage | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: BOOK_IMAGE_MIMES,
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];

  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  form.append("bookId", target.bookId);
  form.append("lessonNo", String(target.lessonNo));
  form.append("slotId", target.slotId);
  form.append("stage", target.stage);
  if (target.generatorTool) form.append("generatorTool", target.generatorTool);

  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/book`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as UploadedBookImage;
  return body;
}

// ---------------------------------------------------------------------------
// Plain JSON pick (SB-1 import). No upload — the bytes are READ here and travel
// as a GraphQL string argument, because `submitSupportBookPatch` wants the text,
// not a stored file: a patch is not an artifact to keep, it is a proposal to
// validate. Whether it is kept is `LessonPatch`'s decision, made server-side.
// ---------------------------------------------------------------------------

export interface PickedJson {
  name: string;
  text: string;
}

/** Pick one .json file and return its text. null when cancelled. */
export async function pickJsonFile(): Promise<PickedJson | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["application/json", "text/json"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  // fetch() on the picker's uri works for both web blob: urls and native file: urls,
  // which is why this does not need a platform branch the way the uploads above do.
  const res = await fetch(asset.uri);
  if (!res.ok) throw new FileUploadError(`could not read ${asset.name}`);
  return { name: asset.name, text: await res.text() };
}

/** Pick one text file (markdown or json) and return its contents — the governance
 *  documents are plain text bodies, versioned server-side (D-#403). */
export async function pickTextFile(): Promise<PickedJson | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    // Governance docs are .md; the letter inventory is .json. `*/*` because a
    // Markdown file's reported MIME is inconsistent across platforms and a filter
    // that hides the file you need is worse than no filter.
    type: "*/*",
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const res = await fetch(asset.uri);
  if (!res.ok) throw new FileUploadError(`could not read ${asset.name}`);
  return { name: asset.name, text: await res.text() };
}

// ---------------------------------------------------------------------------
// Class books (D-#870, server: POST /files/class-book). The Office picks ONE PDF
// (≤ 60 MB); the server renders its pages in the background and answers at once
// with the new book's id — the shelf then shows it PROCESSING until READY.
// ---------------------------------------------------------------------------

export const CLASS_BOOK_MAX_BYTES = 60 * 1024 * 1024;

/** Pick a PDF and upload it as a class book; null when the picker is cancelled. */
/**
 * SB-1 (D-#986): pick one or more storybook PDFs and upload each to POST /files/storybook.
 * New books: `seriesId` (numbers follow on from the series' last book unless the file
 * name says otherwise). Replace: `titleId` with exactly one file. Returns one result per
 * file — a failure on one file does not stop the others.
 */
export async function pickAndUploadStorybooks(input: {
  seriesId?: string;
  titleId?: string;
  previewPages?: string;
}): Promise<Array<{ name: string; ok: boolean; message?: string }> | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["application/pdf"],
    multiple: !input.titleId,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return null;
  const token = getToken();
  const results: Array<{ name: string; ok: boolean; message?: string }> = [];
  for (const asset of picked.assets) {
    const form = new FormData();
    if (Platform.OS === "web") {
      const blob = await fetch(asset.uri).then((r) => r.blob());
      form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
    } else {
      form.append("file", {
        uri: asset.uri,
        name: rnUploadName(asset.name),
        type: asset.mimeType ?? "application/pdf",
      } as unknown as Blob);
    }
    if (input.titleId) form.append("titleId", input.titleId);
    if (input.seriesId) form.append("seriesId", input.seriesId);
    if (input.previewPages) form.append("previewPages", input.previewPages);
    const res = await fetch(`${REST_BASE}/files/storybook`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (res.ok) {
      results.push({ name: asset.name, ok: true });
      continue;
    }
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    results.push({ name: asset.name, ok: false, message });
  }
  return results;
}

export async function pickAndUploadClassBook(input: {
  classLevel: number;
  title: string;
  sortOrder: number;
}): Promise<{ bookId: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["application/pdf"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/pdf",
    } as unknown as Blob);
  }
  form.append("classLevel", String(input.classLevel));
  form.append("title", input.title);
  form.append("sortOrder", String(input.sortOrder));
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/class-book`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { bookId: string };
  return { bookId: body.bookId };
}

/** Pick a book's printed PDF and upload it (PB-1, D-#1661; POST /files/book-pdf); null when cancelled. */
export async function pickAndUploadBookPdf(input: { bookCode: string; versionLabel: string }): Promise<{ pdfId: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["application/pdf"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/pdf",
    } as unknown as Blob);
  }
  form.append("bookCode", input.bookCode);
  if (input.versionLabel.trim()) form.append("versionLabel", input.versionLabel.trim());
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/book-pdf`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { pdfId: string };
  return { pdfId: body.pdfId };
}

// ---------------------------------------------------------------------------
// Activity sheets (AS-1, server: POST /files/activity-bank and /files/activity-sheets).
// The Office picks the files first (index CSV, sheets PDF, answers PDF), then sends one form.
// ---------------------------------------------------------------------------

export type PickedAsset = DocumentPicker.DocumentPickerAsset;

/** Pick one CSV or one PDF; null when cancelled. */
export async function pickActivityFile(kind: "csv" | "pdf"): Promise<PickedAsset | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    // A CSV's reported type differs across platforms (text/csv, application/vnd.ms-excel…).
    type: kind === "pdf" ? ["application/pdf"] : "*/*",
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  return picked.assets[0];
}

/** Send the picked files + fields to an activity route; resolves with the JSON answer, throws its error text. */
export async function uploadActivityForm<T>(
  route: "activity-bank" | "activity-sheets",
  fields: Record<string, string | null | undefined>,
  files: Record<string, PickedAsset | null | undefined>,
): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined && v !== "") form.append(k, v);
  for (const [k, asset] of Object.entries(files)) {
    if (!asset) continue;
    const type = asset.mimeType ?? (asset.name.toLowerCase().endsWith(".csv") ? "text/csv" : "application/pdf");
    if (Platform.OS === "web") {
      const blob = await fetch(asset.uri).then((r) => r.blob());
      form.append(k, new File([blob], asset.name, { type }));
    } else {
      form.append(k, { uri: asset.uri, name: rnUploadName(asset.name), type } as unknown as Blob);
    }
  }
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/${route}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new FileUploadError(body.error ?? `upload failed (${res.status})`);
  return body as T;
}

// ---------------------------------------------------------------------------
// Mohammadpur reference papers (D-#1030, server: POST /files/reference-paper). The Office
// picks ONE PDF; the server renders its pages in the background and keeps the PDF as the
// original. (The import script can also send the .docx original alongside.)
// ---------------------------------------------------------------------------

/** Pick a PDF and upload it as a reference paper; null when the picker is cancelled. */
export async function pickAndUploadReferencePaper(input: {
  term: string;
  year: number;
  classLevel: number | null;
  subject: string;
  title: string;
}): Promise<{ paperId: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ["application/pdf"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", {
      uri: asset.uri,
      name: rnUploadName(asset.name),
      type: asset.mimeType ?? "application/pdf",
    } as unknown as Blob);
  }
  form.append("term", input.term);
  form.append("year", String(input.year));
  form.append("classLevel", input.classLevel === null ? "" : String(input.classLevel));
  form.append("subject", input.subject);
  form.append("title", input.title);
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/reference-paper`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the generic message
    }
    throw new FileUploadError(message);
  }
  const body = (await res.json()) as { paperId: string };
  return { paperId: body.paperId };
}

// ---------------------------------------------------------------------------
// AI Workspace knowledge files (W-1, server: POST /files/ai-workspace). Any of md / txt / json /
// csv, docx / doc / odt / rtf, xlsx, pdf or a picture, ≤ 40 MB. The server answers with the
// PROCESSING row and reads the text in the background (OCR of a scan takes minutes).
// ---------------------------------------------------------------------------

export async function pickAndUploadAiWorkspaceFile(projectId: string, sessionId?: string): Promise<{ fileId: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: "*/*", multiple: false, copyToCacheDirectory: true });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const type = asset.mimeType ?? "application/octet-stream";
  const form = new FormData();
  if (Platform.OS === "web") {
    const blob = await fetch(asset.uri).then((r) => r.blob());
    form.append("file", new File([blob], asset.name, { type: asset.mimeType ?? blob.type }));
  } else {
    form.append("file", { uri: asset.uri, name: rnUploadName(asset.name), type } as unknown as Blob);
  }
  form.append("projectId", projectId);
  // W-2: a file for ONE chat only (it follows the pinned files in that chat).
  if (sessionId) form.append("sessionId", sessionId);
  const token = getToken();
  const res = await fetch(`${REST_BASE}/files/ai-workspace`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; fileId?: string };
  if (!res.ok || !body.fileId) throw new FileUploadError(body.error ?? `upload failed (${res.status})`);
  return { fileId: body.fileId };
}

// ---------------------------------------------------------------------------
// AI Workspace draft export (W-3, server: GET /files/ai-draft/:id/export?format=docx|pdf).
// Rendered on the server with no AI call. Web saves the file; Android downloads it and
// hands it to the phone's viewer.
// ---------------------------------------------------------------------------

export async function downloadAiDraft(draftId: string, format: "docx" | "pdf", version?: number): Promise<void> {
  const token = getToken();
  const url = `${REST_BASE}/files/ai-draft/${encodeURIComponent(draftId)}/export?format=${format}${version ? `&version=${version}` : ""}`;
  const mime = format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (Platform.OS === "android") {
    const target = `${FileSystem.cacheDirectory}scdhub-draft-${draftId}-${++tmpSeq}.${format}`;
    const res = await FileSystem.downloadAsync(url, target, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (res.status !== 200) {
      let message = `export failed (${res.status})`;
      try {
        const body = JSON.parse(await FileSystem.readAsStringAsync(res.uri)) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // keep the generic message
      }
      throw new FileUploadError(message);
    }
    const contentUri = await FileSystem.getContentUriAsync(res.uri);
    await IntentLauncher.startActivityAsync("android.intent.action.VIEW", { data: contentUri, flags: 1, type: mime });
    return;
  }
  if (Platform.OS !== "web") throw new FileUploadError("File download is not available here");
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new FileUploadError(body.error ?? `export failed (${res.status})`);
  }
  const blobUrl = URL.createObjectURL(await res.blob());
  saveBlobUrl(blobUrl, downloadName(res.headers.get("content-disposition"), draftId, mime));
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}
