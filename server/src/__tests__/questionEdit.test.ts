/**
 * Question corrections (QR-8, D-#548) — edit in place, retire softly, log who did what.
 *
 * The bank had no write path at all, so a reviewer's condition ("the answer should be
 * বের হওয়া") had nobody who could act on it. These pin the three things that make the new
 * write path safe: the payload stays VALID, a retire is SOFT, and every real change is
 * logged with its before and after.
 */
import mongoose from "mongoose";

const mockFindById = jest.fn();
jest.mock("../modules/content/models/ContentArtifact", () => ({
  ContentArtifact: { findById: (id: unknown) => mockFindById(id) },
}));

const mockRoundFind = jest.fn().mockReturnValue({ lean: async () => [] });
const mockRoundUpdateOne = jest.fn().mockResolvedValue({});
const mockRoundCount = jest.fn().mockResolvedValue(0);
jest.mock("../modules/content/models/ReviewAssignment", () => ({
  ReviewAssignment: {
    find: (f: unknown) => mockRoundFind(f),
    updateOne: (f: unknown, u: unknown) => mockRoundUpdateOne(f, u),
    countDocuments: (f: unknown) => mockRoundCount(f),
  },
}));

const mockWriteAudit = jest.fn().mockResolvedValue(undefined);
jest.mock("../modules/platform/services/AuditService", () => ({
  writeAudit: (p: unknown) => mockWriteAudit(p),
  writeAuditMany: jest.fn().mockResolvedValue(undefined),
}));

import {
  updateQuestionContent,
  retireQuestion,
  restoreQuestion,
  type QuestionPatch,
} from "../modules/questions/services/QuestionEditService";
import { ReviewError } from "../modules/content/services/ReviewService";

const ARTIFACT_ID = new mongoose.Types.ObjectId();
const ACTOR = new mongoose.Types.ObjectId().toString();

/** A mongoose-ish document: `.set()` mutates, `.toObject()` reads back, `.save()` records. */
function questionDoc(payload: Record<string, unknown>, over: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    _id: ARTIFACT_ID,
    docType: "question",
    subject: "BAN",
    classLevel: 5,
    reviewStatus: "gold",
    retiredAt: null,
    envelopeJson: { payload },
    ...over,
  };
  const doc = {
    ...state,
    set: (k: string, v: unknown) => {
      state[k] = v;
    },
    markModified: jest.fn(),
    save: jest.fn().mockResolvedValue(undefined),
    toObject: () => ({ ...state }),
    _state: state,
  };
  return doc;
}

const MCQ = {
  qid: "QP-BAN-C5-U23-Q05075",
  question_text: "'ছানা' শব্দের অর্থ কোনটি?",
  question_type: "mcq",
  marks: 1,
  options: [
    { option_id: "ক", text: "পাখির ডিম", is_correct: false },
    { option_id: "খ", text: "পাখির বাসা", is_correct: false },
    { option_id: "গ", text: "পাখির বাচ্চা", is_correct: true },
  ],
};

const SHORT = {
  qid: "QP-BAN-C5-U23-Q61015",
  question_text: "'ঢোকা' শব্দের বিপরীত শব্দ লেখো।",
  question_type: "short_answer",
  marks: 1,
  answer_key: { accepted: ["বেরোনো"] },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRoundFind.mockReturnValue({ lean: async () => [] });
});

