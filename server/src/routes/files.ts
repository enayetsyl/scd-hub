/**
 * Homework file transport (GP-A, D-#70) — the thin HTTP surface beside /pdf
 * (ADR-003). THE SERVER IS ALWAYS IN THE MIDDLE: bytes stream through here;
 * no Drive id, URL, or redirect ever reaches any client.
 *
 *   POST /files/hw   — staff upload (JWT + homework:declare for a question,
 *                      homework:check for an answer; PM). Multipart field
 *                      `file` + field/query `kind` = question|answer. Validates
 *                      mime ∈ {jpeg,png,pdf} + size ≤ 5 MB, streams to Drive,
 *                      persists StoredFile, returns { fileId, ... }. On Drive
 *                      failure: Bangla error, NOTHING persisted (GP-J8) — the
 *                      declare/check flow is never blocked by a file.
 *   POST /files/chat — staff upload for a chat attachment (M-4, JWT + chat:send
 *                      + membership of `conversationId`). Multipart `file` +
 *                      field/query `conversationId`. Validates mime ∈ image/pdf/
 *                      video/audio + size ≤ 10 MB, streams to the Drive `chat`
 *                      folder, persists StoredFile (chat kind + conversationId),
 *                      returns { fileId, kind, ... }. Then `sendMessage` binds it.
 *   GET  /files/:id  — JWT-authed download. Default-deny authz FIRST, DISPATCHED
 *                      BY KIND (hw → HomeworkFile read scope / guardian link;
 *                      chat → ChatFile conversation membership), THEN the server
 *                      fetches from Drive and streams to the client.
 */
import type { Router, Request, Response } from "express";
import express, { Router as createRouter } from "express";
import multer from "multer";
import { buildContext } from "../context";
import { isBookDbReady } from "../bookDb";
import { assertClassNoteFileReadAccess } from "../modules/routine/services/ClassNoteFileService";
import { callerHasPermission } from "@scd/shared";
import { ForbiddenError } from "../middleware/authz";
import {
  StoredFile,
  CHAT_STORED_FILE_KINDS,
  COMMENT_STORED_FILE_KINDS,
  type IStoredFile,
  type StoredFileKind,
} from "../modules/platform/models/StoredFile";
import {
  uploadToDrive,
  downloadFromDrive,
  DriveUnavailableError,
} from "../modules/platform/services/DriveStore";
import { assertFileReadAccess } from "../modules/trackers/services/HomeworkFileService";
import {
  assertClassTestFileReadAccess,
  assertClassTestScriptReadAccess,
} from "../modules/trackers/services/ClassTestFileService";
import { assertExamScriptReadAccess } from "../modules/exams/services/ExamScriptPublishService";
import { assertReviewVoiceFileReadAccess } from "../modules/content/services/ReviewVoiceNoteService";
import { assertPhonicsFileReadAccess } from "../modules/phonics/services/PhonicsService";
import { assertAssignmentFileReadAccess } from "../modules/trackers/services/AssignmentFileService";
import { assertEnglishDriveFileReadAccess } from "../modules/english-drive/services/EnglishDriveService";
import { assertTeachingNoteFileReadAccess } from "../modules/teaching-notes/services/TeachingNoteService";
import { docxToPdf, isDocxMime } from "../modules/platform/services/docxConvert";
import {
  validateChatUpload,
  assertChatFileReadAccess,
  MAX_CHAT_ATTACHMENT_BYTES,
  CHAT_FILE_ERRORS_BN,
} from "../modules/chat/services/ChatFileService";
import { assertChatMember } from "../modules/chat/services/ChatService";
import {
  validateCommentUpload,
  assertCommentFileReadAccess,
  loadCommentForUpload,
  MAX_COMMENT_ATTACHMENT_BYTES,
  COMMENT_FILE_ERRORS_BN,
} from "../modules/comments/services/CommentFileService";
import { assertCanWrite } from "../middleware/authz";
import { StudentComment } from "../modules/comments/models/StudentComment";
import { writeAudit } from "../modules/platform/services/AuditService";
import {
  BOOK_FILE_ERRORS_BN,
  validateBookUpload,
  kindForStage,
  bookDrivePath,
  assertBookFileReadAccess,
  MAX_BOOK_PDF_BYTES,
} from "../modules/support-book/services/BookFileService";
import { registerAsset } from "../modules/support-book/services/BookImageService";
import {
  CLASS_BOOK_ERRORS_BN,
  CLASS_BOOK_MAX_PDF_BYTES,
  assertClassBookFileReadAccess,
  startClassBookUpload,
  validateClassBookUpload,
} from "../modules/class-books/services/ClassBookService";
import {
  BOOK_PDF_ERRORS_BN,
  BOOK_PDF_MAX_BYTES,
  BookPdfBusyError,
  assertBookPdfFileReadAccess,
  startBookPdfUpload,
  validateBookPdfUpload,
} from "../modules/book-pdf/services/BookPdfService";
import {
  REFERENCE_PAPER_ERRORS_BN,
  REFERENCE_PAPER_MAX_BYTES,
  assertReferencePaperFileReadAccess,
  startReferencePaperUpload,
  validateReferenceUpload,
} from "../modules/exam-papers/services/ReferencePaperService";
import {
  STORYBOOK_ERRORS_BN,
  STORYBOOK_MAX_PDF_BYTES,
  assertStorybookFileReadAccess,
  replaceStorybookPdf,
  uploadStorybook,
  validateStorybookUpload,
} from "../modules/library/services/StorybookService";
import { LibraryError } from "../modules/library/errors";
import { storyStickerCodes, storyStickerPdf } from "../modules/library/services/StoryDeskService";
import { registerActivityFileRoutes } from "./activityFiles";
import { assertWinterBookletFileReadAccess } from "../modules/winter-task/services/WinterBookletService";
import { registerBookLcFileRoutes, assertBookLcFileReadAccess, recordBookLcFileRead, bookLcServeHeaders } from "../modules/book-lifecycle/routes/bookLcFiles";
import { assertActivityFileReadAccess } from "../modules/activity-sheets/services/ActivityBankService";
import { assertAiWorkspaceFileReadAccess, startAiProjectFileUpload } from "../modules/ai-workspace/services/FileIngestService";
import { AiWorkspaceError } from "../modules/ai-workspace/services/AiProjectService";
import { AI_FILE_MAX_BYTES } from "../modules/ai-workspace/services/fileText";
import { draftForExport } from "../modules/ai-workspace/services/DraftService";
import { EXPORT_MIME, exportDraft } from "../modules/ai-workspace/services/draftExport";
import { ARTIFACT_STAGES, type ArtifactStage } from "@scd/shared";
import { Types as MongoTypes } from "mongoose";

