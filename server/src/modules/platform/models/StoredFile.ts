import { Schema, model, Document, Types } from "mongoose";

/**
 * StoredFile — metadata for an uploaded file (GP-A, D-#70): the app's FIRST
 * file capability. The bytes live in the school's Google Drive (the LIVE
 * store, D-#70 ruling); this row is the server-side handle.
 *
 * SECURITY (prd-guardian-portal §5): `driveFileId` is SERVER-INTERNAL. It is
 * never exposed in any GraphQL type or HTTP response — clients only ever see
 * this document's Mongo `_id` and stream bytes through `GET /files/:id`
 * (server-in-the-middle; no Drive URL or redirect ever reaches a client).
 *
 * Identity plane (an answer file is child PII, ADR-005): no corpus path, no
 * public URL, default-deny access via the per-kind read gate.
 *
 * GENERALIZED for chat attachments (M-4, prd-messaging §5): rather than a twin
 * `Attachment` model + storage path (the PRD §9 VM-disk proposal), chat
 * attachments REUSE this Drive-backed store — new `chat_*` kinds + an optional
 * `conversationId` (chat files only). The GP-A §9 reason for VM-disk (Atlas
 * GridFS can't hold 10 MB video) is moot: Drive already holds the bytes. The
 * `GET /files/:id` route dispatches the read gate by kind (hw → HomeworkFile,
 * chat → ChatFile membership, classtest → ClassTestFile Office/requesting-teacher).
 *
 * EXTENDED for class-test uploaded papers (CT-1, prd-tracker-class-test §5.2):
 * the same Drive-backed store gains a `classtest_question` kind (the M-4 pattern)
 * under the `SCD-Hub-Files/<year>/classtest/` subfolder — no twin store/route.
 */
export type StoredFileKind =
  | "hw_question"
  | "hw_answer"
  | "chat_image"
  | "chat_pdf"
  | "chat_video"
  | "chat_audio"
  | "classtest_question"
  | "comment_image"
  | "comment_pdf"
  | "comment_video"
  | "comment_audio"
  | "classnote_attachment"
  /** A document a teacher sent to the Office for printing (PQ-2, D-#281). */
  | "print_upload"
  /** An assignment sheet/instruction file attached at the delivery pass (D-#298). */
  | "assignment_attachment"
  /** A PDF/DOCX English Drive document uploaded as a binary (owner 2026-07-25). */
  | "english_drive"
  /** A PDF/DOCX teacher-facing pedagogy note (TN-1, prd-teaching-notes). Read-gated by
   *  the owning note's (class × subject) teaching scope — staff only, no guardian path. */
  | "teaching_note"
  /** Book production (SB-2, D-#409/#419). The four stages of a slot's image chain
   *  plus the rendered editions. `raw` is what the illustrator brought in from
   *  ChatGPT/Gemini or the in-app API; `compliant` is what book.json names. */
  | "book_image_raw"
  | "book_image_approved"
  | "book_image_compliant"
  | "book_pdf"
  /** A photo of an archived answer-script bundle / cover sheet (AR-3,
   *  prd-script-archive §5). Staff-read via tracker:read or roster:manage. */
  | "archive_photo"
  /** One scanned page of a student's class-test script (CS-2, docs/prd-ct-scripts.md
   *  §6, D-#716). Staff-read via tracker:read / roster:manage; a guardian reads only
   *  their own child's page, only once the results AND the scripts are published. */
  | "classtest_script"
  /** One scanned page of a student's term-exam answer script (EF-3, D-#1692). Read by the scan desk
   *  (class_test_script:scan) and exam readers (exam_results:view); NEVER a guardian. */
  | "exam_script"
  /** One page image of a class book (D-#870, docs/prd-class-books.md). The book PDF is
   *  rendered to JPEG pages at upload and is never stored or served; readers get pages.
   *  Staff read via class_books:view/manage; a guardian only for their own child's class. */
  | "class_book_page"
  /** One page image of a school book's printed PDF (PB-1, D-#1661). Teachers read
   *  (lesson_plans:read_book / class_books:view); never a guardian. */
  | "bookpdf_page"
  /** A storybook cover / preview page (SB-1, D-#986, docs/prd-storybook-reading.md). Only
   *  the cover and up to 3 preview pages of a book are kept — never the whole book. Staff
   *  read via library:view; a guardian only for a published book of their child's age band. */
  | "storybook_page"
  /** Activity sheets (AS-1, D-#988): a bank's sheet PDF / answer PDF (server-only — pages are copied
   *  out at print time, never served whole) and a rendered sample / answer page. */
  | "activity_bank_pdf"
  | "activity_answer_pdf"
  | "activity_page"
  /** Another branch's past paper (D-#1030, docs/prd-exam-paper-bank.md §4): a rendered page and the
   *  original upload (docx/pdf). Staff read via exam_papers:view_reference / manage_reference. */
  | "reference_paper_page"
  | "reference_paper_source"
  /** An AI Workspace knowledge file (W-1, docs/prd-ai-workspace.md): the original its text was
   *  read from. Read-gated by project membership (or ai_workspace:admin). */
  | "ai_workspace_file"
  /** Book lifecycle (docs/prd-book-lifecycle.md §5.13, D-#1592). Read-gated by
   *  `assertBookLcFileReadAccess` (book_lifecycle:view; a released Teacher edition also to
   *  the book's scoped teachers; a teacher's own report photo to its reporter). */
  | "book_lc_master"
  | "book_lc_edition"
  | "book_lc_media"
  | "book_lc_packet"
  | "book_lc_feedback"
  | "book_lc_print"
  | "book_lc_history"
  /** The printed PDF of a winter-holiday booklet (D-#1620). Read-gated by winter_task:review | manage. */
  | "winter_booklet_pdf"
  /** One recorded voice clip on a review round (VN-1, D-#1658). Read-gated by
   *  `assertReviewVoiceFileReadAccess`: the reviewer, the plan author, the review managers. */
  | "review_voice_note"
  /** One phonics sound recording (owner 24 Dec 2026). Read-gated by `assertPhonicsFileReadAccess`:
   *  phonics:view, never a guardian. */
  | "phonics_sound";