describe("updateQuestionContent", () => {
  test("acts on the reviewer's condition: the accepted answer is corrected and logged", async () => {
    // The live case. Tasmiah approved with the condition "বের হওয়া বা বাহির হওয়া" against a
    // key that said only "বেরোনো"; until now nobody could change it.
    const doc = questionDoc({ ...SHORT });
    mockFindById.mockResolvedValue(doc);

    const res = await updateQuestionContent({
      artifactId: ARTIFACT_ID.toString(),
      patch: { answerAccepted: ["বের হওয়া", "বাহির হওয়া"] },
      actorId: ACTOR,
      actorRole: "PRINCIPAL",
    });

    expect(res.changedFields).toEqual(["answer_key"]);
    const saved = (doc._state.envelopeJson as { payload: Record<string, unknown> }).payload;
    expect(saved.answer_key).toEqual({ accepted: ["বের হওয়া", "বাহির হওয়া"] });
    // Untouched fields survive the round trip — a patch is not a replace.
    expect(saved.question_text).toBe(SHORT.question_text);
    expect(saved.qid).toBe(SHORT.qid);

    const audit = mockWriteAudit.mock.calls[0][0];
    expect(audit.eventKind).toBe("QUESTION_EDITED");
    expect(audit.actorId).toBe(ACTOR);
    expect(audit.meta.changed).toEqual(["answer_key"]);
    expect(audit.meta.before.answer_key).toEqual({ accepted: ["বেরোনো"] });
    expect(audit.meta.after.answer_key).toEqual({ accepted: ["বের হওয়া", "বাহির হওয়া"] });
    // The question was already on the shelf, so this edit may have changed a printed paper.
    expect(audit.meta.wasPublished).toBe(true);
  });

  test("a no-op save writes NOTHING — no document, no audit row", async () => {
    // A log that fires on a save that changed nothing teaches people to stop reading it.
    const doc = questionDoc({ ...SHORT });
    mockFindById.mockResolvedValue(doc);

    const res = await updateQuestionContent({
      artifactId: ARTIFACT_ID.toString(),
      patch: { questionText: SHORT.question_text, marks: 1 },
      actorId: ACTOR,
    });

    expect(res.changedFields).toEqual([]);
    expect(doc.save).not.toHaveBeenCalled();
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  test("an MCQ must end with exactly one correct option", async () => {
    const doc = questionDoc({ ...MCQ });
    mockFindById.mockResolvedValue(doc);
    const opts = (correct: boolean[]) =>
      correct.map((c, i) => ({ text: `option ${i}`, isCorrect: c }));

    await expect(
      updateQuestionContent({
        artifactId: ARTIFACT_ID.toString(),
        patch: { options: opts([false, false, false]) },
        actorId: ACTOR,
      }),
    ).rejects.toThrow(/exactly one option correct/i);

    await expect(
      updateQuestionContent({
        artifactId: ARTIFACT_ID.toString(),
        patch: { options: opts([true, true, false]) },
        actorId: ACTOR,
      }),
    ).rejects.toThrow(/exactly one option correct/i);

    expect(doc.save).not.toHaveBeenCalled();
  });

  test("options are refused on a question that has none", async () => {
    // The payload is a LOCKED closed schema — a correction must leave it valid, not just
    // different, so an mcq-shaped edit cannot be applied to a short answer.
    mockFindById.mockResolvedValue(questionDoc({ ...SHORT }));
    await expect(
      updateQuestionContent({
        artifactId: ARTIFACT_ID.toString(),
        patch: { options: [{ text: "a", isCorrect: true }, { text: "b", isCorrect: false }] },
        actorId: ACTOR,
      }),
    ).rejects.toThrow(/belong to an mcq/i);
  });

  test("empty text, empty options and non-positive marks are all refused", async () => {
    mockFindById.mockResolvedValue(questionDoc({ ...MCQ }));
    for (const patch of [
      { questionText: "   " },
      { marks: 0 },
      { marks: -2 },
      { options: [{ text: "only one", isCorrect: true }] },
      { options: [{ text: " ", isCorrect: true }, { text: "b", isCorrect: false }] },
    ]) {
      await expect(
        updateQuestionContent({ artifactId: ARTIFACT_ID.toString(), patch, actorId: ACTOR }),
      ).rejects.toBeInstanceOf(ReviewError);
    }
  });

  test("editing an MCQ keeps each option's existing letter", async () => {
    const doc = questionDoc({ ...MCQ });
    mockFindById.mockResolvedValue(doc);
    await updateQuestionContent({
      artifactId: ARTIFACT_ID.toString(),
      patch: {
        options: [
          { optionId: "ক", text: "পাখির ডিম", isCorrect: false },
          { optionId: "খ", text: "পাখির বাসা", isCorrect: true },
          { optionId: "গ", text: "পাখির বাচ্চা", isCorrect: false },
        ],
      },
      actorId: ACTOR,
    });
    const saved = (doc._state.envelopeJson as { payload: { options: { option_id: string }[] } })
      .payload.options;
    expect(saved.map((o) => o.option_id)).toEqual(["ক", "খ", "গ"]);
  });

  test("a non-question artifact is refused", async () => {
    mockFindById.mockResolvedValue(questionDoc({ ...SHORT }, { docType: "session_plan" }));
    await expect(
      updateQuestionContent({
        artifactId: ARTIFACT_ID.toString(),
        patch: { questionText: "x" },
        actorId: ACTOR,
      }),
    ).rejects.toThrow(/Only questions can be edited/i);
  });
});

describe("updateQuestionContent keeps what the edit form does not send (todo 1029)", () => {
  type Opt = { option_id: string; text: string; is_correct: boolean; why_wrong?: string };
  const EXPLAINED = {
    ...MCQ,
    options: [
      { option_id: "ক", text: "পাখির ডিম", why_wrong: "ডিম থেকে ছানা হয়", is_correct: false },
      { option_id: "খ", text: "পাখির বাসা", why_wrong: "বাসা থাকার জায়গা", is_correct: false },
      { option_id: "গ", text: "পাখির বাচ্চা", is_correct: true },
      { option_id: "ঘ", text: "পাখির পালক", why_wrong: "পালক শরীরের অংশ", is_correct: false },
    ],
  };
  /** What the app sends for each option: letter, text, correct — never the explanation. */
  const sent = EXPLAINED.options.map((o) => ({
    optionId: o.option_id as string | null,
    text: o.text,
    isCorrect: o.is_correct,
  }));

  async function save(payload: Record<string, unknown>, patch: QuestionPatch) {
    const doc = questionDoc(payload);
    mockFindById.mockResolvedValue(doc);
    const res = await updateQuestionContent({
      artifactId: ARTIFACT_ID.toString(),
      patch,
      actorId: ACTOR,
    });
    const saved = (doc._state.envelopeJson as { payload: Record<string, unknown> }).payload;
    return { res, doc, saved, options: saved.options as Opt[] };
  }
  const whys = (options: Opt[]) => options.map((o) => o.why_wrong);
  const [WHY_KA, WHY_KHA, , WHY_GHA] = whys(EXPLAINED.options);

  test("changing only the question text leaves the options untouched", async () => {
    // The app re-sends every option on any MCQ save, so this wiped the explanations too.
    const { res, options } = await save(EXPLAINED, { questionText: "নতুন প্রশ্ন?", options: sent });
    expect(res.changedFields).toEqual(["question_text"]);
    expect(options).toEqual(EXPLAINED.options);
  });

  test("re-saving unchanged options is a no-op", async () => {
    const { res, doc } = await save(EXPLAINED, { options: sent });
    expect(res.changedFields).toEqual([]);
    expect(doc.save).not.toHaveBeenCalled();
  });

  test("changing an option's text keeps its explanation", async () => {
    const { options } = await save(EXPLAINED, {
      options: sent.map((o, i) => (i === 1 ? { ...o, text: "পাখির নীড়" } : o)),
    });
    expect(options[1]).toEqual({
      option_id: "খ",
      text: "পাখির নীড়",
      is_correct: false,
      why_wrong: WHY_KHA,
    });
    expect(whys(options)).toEqual(whys(EXPLAINED.options));
  });

  test("changing which option is correct keeps every explanation", async () => {
    const { options } = await save(EXPLAINED, {
      options: sent.map((o, i) => ({ ...o, isCorrect: i === 0 })),
    });
    expect(options.map((o) => o.is_correct)).toEqual([true, false, false, false]);
    expect(whys(options)).toEqual(whys(EXPLAINED.options));
  });

  test("a reordered option takes its explanation along with its letter", async () => {
    const { options } = await save(EXPLAINED, { options: [sent[3], sent[2], sent[0], sent[1]] });
    expect(options.map((o) => o.option_id)).toEqual(["ঘ", "গ", "ক", "খ"]);
    expect(whys(options)).toEqual([WHY_GHA, undefined, WHY_KA, WHY_KHA]);
  });

  test("a reorder made by swapping the texts under fixed letters moves the explanations", async () => {
    // The form has no move button, so typing the texts into each other's boxes is the reorder.
    const { options } = await save(EXPLAINED, {
      options: [{ ...sent[0], text: sent[1].text }, { ...sent[1], text: sent[0].text }, sent[2], sent[3]],
    });
    expect(options.map((o) => o.option_id)).toEqual(["ক", "খ", "গ", "ঘ"]);
    expect(whys(options)).toEqual([WHY_KHA, WHY_KA, undefined, WHY_GHA]);
  });

  test("swapped texts retyped in the other Unicode form still take their explanations", async () => {
    // য়/ড় can be one character or letter + nukta, depending on the keyboard.
    const single = ["\u09AA\u09BE\u09DF\u09BE", "\u09AC\u09BE\u09DC\u09BF"];
    const withNukta = ["\u09AA\u09BE\u09AF\u09BC\u09BE", "\u09AC\u09BE\u09A1\u09BC\u09BF"];
    for (const [from, to] of [[single, withNukta], [withNukta, single]]) {
      const payload = {
        ...EXPLAINED,
        options: EXPLAINED.options.map((o, i) => (i < 2 ? { ...o, text: from[i] } : o)),
      };
      const { options } = await save(payload, {
        options: [{ ...sent[0], text: to[1] }, { ...sent[1], text: to[0] }, sent[2], sent[3]],
      });
      expect(whys(options)).toEqual([WHY_KHA, WHY_KA, undefined, WHY_GHA]);
      // Only the comparison is normalised; the text is stored as sent.
      expect(options.slice(0, 2).map((o) => o.text)).toEqual([to[1], to[0]]);
    }
  });

  test("a deleted option's explanation goes with it, also when the rest are re-lettered", async () => {
    const { options } = await save(EXPLAINED, {
      options: [sent[0], { ...sent[2], optionId: "খ" }, { ...sent[3], optionId: "গ" }],
    });
    expect(whys(options)).toEqual([WHY_KA, undefined, WHY_GHA]);
  });

  test("a new option starts without an explanation, even in a deleted option's place", async () => {
    const { options } = await save(EXPLAINED, {
      options: [sent[0], { optionId: null, text: "পাখির ঠোঁট", isCorrect: false }, sent[2], sent[3]],
    });
    expect(options[1]).not.toHaveProperty("why_wrong");
    expect(whys(options)).toEqual([WHY_KA, undefined, undefined, WHY_GHA]);
  });

  test("options sent without letters keep the explanations of unchanged texts", async () => {
    const { options } = await save(EXPLAINED, { options: sent.map((o) => ({ ...o, optionId: null })) });
    expect(whys(options)).toEqual(whys(EXPLAINED.options));
  });

  test("correcting a blank keeps its marks and matching rule", async () => {
    const { saved } = await save(
      {
        ...SHORT,
        question_type: "fill_blank",
        answer_key: undefined,
        blanks: [
          { blank_no: 1, accepted: ["এক"], normalized_match: true, marks: 0.5 },
          { blank_no: 2, accepted: ["দুই"], marks: 0.5 },
        ],
      },
      { blanks: [{ blankNo: 2, accepted: ["দুটি"] }, { blankNo: 1, accepted: ["এক"] }] },
    );
    expect(saved.blanks).toEqual([
      { blank_no: 2, accepted: ["দুটি"], marks: 0.5 },
      { blank_no: 1, accepted: ["এক"], normalized_match: true, marks: 0.5 },
    ]);
  });

  test("the fields around the options and inside the answer key survive", async () => {
    // Already safe before the fix; pinned so it stays so.
    const media = [{ media_type: "diagram", ref: "m1", alt_text: "চিত্র", curation_status: "clean" }];
    const glossary = [{ term: "ছানা", gloss: "বাচ্চা" }];
    const mcq = await save({ ...EXPLAINED, media, glossary }, { options: sent.slice(0, 3) });
    expect(mcq.saved).toMatchObject({ media, glossary });

    const step_breakdown = [{ step: "ধাপ ১", marks: 1 }];
    const short = await save(
      { ...SHORT, answer_key: { accepted: ["ক"], normalized_match: true, step_breakdown } },
      { answerAccepted: ["খ"] },
    );
    expect(short.saved.answer_key).toEqual({ accepted: ["খ"], normalized_match: true, step_breakdown });
  });
});

describe("retireQuestion", () => {
  test("is SOFT — the document survives so assembled sets keep resolving", async () => {
    const doc = questionDoc({ ...MCQ });
    mockFindById.mockResolvedValue(doc);

    const res = await retireQuestion({
      artifactId: ARTIFACT_ID.toString(),
      reason: "duplicate of Q05074",
      actorId: ACTOR,
      actorRole: "OFFICE",
    });

    expect(res.retiredAt).not.toBeNull();
    expect(doc._state.retiredAt).toBeInstanceOf(Date);
    expect(doc._state.retireReason).toBe("duplicate of Q05074");
    // NOT the version flag — `current` means "a newer version superseded me" and the two
    // must not be confused, or a retired question looks like an old version.
    expect(doc._state.current).toBeUndefined();

    const audit = mockWriteAudit.mock.calls.find(
      (c) => c[0].eventKind === "QUESTION_RETIRED",
    )?.[0];
    expect(audit.meta.qid).toBe(MCQ.qid);
    expect(audit.meta.reason).toBe("duplicate of Q05074");
    expect(audit.meta.wasPublished).toBe(true);
  });

  test("closes any open review round, so nobody is left holding a ghost", async () => {
    const ROUND = new mongoose.Types.ObjectId();
    mockFindById.mockResolvedValue(questionDoc({ ...MCQ }));
    mockRoundFind.mockReturnValue({ lean: async () => [{ _id: ROUND }] });

    await retireQuestion({ artifactId: ARTIFACT_ID.toString(), actorId: ACTOR });

    expect(mockRoundUpdateOne).toHaveBeenCalledWith(
      { _id: ROUND },
      { $set: { status: "superseded" } },
    );
  });

  test("retiring twice is refused", async () => {
    mockFindById.mockResolvedValue(questionDoc({ ...MCQ }, { retiredAt: new Date() }));
    await expect(
      retireQuestion({ artifactId: ARTIFACT_ID.toString(), actorId: ACTOR }),
    ).rejects.toThrow(/already retired/i);
  });
});

describe("restoreQuestion", () => {
  test("clears the retirement and logs it", async () => {
    const doc = questionDoc({ ...MCQ }, { retiredAt: new Date(), retireReason: "oops" });
    mockFindById.mockResolvedValue(doc);

    const res = await restoreQuestion({ artifactId: ARTIFACT_ID.toString(), actorId: ACTOR });

    expect(res.retiredAt).toBeNull();
    expect(doc._state.retiredAt).toBeNull();
    expect(doc._state.retireReason).toBeUndefined();
    expect(mockWriteAudit.mock.calls[0][0].eventKind).toBe("QUESTION_RESTORED");
  });

  test("restoring a live question is refused", async () => {
    mockFindById.mockResolvedValue(questionDoc({ ...MCQ }));
    await expect(
      restoreQuestion({ artifactId: ARTIFACT_ID.toString(), actorId: ACTOR }),
    ).rejects.toThrow(/not retired/i);
  });
});