export const ALLOWED_FILE_MIMES = ["image/jpeg", "image/png", "application/pdf"] as const;
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB (prd-guardian-portal §5)

export const FILE_ERRORS_BN = {
  badMime: "শুধু JPEG, PNG বা PDF ফাইল সংযুক্ত করা যাবে",
  tooLarge: "ফাইলের আকার সর্বোচ্চ ৫ মেগাবাইট",
  driveDown: "এই মুহূর্তে ফাইলটি আপলোড করা যাচ্ছে না — পরে আবার চেষ্টা করুন",
  driveDownRead: "এই মুহূর্তে ফাইলটি খোলা যাচ্ছে না",
  forbidden: "অনুমতি নেই",
} as const;

/** multer/busboy decode the multipart filename header as latin1, so a UTF-8 Bangla
 *  filename (e.g. অধ্যায় ০৪ - পদার্থ.pdf) arrives as mojibake. Re-interpret the bytes
 *  as UTF-8. Pure ASCII round-trips unchanged, so this is safe for every filename. */
export function decodeUploadName(name: string): string {
  return Buffer.from(name, "latin1").toString("utf8");
}

/** Pure upload validation — null when OK, else the Bangla rejection. */
export function validateUpload(mime: string, sizeBytes: number): string | null {
  if (!(ALLOWED_FILE_MIMES as readonly string[]).includes(mime)) return FILE_ERRORS_BN.badMime;
  if (sizeBytes > MAX_FILE_BYTES) return FILE_ERRORS_BN.tooLarge;
  if (sizeBytes <= 0) return FILE_ERRORS_BN.badMime;
  return null;
}

// Class-test question papers additionally accept Word documents (D-#342 — the
// office authors papers in Word); everything else keeps the jpeg/png/pdf envelope.
export const CLASSTEST_FILE_MIMES = [
  ...ALLOWED_FILE_MIMES,
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

/** Class-test upload validation — jpeg/png/pdf/doc/docx ≤ 5 MB. */
export function validateClassTestUpload(mime: string, sizeBytes: number): string | null {
  if (!(CLASSTEST_FILE_MIMES as readonly string[]).includes(mime)) {
    return "শুধু JPEG, PNG, PDF বা Word (DOC/DOCX) ফাইল সংযুক্ত করা যাবে";
  }
  if (sizeBytes > MAX_FILE_BYTES) return FILE_ERRORS_BN.tooLarge;
  if (sizeBytes <= 0) return FILE_ERRORS_BN.badMime;
  return null;
}

// English Drive binary documents (owner 2026-07-25) — PDF or Word (DOC/DOCX) only
// (images/markdown go the other paths), ≤ 10 MB. Office/Principal upload; the read
// gate reverse-resolves the owning EnglishDriveDoc's class scope.
export const ENGLISH_DRIVE_FILE_MIMES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;
export const MAX_ENGLISH_DRIVE_FILE_BYTES = 10 * 1024 * 1024;
export function validateEnglishDriveUpload(mime: string, sizeBytes: number): string | null {
  if (!(ENGLISH_DRIVE_FILE_MIMES as readonly string[]).includes(mime)) {
    return "শুধু PDF বা Word (DOC/DOCX) ফাইল আপলোড করা যাবে";
  }
  if (sizeBytes > MAX_ENGLISH_DRIVE_FILE_BYTES) return FILE_ERRORS_BN.tooLarge;
  if (sizeBytes <= 0) return FILE_ERRORS_BN.badMime;
  return null;
}

// Teaching-note binaries (TN-1, prd-teaching-notes) — the SAME rule as an English
// Drive binary (PDF or Word, ≤ 10 MB), reusing that MIME set rather than declaring a
// second identical one: it is the same question about the same file types, and a
// duplicate list is a second thing to keep in step for no benefit. Markdown is the
// primary path for this library and never comes through here.
export function validateTeachingNoteUpload(mime: string, sizeBytes: number): string | null {
  return validateEnglishDriveUpload(mime, sizeBytes);
}

// Class-note attachments (Feature: class notes get attachments) — jpeg/png/pdf ≤ 10 MB,
// up to 5 per note (the 5-file cap is enforced where attachmentIds are bound).
export const MAX_CLASSNOTE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_CLASSNOTE_ATTACHMENTS = 5;
export function validateClassNoteUpload(mime: string, sizeBytes: number): string | null {
  if (!(ALLOWED_FILE_MIMES as readonly string[]).includes(mime)) return FILE_ERRORS_BN.badMime;
  if (sizeBytes > MAX_CLASSNOTE_ATTACHMENT_BYTES) return FILE_ERRORS_BN.tooLarge;
  if (sizeBytes <= 0) return FILE_ERRORS_BN.badMime;
  return null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES + 1 }, // +1 so OUR size check produces the Bangla message
});

// Chat attachments are larger (10 MB, prd §5) — a separate limit so OUR Bangla
// size check fires rather than a bare multer error.
const uploadChat = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CHAT_ATTACHMENT_BYTES + 1 },
});

// Comment attachments share the chat 10 MB cap (D-#108) — a separate limit so OUR
// Bangla size check fires rather than a bare multer error.
const uploadComment = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_COMMENT_ATTACHMENT_BYTES + 1 },
});

// Class-note attachments — 10 MB cap so OUR Bangla size check fires (not a bare multer error).
const uploadClassNote = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CLASSNOTE_ATTACHMENT_BYTES + 1 },
});

export const filesRouter: Router = createRouter();

// ---------------------------------------------------------------------------
// POST /files/hw — staff upload (teachers attach; guardians never upload, D-#70)
// ---------------------------------------------------------------------------