export const STORED_FILE_KINDS: readonly StoredFileKind[] = [
  "hw_question",
  "hw_answer",
  "chat_image",
  "chat_pdf",
  "chat_video",
  "chat_audio",
  "classtest_question",
  "comment_image",
  "comment_pdf",
  "comment_video",
  "comment_audio",
  "classnote_attachment",
  "print_upload",
  "assignment_attachment",
  "english_drive",
  "teaching_note",
  "book_image_raw",
  "book_image_approved",
  "book_image_compliant",
  "book_pdf",
  "archive_photo",
  "classtest_script",
  "exam_script",
  "class_book_page",
  "bookpdf_page",
  "storybook_page",
  "activity_bank_pdf",
  "activity_answer_pdf",
  "activity_page",
  "reference_paper_page",
  "reference_paper_source",
  "ai_workspace_file",
  "book_lc_master",
  "book_lc_edition",
  "book_lc_media",
  "book_lc_packet",
  "book_lc_feedback",
  "book_lc_print",
  "book_lc_history",
  "winter_booklet_pdf",
  "review_voice_note",
  "phonics_sound",
];


/** The chat-attachment subset (M-4) — the read gate routes these to chat. */
export const CHAT_STORED_FILE_KINDS: readonly StoredFileKind[] = [
  "chat_image",
  "chat_pdf",
  "chat_video",
  "chat_audio",
];

/** The student-comment attachment subset (CM-2) — the read gate routes these to
 *  the comment file gate (author OR the child's guardian for a DELIVERED comment). */
/** The book-production subset (SB-2) — the read gate routes these to the book plane. */
/** The book-lifecycle kinds (§5.13). Checked BEFORE the `book_` prefix dispatch in GET /files/:id. */
export const BOOK_LC_STORED_FILE_KINDS: readonly StoredFileKind[] = [
  "book_lc_master",
  "book_lc_edition",
  "book_lc_media",
  "book_lc_packet",
  "book_lc_feedback",
  "book_lc_print",
  "book_lc_history",
];

/** Every kind starting with `book_` (the prefix invariant pinned by supportBookFiles.test.ts). The
 *  lifecycle `book_lc_*` kinds are dispatched to their own gate BEFORE the old prefix branch. */
export const BOOK_STORED_FILE_KINDS: readonly StoredFileKind[] = [
  "book_image_raw",
  "book_image_approved",
  "book_image_compliant",
  "book_pdf",
  ...BOOK_LC_STORED_FILE_KINDS,
];

export const COMMENT_STORED_FILE_KINDS: readonly StoredFileKind[] = [
  "comment_image",
  "comment_pdf",
  "comment_video",
  "comment_audio",
];

export interface IStoredFile extends Document {
  _id: Types.ObjectId;
  kind: StoredFileKind;
  mime: string;
  sizeBytes: number;
  originalName: string;
  /** Google Drive file id — SERVER-INTERNAL, never serialized to a client. */
  driveFileId: string;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
  /** Chat attachments only (M-4): the conversation the file was uploaded for —
   *  bound at upload (membership-gated) + matched at sendMessage. Unset for hw. */
  conversationId?: Types.ObjectId;
  /** Student-comment attachments only (CM-2): the comment the file is bound to —
   *  set at recordComment time so the read gate can resolve the child + delivery. */
  studentCommentId?: Types.ObjectId;
}

const StoredFileSchema = new Schema<IStoredFile>(
  {
    kind: { type: String, enum: STORED_FILE_KINDS, required: true },
    mime: { type: String, required: true },
    sizeBytes: { type: Number, required: true, min: 1 },
    originalName: { type: String, required: true, trim: true },
    driveFileId: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    uploadedAt: { type: Date, required: true, default: () => new Date() },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation" },
    studentCommentId: { type: Schema.Types.ObjectId, ref: "StudentComment" },
  },
  { timestamps: false, versionKey: false },
);

export const StoredFile = model<IStoredFile>("StoredFile", StoredFileSchema);
