import { Types } from "mongoose";
import { callerHasPermission, type Permission } from "@scd/shared";
import type { AuthPayload } from "../../../context";
import { ForbiddenError } from "../../../middleware/authz";
import { StaffCourseChapter } from "../models/StaffCourseChapter";
import { StaffCourseNote } from "../models/StaffCourseNote";
import { StaffCourseProgress } from "../models/StaffCourseProgress";
import { writeAudit } from "../../platform/services/AuditService";

const PHONICS_COURSE_VIEW: Permission = "phonics_course:view";

/** A user-facing error (bad input, missing chapter) — not a permission failure. */
export class StaffCourseError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "StaffCourseError";
  }
}

// The resolver gate (authScopes hasPermission) checks this too; the service checks again so a
// non-GraphQL caller (script, test, future REST) can never read the private course.
function requirePhonicsView(auth: AuthPayload): void {
  if (!auth || !auth.userId) throw new ForbiddenError("Unauthenticated");
  if (!callerHasPermission(auth, PHONICS_COURSE_VIEW)) throw new ForbiddenError("ফোনিক্স কোর্স দেখার অনুমতি নেই");
}

function requirePrincipal(auth: AuthPayload): void {
  if (!auth || auth.role !== "PRINCIPAL") {
    throw new ForbiddenError("Principal only");
  }
}

export interface ChapterListItem {
  key: string;
  order: number;
  titleEn: string;
  titleBn: string;
  brief: string[];
  briefBn: string[];
  readAt?: Date;
  quizScore?: number;
  quizTotal?: number;
}

export interface ChapterFull {
  key: string;
  order: number;
  titleEn: string;
  titleBn: string;
  brief: string[];
  briefBn: string[];
  sections: Array<{
    heading: string;
    blocks: Array<{
      p?: string;
      list?: string[];
      check?: string[];
      tableHead?: string[];
      tableRows?: string[][];
    }>;
  }>;
  watch: Array<{
    label: string;
    code: string;
    youtubeUrl: string;
    driveUrl: string;
    from: string;
    to: string;
    notice?: string;
  }>;
  quiz: Array<{
    q: string;
    options: string[];
    // answer and why are intentionally omitted
  }>;
  openQuestions: string[];
  readAt?: Date;
  quizScore?: number;
  quizTotal?: number;
}

export interface QuizResult {
  score: number;
  total: number;
  results: Array<{ correct: boolean; answer: number; why: string }>;
}

export interface OverviewUserProgress {
  userId: string;
  name: string;
  chapters: Array<{
    chapterKey: string;
    readAt?: Date;
    quizScore?: number;
    quizTotal?: number;
    note?: string;
  }>;
}

export async function listChapters(auth: AuthPayload): Promise<ChapterListItem[]> {
  requirePhonicsView(auth);
  const chapters = await StaffCourseChapter.find({ course: "PHONICS" })
    .select("key order titleEn titleBn brief briefBn")
    .sort({ order: 1 })
    .lean();

  const userId = new Types.ObjectId(auth.userId);
  const progress = await StaffCourseProgress.find({
    course: "PHONICS",
    userId,
  }).lean();

  const progressMap = new Map(
    progress.map((p) => [p.chapterKey, { readAt: p.readAt, quizScore: p.quizScore, quizTotal: p.quizTotal }]),
  );

  return chapters.map((c) => ({
    key: c.key,
    order: c.order,
    titleEn: c.titleEn,
    titleBn: c.titleBn,
    brief: c.brief,
    briefBn: c.briefBn,
    ...progressMap.get(c.key),
  }));
}

export async function getChapter(auth: AuthPayload, key: string): Promise<ChapterFull | null> {
  requirePhonicsView(auth);
  const chapter = await StaffCourseChapter.findOne({ course: "PHONICS", key }).lean();
  if (!chapter) return null;

  const userId = new Types.ObjectId(auth.userId);
  const progress = await StaffCourseProgress.findOne({
    course: "PHONICS",
    chapterKey: key,
    userId,
  }).lean();

  // Return quiz WITHOUT answer and why fields
  const quizForClient = chapter.quiz.map(({ q, options }) => ({ q, options }));

  return {
    key: chapter.key,
    order: chapter.order,
    titleEn: chapter.titleEn,
    titleBn: chapter.titleBn,
    brief: chapter.brief,
    briefBn: chapter.briefBn,
    sections: chapter.sections,
    watch: chapter.watch,
    quiz: quizForClient,
    openQuestions: chapter.openQuestions,
    readAt: progress?.readAt,
    quizScore: progress?.quizScore,
    quizTotal: progress?.quizTotal,
  };
}