// Multer errors (e.g. a body far over the limit) become the Bangla 422, not a 500.
const parseUpload: express.RequestHandler = (req, res, next) => {
  upload.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: FILE_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/hw", parseUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  // PM (D-#790..#801): a question file is part of declaring (`homework:declare`), a
  // checked-answer file part of checking (`homework:check`). Row scope is enforced when
  // the id is bound (attachHomeworkQuestionFile / attachHomeworkAnswerFile).
  if (
    !ctx.auth ||
    (!callerHasPermission(ctx.auth, "homework:declare") && !callerHasPermission(ctx.auth, "homework:check"))
  ) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }

  const kindArg = (req.body?.kind ?? req.query.kind) as string | undefined;
  if (kindArg !== "question" && kindArg !== "answer") {
    res.status(400).json({ error: "kind must be question or answer" });
    return;
  }
  if (!callerHasPermission(ctx.auth, kindArg === "question" ? "homework:declare" : "homework:check")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const kind: StoredFileKind = kindArg === "question" ? "hw_question" : "hw_answer";

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (GP-J8).
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
    });
    const stored = await StoredFile.create({
      kind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind,
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/chat — staff upload a chat attachment (M-4, chat:send + member)
// ---------------------------------------------------------------------------

const parseChatUpload: express.RequestHandler = (req, res, next) => {
  uploadChat.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: CHAT_FILE_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/chat", parseChatUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "chat:send")) {
    res.status(403).json({ error: CHAT_FILE_ERRORS_BN.forbidden });
    return;
  }

  const conversationId = (req.body?.conversationId ?? req.query.conversationId) as string | undefined;
  if (!conversationId) {
    res.status(400).json({ error: "conversationId required" });
    return;
  }
  // Membership gate — you may only upload into a conversation you belong to.
  try {
    await assertChatMember(conversationId, ctx.auth.userId);
  } catch (e) {
    if (e instanceof ForbiddenError) {
      res.status(403).json({ error: e.message || CHAT_FILE_ERRORS_BN.forbidden });
      return;
    }
    throw e;
  }

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const validation = validateChatUpload(file.mimetype, file.size);
  if (typeof validation === "string") {
    res.status(422).json({ error: validation });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (the GP-J8 posture).
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "chat",
    });
    const stored = await StoredFile.create({
      kind: validation.storedKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
      conversationId,
    });
    await writeAudit({
      eventKind: "CHAT_ATTACHMENT_UPLOADED",
      actorId: ctx.auth.userId,
      targetId: stored._id,
      targetKind: "StoredFile",
      meta: { kind: validation.kind, conversationId, sizeBytes: file.size },
    });
    res.json({
      fileId: stored._id.toString(),
      kind: validation.kind,
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/classtest — teacher uploads their own class-test paper (CT-1,
// prd-tracker-class-test §5.2). tracker:write + jpeg/png/pdf ≤ 5 MB (GP-A cap,
// reuses validateUpload). The uploader is the requesting teacher; the returned
// fileId is then carried into createClassTestRequest as questionFileId.
// ---------------------------------------------------------------------------

filesRouter.post("/classtest", parseUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  // D-#342: the OFFICE (class_test_question:prepare) also uploads papers here — the
  // question-request flow's produced paper — alongside the teacher's own (class_test:create).
  if (
    !ctx.auth ||
    (!callerHasPermission(ctx.auth, "class_test:create") &&
      !callerHasPermission(ctx.auth, "class_test_question:prepare"))
  ) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassTestUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (GP-J8 posture).
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "classtest",
    });
    const stored = await StoredFile.create({
      kind: "classtest_question" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "classtest_question",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/archive — a photo of an archived script bundle / its cover sheet
// (AR-3, prd-script-archive §5). Filers upload: `archive:create` (P, T, O by
// default — was tracker:write OR roster:manage). Images only (a photo, not a document),
// ≤ 5 MB; the returned fileId is carried into fileScriptBundle as an
// attachmentFileId.
// ---------------------------------------------------------------------------

export const ARCHIVE_PHOTO_MIMES = ["image/jpeg", "image/png"] as const;

/** Archive-photo validation — jpeg/png ≤ 5 MB. */
export function validateArchivePhotoUpload(mime: string, sizeBytes: number): string | null {
  if (!(ARCHIVE_PHOTO_MIMES as readonly string[]).includes(mime)) {
    return "শুধু JPEG বা PNG ছবি সংযুক্ত করা যাবে";
  }
  if (sizeBytes > MAX_FILE_BYTES) return FILE_ERRORS_BN.tooLarge;
  if (sizeBytes <= 0) return FILE_ERRORS_BN.badMime;
  return null;
}

filesRouter.post("/archive", parseUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "archive:create")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateArchivePhotoUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (GP-J8 posture).
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "archive",
    });
    const stored = await StoredFile.create({
      kind: "archive_photo" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "archive_photo",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/classnote — staff attach a file to a class note (≤ 10 MB, jpeg/png/pdf).
// The 5-per-note cap is enforced when attachmentIds are bound (publish/update). Read
// gate = a class-note writer (class_note:create / :edit / :edit_all). tracker/routine
// publisher then carries the fileId along.
// ---------------------------------------------------------------------------

const parseClassNoteUpload: express.RequestHandler = (req, res, next) => {
  uploadClassNote.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: FILE_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/classnote", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (
    !ctx.auth ||
    !(["class_note:create", "class_note:edit", "class_note:edit_all"] as const).some((p) =>
      callerHasPermission(ctx.auth!, p),
    )
  ) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassNoteUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "classnote",
    });
    const stored = await StoredFile.create({
      kind: "classnote_attachment" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId,
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "classnote_attachment",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/ctscript — the Office uploads ONE scanned page (or a whole-script PDF)
// of a class-test answer script (CS-2, docs/prd-ct-scripts.md §6, D-#716). jpeg/png/
// pdf ≤ 10 MB (the class-note envelope), Drive-first. The page is UNTAGGED (Office-
// only to read) until attachClassTestScriptPages binds it to one student's row.
// ---------------------------------------------------------------------------

filesRouter.post("/ctscript", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "class_test_script:scan")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassNoteUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection === FILE_ERRORS_BN.tooLarge ? "ফাইলের আকার সর্বোচ্চ ১০ মেগাবাইট" : rejection });
    return;
  }
  try {
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "ctscript",
    });
    const stored = await StoredFile.create({
      kind: "classtest_script" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "classtest_script",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/examscript — the Office uploads ONE scanned page (or a whole-script PDF) of a
// term-exam answer script (EF-3, D-#1692). Same envelope and gate as /files/ctscript
// (class_test_script:scan); the page is UNTAGGED until attachExamScriptPages binds it.
// ---------------------------------------------------------------------------

filesRouter.post("/examscript", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "class_test_script:scan")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassNoteUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection === FILE_ERRORS_BN.tooLarge ? "ফাইলের আকার সর্বোচ্চ ১০ মেগাবাইট" : rejection });
    return;
  }
  try {
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "examscript",
    });
    const stored = await StoredFile.create({
      kind: "exam_script" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "exam_script",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/assignment — a teacher uploads an assignment sheet/instruction file
// for the delivery pass (D-#298). Same envelope as /files/classnote: ≤ 10 MB,
// jpeg/png/pdf, Drive-first. The ≤5-per-item cap is enforced when the ids are
// bound at deliverAssignment. Upload gate = assignment:declare (who may deliver; PM,
// was tracker:write).
// ---------------------------------------------------------------------------

filesRouter.post("/assignment", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "assignment:declare")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassNoteUpload(file.mimetype, file.size); // same 10 MB / jpeg-png-pdf envelope
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "assignment",
    });
    const stored = await StoredFile.create({
      kind: "assignment_attachment" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId,
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "assignment_attachment",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/print — a teacher uploads a document to send to the Office for
// printing (PQ-2, D-#281). Same envelope as /files/classnote: ≤ 10 MB, jpeg/png/pdf,
// Drive-first (a Drive failure persists nothing). The ≤5-files-per-request cap is
// enforced when the ids are bound to a PrintRequest (`validateSource`). Upload gate =
// `tracker:write`, matching who may file a request at all.
// ---------------------------------------------------------------------------

filesRouter.post("/print", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  // PM: printing:create (was tracker:write) — who may file a print request at all.
  if (!ctx.auth || !callerHasPermission(ctx.auth, "printing:create")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassNoteUpload(file.mimetype, file.size); // same 10 MB / jpeg-png-pdf envelope
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "print",
    });
    const stored = await StoredFile.create({
      kind: "print_upload" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId,
      uploadedBy: ctx.auth.userId,
    });
    res.json({
      fileId: stored._id.toString(),
      kind: "print_upload",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/english-drive — Office/Principal upload a PDF/DOCX English Drive
// document (owner 2026-07-25). roster:manage + pdf/doc/docx ≤ 10 MB, Drive-first
// (a Drive failure persists nothing). The returned fileId is carried into
// uploadEnglishDriveDoc with format=PDF|DOCX. Read gate (GET below) reverse-
// resolves the owning doc's class scope.
// ---------------------------------------------------------------------------

filesRouter.post("/english-drive", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "english_drive:upload")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateEnglishDriveUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const originalName = decodeUploadName(file.originalname);
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${originalName}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "english-drive",
    });
    const stored = await StoredFile.create({
      kind: "english_drive" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName,
      driveFileId,
      uploadedBy: ctx.auth.userId,
    });

    // A DOCX is converted to a PDF (owner 2026-07-25) so preview + office print get
    // a real PDF; the original .docx stays the download. Best-effort — a conversion
    // failure leaves pdfFileId null and the caller falls back to the .docx.
    let pdfFileId: string | null = null;
    if (isDocxMime(file.mimetype)) {
      try {
        const pdf = await docxToPdf(file.buffer, originalName);
        const pdfDriveId = await uploadToDrive({
          name: `${Date.now()}_${originalName.replace(/\.[^.]+$/, "")}.pdf`,
          mime: "application/pdf",
          data: pdf,
          year: String(new Date().getFullYear()),
          subfolder: "english-drive",
        });
        const pdfStored = await StoredFile.create({
          kind: "english_drive" as StoredFileKind,
          mime: "application/pdf",
          sizeBytes: pdf.byteLength,
          originalName: `${originalName.replace(/\.[^.]+$/, "")}.pdf`,
          driveFileId: pdfDriveId,
          uploadedBy: ctx.auth.userId,
        });
        pdfFileId = pdfStored._id.toString();
      } catch (convErr) {
        if (convErr instanceof DriveUnavailableError) throw convErr;
        // A DocxConvertError (soffice down/slow) is non-fatal — keep the .docx.
        console.warn("english-drive DOCX→PDF conversion failed:", (convErr as Error)?.message);
      }
    }

    res.json({
      fileId: stored._id.toString(),
      pdfFileId,
      kind: "english_drive",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/teaching-note — Office/Principal upload a PDF/DOCX teaching note
// (TN-1, prd-teaching-notes §6). roster:manage + pdf/doc/docx ≤ 10 MB, Drive-first
// (a Drive failure persists nothing). The returned fileId is carried into
// uploadTeachingNote with format=PDF|DOCX. The read gate (GET below) reverse-
// resolves the owning note's (class × subject) scope.
// ---------------------------------------------------------------------------

filesRouter.post("/teaching-note", parseClassNoteUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "teaching_notes:upload")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateTeachingNoteUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const originalName = decodeUploadName(file.originalname);
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${originalName}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "teaching-notes",
    });
    const stored = await StoredFile.create({
      kind: "teaching_note" as StoredFileKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName,
      driveFileId,
      uploadedBy: ctx.auth.userId,
    });

    // A DOCX is converted so preview + print get a real PDF; the .docx stays the
    // download. Best-effort — a conversion failure leaves pdfFileId null and the
    // caller falls back to the original (the English Drive posture).
    let pdfFileId: string | null = null;
    if (isDocxMime(file.mimetype)) {
      try {
        const pdf = await docxToPdf(file.buffer, originalName);
        const pdfDriveId = await uploadToDrive({
          name: `${Date.now()}_${originalName.replace(/\.[^.]+$/, "")}.pdf`,
          mime: "application/pdf",
          data: pdf,
          year: String(new Date().getFullYear()),
          subfolder: "teaching-notes",
        });
        const pdfStored = await StoredFile.create({
          kind: "teaching_note" as StoredFileKind,
          mime: "application/pdf",
          sizeBytes: pdf.byteLength,
          originalName: `${originalName.replace(/\.[^.]+$/, "")}.pdf`,
          driveFileId: pdfDriveId,
          uploadedBy: ctx.auth.userId,
        });
        pdfFileId = pdfStored._id.toString();
      } catch (convErr) {
        if (convErr instanceof DriveUnavailableError) throw convErr;
        console.warn("teaching-note DOCX→PDF conversion failed:", (convErr as Error)?.message);
      }
    }

    res.json({
      fileId: stored._id.toString(),
      pdfFileId,
      kind: "teaching_note",
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/comment — teacher attaches a file to a daily student comment (CM-2,
// prd-comments-meetings §5). tracker:write + the comment's section verified
// server-side; MIME image/pdf/video/audio ≤ 10 MB (chat parity, D-#108); Drive-first
// ⇒ 503 + nothing persisted (GP-J8). The comment must exist + not yet be delivered
// (a delivered comment is immutable, §3). The file binds to the comment via
// studentCommentId + is added to the comment's attachmentIds.
// ---------------------------------------------------------------------------

const parseCommentUpload: express.RequestHandler = (req, res, next) => {
  uploadComment.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: COMMENT_FILE_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/comment", parseCommentUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth) {
    res.status(403).json({ error: COMMENT_FILE_ERRORS_BN.forbidden });
    return;
  }

  const commentId = (req.body?.commentId ?? req.query.commentId) as string | undefined;
  if (!commentId) {
    res.status(400).json({ error: "commentId required" });
    return;
  }

  // Resolve the comment's author + delivery state, then gate: the comment AUTHOR or a
  // Principal/Office reviewer may attach, pre-delivery (mirrors editComment, D-#263/#264).
  let target: { sectionId: string; authorUserId: string; delivered: boolean };
  try {
    target = await loadCommentForUpload(commentId);
  } catch (e) {
    if (e instanceof ForbiddenError) {
      res.status(404).json({ error: e.message || COMMENT_FILE_ERRORS_BN.notFound });
      return;
    }
    throw e;
  }
  if (target.delivered) {
    res.status(409).json({ error: "একটি ডেলিভার হওয়া মন্তব্যে ফাইল সংযুক্ত করা যাবে না" });
    return;
  }
  // PM: own comment → student_comments:create + author; any → student_comments:review.
  const isAuthor = target.authorUserId === ctx.auth.userId && callerHasPermission(ctx.auth, "student_comments:create");
  const isReviewer = callerHasPermission(ctx.auth, "student_comments:review");
  if (!isAuthor && !isReviewer) {
    res.status(403).json({ error: COMMENT_FILE_ERRORS_BN.forbidden });
    return;
  }

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const validation = validateCommentUpload(file.mimetype, file.size);
  if (typeof validation === "string") {
    res.status(422).json({ error: validation });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (the GP-J8 posture).
    const driveFileId = await uploadToDrive({
      name: `${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: "comments",
    });
    const stored = await StoredFile.create({
      kind: validation.storedKind,
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth.userId,
      studentCommentId: commentId,
    });
    // Bind the file to the comment (the staff/guardian views read attachmentIds).
    await StudentComment.updateOne({ _id: commentId }, { $addToSet: { attachmentIds: stored._id } });
    res.json({
      fileId: stored._id.toString(),
      kind: validation.storedKind,
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/book — book-production artwork + editions (SB-2, D-#409/#417/#419)
// ---------------------------------------------------------------------------
// Multipart `file` + fields: bookId, lessonNo, slotId, stage (APPROVED|CROPPED|
// UPSCALED|COMPLIANT). Uploads to Drive under books/<BOOK_ID>/<stage>/ with
// appProperties naming the slot, persists StoredFile, then REGISTERS the artifact so
// the lineage chain updates — registering is what makes downstream stages stale, so
// it must happen on the same request that brought the bytes in, never as a follow-up
// a client could forget.

const uploadBook = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BOOK_PDF_BYTES },
});

const parseBookUpload: express.RequestHandler = (req, res, next) => {
  uploadBook.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: BOOK_FILE_ERRORS_BN.tooLargePdf });
      return;
    }
    next();
  });
};

filesRouter.post("/book", parseBookUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  // book_production:illustrate brings artwork in; book_production:assemble files a rendered
  // edition. Both land as a slot asset here (no separate edition kind), so either action passes.
  const mayUpload =
    !!ctx.auth &&
    (callerHasPermission(ctx.auth, "book_production:illustrate") || callerHasPermission(ctx.auth, "book_production:assemble"));
  if (!mayUpload) {
    res.status(403).json({ error: BOOK_FILE_ERRORS_BN.forbidden });
    return;
  }

  // BEFORE any Drive work. Without this, a caller on a host where the book plane is
  // not provisioned uploads the bytes successfully, writes a StoredFile row, and THEN
  // hangs forever on registerAsset against an unopened connection — leaving an orphan
  // file in Drive and a request that never answers. The GraphQL resolvers all check;
  // this route was the one surface that did not.
  if (!isBookDbReady()) {
    res.status(503).json({ error: "বই-প্রোডাকশন ডেটাবেস কনফিগার করা হয়নি" });
    return;
  }

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }

  const bookId = String(req.body?.bookId ?? "");
  const slotId = String(req.body?.slotId ?? "");
  const stageArg = String(req.body?.stage ?? "");
  const lessonNo = Number(req.body?.lessonNo);
  if (!bookId || !slotId || !Number.isFinite(lessonNo)) {
    res.status(400).json({ error: "bookId, lessonNo and slotId are required" });
    return;
  }
  if (!(ARTIFACT_STAGES as readonly string[]).includes(stageArg)) {
    res.status(400).json({ error: BOOK_FILE_ERRORS_BN.badStage });
    return;
  }
  const stage = stageArg as ArtifactStage;

  const isPdf = file.mimetype === "application/pdf";
  const rejection = validateBookUpload(file.mimetype, file.size, isPdf);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }

  try {
    // Drive FIRST — only a successful upload persists metadata (GP-J8).
    const driveFileId = await uploadToDrive({
      name: `${lessonNo}-${slotId}-${Date.now()}_${decodeUploadName(file.originalname)}`,
      mime: file.mimetype,
      data: file.buffer,
      year: String(new Date().getFullYear()),
      subfolder: bookDrivePath(bookId, stage),
      appProperties: { bookId, lessonNo: String(lessonNo), slotId, stage },
    });
    const stored = await StoredFile.create({
      kind: kindForStage(stage),
      mime: file.mimetype,
      sizeBytes: file.size,
      originalName: decodeUploadName(file.originalname),
      driveFileId, // server-internal — NOT in the response below
      uploadedBy: ctx.auth!.userId,
    });

    const asset = await registerAsset({
      bookId,
      lessonNo,
      slotId,
      stage,
      storedFileId: stored._id,
      uploadedBy: new MongoTypes.ObjectId(ctx.auth!.userId),
      source: stage === "APPROVED" ? "EXTERNAL_UPLOAD" : undefined,
      generatorTool: req.body?.generatorTool ? String(req.body.generatorTool) : undefined,
      generatorNote: req.body?.generatorNote ? String(req.body.generatorNote) : undefined,
      promptSha256: req.body?.promptSha256 ? String(req.body.promptSha256) : undefined,
    });

    res.json({
      fileId: stored._id.toString(),
      assetId: asset._id.toString(),
      kind: stored.kind,
      stage,
      slotId,
      lessonNo,
      mime: stored.mime,
      sizeBytes: stored.sizeBytes,
      originalName: stored.originalName,
    });
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDown });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/class-book — the Office uploads a class book PDF (D-#870). Multipart
// `file` + fields classLevel, title, sortOrder?. class_books:manage, PDF ≤ 60 MB.
// Answers as soon as the row exists: the pages render in the background (a 78-page
// book outlasts the proxy timeout) and the shelf shows PROCESSING → READY. The PDF is
// never stored — only its page images are.
// ---------------------------------------------------------------------------

const uploadClassBook = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CLASS_BOOK_MAX_PDF_BYTES + 1 },
});

const parseClassBookUpload: express.RequestHandler = (req, res, next) => {
  uploadClassBook.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: CLASS_BOOK_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/class-book", parseClassBookUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "class_books:manage")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateClassBookUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  const sortOrder = Number(req.body?.sortOrder ?? 0);
  try {
    const { book, done } = await startClassBookUpload({
      actorId: ctx.auth.userId,
      classLevel: Number(req.body?.classLevel),
      title: String(req.body?.title ?? ""),
      sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      sourceName: decodeUploadName(file.originalname),
      pdf: file.buffer,
    });
    done.catch((e) => console.warn("class book render crashed:", (e as Error)?.message));
    res.json({ bookId: book.id, status: book.status });
  } catch (e) {
    // A bare Error is a validation message for the person (class / title).
    if ((e as Error)?.constructor === Error) {
      res.status(422).json({ error: (e as Error).message });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/book-pdf — the Office uploads (or replaces) a school book's printed PDF (PB-1,
// D-#1661). Multipart `file` + fields bookCode, versionLabel?. class_books:manage, PDF <= 80 MB.
// Answers once the row exists; pages render in the background (PROCESSING -> READY). A
// re-upload keeps the chapter page ranges and the old pages serve until the swap.
// ---------------------------------------------------------------------------

const uploadBookPdf = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: BOOK_PDF_MAX_BYTES + 1 },
});

const parseBookPdfUpload: express.RequestHandler = (req, res, next) => {
  uploadBookPdf.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: BOOK_PDF_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/book-pdf", parseBookPdfUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "class_books:manage")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateBookPdfUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  try {
    const { pdf, done } = await startBookPdfUpload({
      actorId: ctx.auth.userId,
      bookCode: String(req.body?.bookCode ?? ""),
      versionLabel: req.body?.versionLabel ? String(req.body.versionLabel) : null,
      sourceName: decodeUploadName(file.originalname),
      pdf: file.buffer,
    });
    done.catch((e) => console.warn("book pdf render crashed:", (e as Error)?.message));
    res.json({ pdfId: pdf.id, status: pdf.status });
  } catch (e) {
    if (e instanceof BookPdfBusyError) {
      res.status(409).json({ error: e.message });
      return;
    }
    // A bare Error is a validation message for the person (unknown book).
    if ((e as Error)?.constructor === Error) {
      res.status(422).json({ error: (e as Error).message });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/reference-paper — another branch's past paper (D-#1030). Multipart `file`
// (the PDF the reader shows, required) + optional `source` (the original, usually .docx) +
// fields term, year, classLevel?, subject, title. exam_papers:manage_reference, ≤ 40 MB each.
// Answers once the row exists; pages render in the background (PROCESSING → READY).
// ---------------------------------------------------------------------------

const uploadReferencePaper = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: REFERENCE_PAPER_MAX_BYTES + 1 },
});

const parseReferencePaperUpload: express.RequestHandler = (req, res, next) => {
  uploadReferencePaper.fields([{ name: "file", maxCount: 1 }, { name: "source", maxCount: 1 }])(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: REFERENCE_PAPER_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

filesRouter.post("/reference-paper", parseReferencePaperUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "exam_papers:manage_reference")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const pdf = files.file?.[0];
  const source = files.source?.[0] ?? null;
  if (!pdf) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateReferenceUpload(pdf.mimetype, pdf.size, source?.mimetype ?? null, source?.size ?? null);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  const rawClass = req.body?.classLevel;
  try {
    const { paper, done } = await startReferencePaperUpload({
      actorId: ctx.auth.userId,
      term: String(req.body?.term ?? ""),
      year: Number(req.body?.year),
      classLevel: rawClass === undefined || rawClass === "" || rawClass === "null" ? null : Number(rawClass),
      subject: String(req.body?.subject ?? ""),
      title: String(req.body?.title ?? ""),
      pdf: pdf.buffer,
      pdfName: decodeUploadName(pdf.originalname),
      source: source ? { data: source.buffer, name: decodeUploadName(source.originalname), mime: source.mimetype } : null,
    });
    done.catch((e) => console.warn("reference paper render crashed:", (e as Error)?.message));
    res.json({ paperId: paper.id, status: paper.status });
  } catch (e) {
    if ((e as Error)?.constructor === Error) {
      res.status(422).json({ error: (e as Error).message });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// POST /files/ai-workspace — an AI Workspace knowledge file (W-1, docs/prd-ai-workspace.md §3).
// Multipart `file` + `projectId`; an editor of the project; ≤ 40 MB; md/txt/json/csv, docx,
// doc/odt/rtf, xlsx, pdf or a picture. Answers once the row exists (PROCESSING); the text is
// read in the background (OCR of a scan takes minutes) and the row turns READY / FAILED.
// ---------------------------------------------------------------------------

const uploadAiWorkspace = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: AI_FILE_MAX_BYTES + 1 },
});

const parseAiWorkspaceUpload: express.RequestHandler = (req, res, next) => {
  uploadAiWorkspace.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: `ফাইলটি ${AI_FILE_MAX_BYTES / 1024 / 1024} MB-এর বেশি বড়।` });
      return;
    }
    next();
  });
};

filesRouter.post("/ai-workspace", parseAiWorkspaceUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || (!callerHasPermission(ctx.auth, "ai_workspace:use") && !callerHasPermission(ctx.auth, "ai_workspace:admin"))) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  try {
    const { file: row, done } = await startAiProjectFileUpload(ctx.auth, {
      projectId: String(req.body?.projectId ?? ""),
      sessionId: req.body?.sessionId ? String(req.body.sessionId) : null,
      name: decodeUploadName(file.originalname),
      mime: file.mimetype,
      data: file.buffer,
    });
    done.catch((e) => console.warn("ai workspace read crashed:", (e as Error)?.message));
    res.json({ fileId: row.id, status: row.status });
  } catch (e) {
    if (e instanceof ForbiddenError) {
      res.status(403).json({ error: e.message || FILE_ERRORS_BN.forbidden });
      return;
    }
    if (e instanceof AiWorkspaceError) {
      res.status(422).json({ error: e.message });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// GET /files/ai-draft/:draftId/export?format=docx|pdf[&version=N] — an AI Workspace draft as a
// Word or PDF file (W-3, D-#1210). No AI call; LibreOffice renders the Markdown with the
// Bangla house font. Any member of the draft's project.
// ---------------------------------------------------------------------------

filesRouter.get("/ai-draft/:draftId/export", async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth) {
    res.status(401).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const format = req.query.format === "pdf" ? "pdf" : req.query.format === "docx" ? "docx" : null;
  if (!format) {
    res.status(400).json({ error: "format must be docx or pdf" });
    return;
  }
  const version = req.query.version ? Number(req.query.version) : null;
  try {
    const d = await draftForExport(ctx.auth, String(req.params.draftId), Number.isInteger(version) ? version : null);
    const data = await exportDraft({ ...d, format });
    res.setHeader("Content-Type", EXPORT_MIME[format]);
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(d.title)}.${format}"`);
    res.setHeader("Content-Length", data.byteLength);
    res.send(data);
  } catch (e) {
    if (e instanceof ForbiddenError) {
      res.status(403).json({ error: e.message || FILE_ERRORS_BN.forbidden });
      return;
    }
    if (e instanceof AiWorkspaceError) {
      res.status(404).json({ error: e.message });
      return;
    }
    console.warn("ai draft export failed:", (e as Error)?.message);
    res.status(503).json({ error: "ফাইল তৈরি করা যায়নি — সার্ভারে LibreOffice আছে কিনা দেখুন" });
  }
});

// ---------------------------------------------------------------------------
// POST /files/storybook — a storybook PDF (SB-1, D-#986). library:edit, PDF ≤ 60 MB.
// Fields: seriesId + optional seriesNo, titleBn, titleEn, previewPages ("3,4,16") → a new
// DRAFT book; or titleId (+ previewPages) → replace that book's cover / previews. Only the
// cover and up to 3 preview pages are rendered and kept — never the whole book. A 16-page
// storybook renders in seconds, so this answers when done (unlike class books).
// ---------------------------------------------------------------------------

const uploadStorybookPdf = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: STORYBOOK_MAX_PDF_BYTES + 1 },
});

const parseStorybookUpload: express.RequestHandler = (req, res, next) => {
  uploadStorybookPdf.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(422).json({ error: STORYBOOK_ERRORS_BN.tooLarge });
      return;
    }
    next();
  });
};

function parsePageList(raw: unknown): number[] | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  return String(raw)
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n));
}

filesRouter.post("/storybook", parseStorybookUpload, async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "library:edit")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "file field missing" });
    return;
  }
  const rejection = validateStorybookUpload(file.mimetype, file.size);
  if (rejection) {
    res.status(422).json({ error: rejection });
    return;
  }
  const previewPages = parsePageList(req.body?.previewPages);
  const sourceName = decodeUploadName(file.originalname);
  try {
    if (req.body?.titleId) {
      const title = await replaceStorybookPdf(String(req.body.titleId), file.buffer, previewPages, sourceName, ctx.auth.userId);
      res.json({ titleId: title._id.toString(), replaced: true });
      return;
    }
    const seriesNo = req.body?.seriesNo ? Number(req.body.seriesNo) : null;
    const title = await uploadStorybook({
      actorId: ctx.auth.userId,
      seriesId: String(req.body?.seriesId ?? ""),
      seriesNo: seriesNo !== null && Number.isFinite(seriesNo) ? seriesNo : null,
      titleBn: req.body?.titleBn ? String(req.body.titleBn) : null,
      titleEn: req.body?.titleEn ? String(req.body.titleEn) : null,
      sourceName,
      pdf: file.buffer,
      previewPages,
    });
    res.json({ titleId: title._id.toString(), seriesNo: title.seriesNo ?? null, titleEn: title.titleEn ?? null });
  } catch (e) {
    if (e instanceof LibraryError) {
      res.status(422).json({ error: e.message });
      return;
    }
    throw e;
  }
});