export async function saveNote(auth: AuthPayload, key: string, text: string): Promise<void> {
  requirePhonicsView(auth);
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 2000) {
    throw new StaffCourseError("মন্তব্য ১ থেকে ২০০০ অক্ষরের মধ্যে হতে হবে");
  }

  const userId = new Types.ObjectId(auth.userId);
  await StaffCourseNote.findOneAndUpdate(
    { course: "PHONICS", chapterKey: key, userId },
    { text: trimmed },
    { upsert: true, new: true },
  );

  await writeAudit({
    eventKind: "STAFF_COURSE_NOTE",
    actorId: userId,
    actorRole: auth.role,
    targetId: key,
    targetKind: "StaffCourseChapter",
    meta: { course: "PHONICS", chapterKey: key, textLength: trimmed.length },
  });
}

export async function markRead(auth: AuthPayload, key: string): Promise<void> {
  requirePhonicsView(auth);
  const userId = new Types.ObjectId(auth.userId);
  await StaffCourseProgress.findOneAndUpdate(
    { course: "PHONICS", chapterKey: key, userId },
    { $set: { readAt: new Date() } },
    { upsert: true },
  );
}

export async function submitQuiz(auth: AuthPayload, key: string, answers: number[]): Promise<QuizResult> {
  requirePhonicsView(auth);
  const chapter = await StaffCourseChapter.findOne({ course: "PHONICS", key }).lean();
  if (!chapter) throw new StaffCourseError("অধ্যায়টি পাওয়া যায়নি");

  const quiz = chapter.quiz;
  if (!quiz.length) throw new StaffCourseError("এই অধ্যায়ে যাচাই নেই");

  const results = quiz.map((q, i) => {
    const userAnswer = answers[i] ?? -1;
    const correct = userAnswer === q.answer;
    return { correct, answer: q.answer, why: q.why };
  });

  const score = results.filter((r) => r.correct).length;
  const total = quiz.length;

  const userId = new Types.ObjectId(auth.userId);
  await StaffCourseProgress.findOneAndUpdate(
    { course: "PHONICS", chapterKey: key, userId },
    { $set: { quizScore: score, quizTotal: total } },
    { upsert: true },
  );

  return { score, total, results };
}

export async function overview(auth: AuthPayload): Promise<OverviewUserProgress[]> {
  requirePhonicsView(auth);
  requirePrincipal(auth);

  // Get all users who have progress or notes
  const [progressRows, noteRows, users] = await Promise.all([
    StaffCourseProgress.find({ course: "PHONICS" }).lean(),
    StaffCourseNote.find({ course: "PHONICS" }).lean(),
    // We need user names — import User model dynamically to avoid circular deps
    (async () => {
      const { User } = await import("../../foundation/models/User");
      return User.find({ active: true }).select("name").lean();
    })(),
  ]);

  const userMap = new Map(users.map((u) => [u._id.toString(), u.name]));
  const progressByUser = new Map<string, Map<string, { readAt?: Date; quizScore?: number; quizTotal?: number }>>();
  for (const p of progressRows) {
    const uid = p.userId.toString();
    if (!progressByUser.has(uid)) progressByUser.set(uid, new Map());
    progressByUser.get(uid)!.set(p.chapterKey, { readAt: p.readAt, quizScore: p.quizScore, quizTotal: p.quizTotal });
  }
  const notesByUser = new Map<string, Map<string, string>>();
  for (const n of noteRows) {
    const uid = n.userId.toString();
    if (!notesByUser.has(uid)) notesByUser.set(uid, new Map());
    notesByUser.get(uid)!.set(n.chapterKey, n.text);
  }

  const allUserIds = new Set([...progressByUser.keys(), ...notesByUser.keys()]);
  const chapters = await StaffCourseChapter.find({ course: "PHONICS" })
    .select("key")
    .sort({ order: 1 })
    .lean();
  const chapterKeys = chapters.map((c) => c.key);

  return Array.from(allUserIds).map((userId) => {
    const progMap = progressByUser.get(userId) ?? new Map();
    const noteMap = notesByUser.get(userId) ?? new Map();
    return {
      userId,
      name: userMap.get(userId) ?? "Unknown",
      chapters: chapterKeys.map((ck) => ({
        chapterKey: ck,
        readAt: progMap.get(ck)?.readAt,
        quizScore: progMap.get(ck)?.quizScore,
        quizTotal: progMap.get(ck)?.quizTotal,
        note: noteMap.get(ck),
      })),
    };
  });
}