// ---------------------------------------------------------------------------
// GET /files/storybook-stickers?seriesId=… | ?codes=TRE-01-1,TRE-01-2 — the copy-code QR
// sticker sheet (SB-2, D-#985), A4, 24 a page, printed from the office PC. library:edit.
// Registered before /:id so the id route never sees "storybook-stickers".
// ---------------------------------------------------------------------------

filesRouter.get("/storybook-stickers", async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth || !callerHasPermission(ctx.auth, "library:edit")) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }
  const codes = typeof req.query.codes === "string" && req.query.codes.trim() ? req.query.codes.split(",") : null;
  const seriesId = typeof req.query.seriesId === "string" ? req.query.seriesId : null;
  try {
    const labels = await storyStickerCodes(seriesId, codes);
    const pdf = await storyStickerPdf(labels);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="storybook-stickers.pdf"`);
    res.send(pdf);
  } catch (e) {
    if (e instanceof LibraryError) {
      res.status(422).json({ error: e.message });
      return;
    }
    throw e;
  }
});

// Activity sheets (AS-1..): bank import, sheet add/replace, print runs — see activityFiles.ts.
registerActivityFileRoutes(filesRouter);
// Book lifecycle (docs/prd-book-lifecycle.md): imports, version files, scans, master/memo downloads.
registerBookLcFileRoutes(filesRouter);

// ---------------------------------------------------------------------------
// GET /files/:id — authz first, then stream from Drive (no redirect, ever)
// ---------------------------------------------------------------------------

filesRouter.get("/:id", async (req: Request, res: Response) => {
  const ctx = buildContext(req, res);
  if (!ctx.auth) {
    res.status(403).json({ error: FILE_ERRORS_BN.forbidden });
    return;
  }

  let file: IStoredFile | null = null;
  try {
    file = (await StoredFile.findById(req.params.id).lean()) as unknown as IStoredFile | null;
  } catch {
    file = null; // malformed id → 404 below
  }
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  try {
    // Dispatch the read gate by the file's OWN kind (not by how it's referenced),
    // so a chat message can never re-expose a homework file and vice-versa.
    if ((CHAT_STORED_FILE_KINDS as readonly string[]).includes(file.kind)) {
      await assertChatFileReadAccess(ctx, file);
    } else if ((COMMENT_STORED_FILE_KINDS as readonly string[]).includes(file.kind)) {
      await assertCommentFileReadAccess(ctx, file);
    } else if (file.kind === "classtest_question") {
      await assertClassTestFileReadAccess(ctx, file);
    } else if (file.kind === "classnote_attachment") {
      // Staff read under class_note:view. A GUARDIAN may read one too, but only an
      // attachment on a note for a group their own child sits in — the file carries no
      // back-reference, so the gate reverse-resolves the owning ClassNote.
      if (!callerHasPermission(ctx.auth, "class_note:view")) {
        await assertClassNoteFileReadAccess(ctx, file._id.toString());
      }
    } else if (file.kind === "review_voice_note") {
      // A review voice clip (VN-1, D-#1658): the reviewer who recorded it, and once the review is
      // submitted the plan author and the review managers - nobody else.
      await assertReviewVoiceFileReadAccess(ctx, file._id.toString());
    } else if (file.kind === "phonics_sound") {
      // A phonics sound recording: phonics:view holders only, never a guardian.
      await assertPhonicsFileReadAccess(ctx, file._id.toString());
    } else if (file.kind === "assignment_attachment") {
      await assertAssignmentFileReadAccess(ctx, file);
    } else if (file.kind === "winter_booklet_pdf") {
      // The printed winter booklet (D-#1620): the people who may open the booklet screen.
      await assertWinterBookletFileReadAccess(ctx, file);
    } else if (file.kind.startsWith("book_lc_")) {
      // Book lifecycle (§5.13): checked BEFORE the old `book_` prefix — its own gate
      // (book_lifecycle:view; print files to release; teacher readers per BL-2 rules).
      await assertBookLcFileReadAccess(ctx, file);
    } else if (file.kind.startsWith("book_")) {
      // Prefix rather than the exported kind list: a dozen suites mock this module,
      // and a dispatch that depends on a new named export breaks every one of them
      // the day it is added. The `book_` prefix is an invariant of the kind set and
      // is pinned by a test (supportBookFiles.test.ts) rather than assumed here.
      assertBookFileReadAccess(ctx, file);
    } else if (file.kind === "classtest_script") {
      // A scanned page of ONE student's script (CS-2/CS-3, D-#716): Office always;
      // the child's guardian once results + scripts are published; staff by scope.
      await assertClassTestScriptReadAccess(ctx, file);
    } else if (file.kind === "exam_script") {
      // A scanned page of a term-exam script (EF-3, D-#1692): the scan desk and exam readers; the
      // child's own guardian while the paper is shown (D-#1750).
      await assertExamScriptReadAccess(ctx, file);
    } else if (file.kind === "archive_photo") {
      // A bundle photo is operational staff metadata (AR-3): the class-test
      // screens' read audience — `archive:view` (P, T, O by default).
      if (!callerHasPermission(ctx.auth, "archive:view")) {
        throw new ForbiddenError(FILE_ERRORS_BN.forbidden);
      }
    } else if (file.kind === "english_drive") {
      await assertEnglishDriveFileReadAccess(ctx, file);
    } else if (file.kind === "teaching_note") {
      // Staff-only pedagogy material: the owning note's (class × subject) teaching
      // scope, resolved the same way the GraphQL read resolves it (TN-1, D-#521).
      await assertTeachingNoteFileReadAccess(ctx, file);
    } else if (file.kind === "class_book_page") {
      // A class book page (D-#870): the book's own read gate — staff by class_books:view,
      // a guardian only for a READY, visible book of their child's class.
      await assertClassBookFileReadAccess(ctx, file._id.toString());
    } else if (file.kind === "bookpdf_page") {
      // A printed-book page (PB-1, D-#1661): teachers only — plan-book read / class_books view|manage.
      await assertBookPdfFileReadAccess(ctx, file._id.toString());
    } else if (file.kind === "reference_paper_page" || file.kind === "reference_paper_source") {
      // Another branch's past paper (D-#1030): staff with exam_papers:view_reference /
      // manage_reference, and only for a file that belongs to a paper.
      await assertReferencePaperFileReadAccess(ctx, file._id.toString());
    } else if (file.kind === "ai_workspace_file") {
      // An AI Workspace knowledge file (W-1): members of its project (or ai_workspace:admin).
      await assertAiWorkspaceFileReadAccess(ctx.auth, file._id.toString());
    } else if (file.kind === "storybook_page") {
      // A storybook cover / preview (SB-1, D-#986): staff by library:view, a guardian only
      // for a published book of their child's age band.
      await assertStorybookFileReadAccess(ctx, file._id.toString());
    } else if (file.kind.startsWith("activity_")) {
      // Activity sheets (AS-1): bank PDFs to the bank manager only; sample pages to staff
      // and to a guardian whose child's class the published bank suits.
      await assertActivityFileReadAccess(ctx, file);
    } else if (file.kind === "print_upload") {
      // A print upload is readable by the teacher who sent it and by the Office/Principal
      // who has to print it (PQ-2, D-#281) — nobody else.
      const isUploader = file.uploadedBy?.toString() === ctx.auth.userId;
      if (!isUploader && !callerHasPermission(ctx.auth, "printing:view_all")) {
        throw new ForbiddenError(FILE_ERRORS_BN.forbidden);
      }
    } else {
      await assertFileReadAccess(ctx, file);
    }
  } catch (e) {
    if (e instanceof ForbiddenError) {
      res.status(403).json({ error: e.message || FILE_ERRORS_BN.forbidden });
      return;
    }
    throw e;
  }

  try {
    const data = await downloadFromDrive(file.driveFileId);
    let disposition = "inline";
    if (file.kind.startsWith("book_lc_")) {
      // Book lifecycle (§18): a content read is logged; the type is the server-derived one, never
      // rendered as a page (nosniff) and only PDF / raster images open inline.
      await recordBookLcFileRead(ctx, file);
      disposition = bookLcServeHeaders(file).disposition;
      res.setHeader("X-Content-Type-Options", "nosniff");
    }
    // A child's paper can be hidden again, so no browser or proxy may keep a copy.
    if (file.kind === "exam_script") res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", file.mime);
    res.setHeader(
      "Content-Disposition",
      `${disposition}; filename="${encodeURIComponent(file.originalName)}"`,
    );
    res.setHeader("Content-Length", data.byteLength);
    res.send(data);
  } catch (e) {
    if (e instanceof DriveUnavailableError) {
      res.status(503).json({ error: FILE_ERRORS_BN.driveDownRead });
      return;
    }
    throw e;
  }
});
