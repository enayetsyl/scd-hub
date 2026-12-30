/**
 * The pop-up sheet's send rules (app/src/lib/popupSend): the time limit, what a result does,
 * the read-only final answer and Back.
 */
// Loaded with require (as sectionPicks.test does) so the server typecheck stays inside server/src.
interface SendResult {
  error: string | null;
  savedText?: string | null;
}
type Limited<T> = { done: true; value: T } | { done: false };
interface Step {
  comment: string | null;
  drafts: Record<string, string>;
}
interface PopupShowT {
  perChild: boolean;
  choiceId: string | null;
  canChangeAnswer: boolean;
  actions: { id: string; kind: string; labelBn: string; labelEn: string; target: string; needsText: boolean }[];
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { afterSend, answerIsFinal, SEND_TIMEOUT_MS, stepBack, withTimeLimit } = require("../../../app/src/lib/popupSend") as {
  SEND_TIMEOUT_MS: number;
  withTimeLimit: <T>(work: Promise<T>, onLate: (value: T) => void, ms?: number) => Promise<Limited<T>>;
  afterSend: (a: { result: SendResult; sentText?: string; typedNow?: string; late: boolean; canChange: boolean }) => "close" | "notSaved" | "keep";
  answerIsFinal: (show: PopupShowT, reread: boolean) => boolean;
  stepBack: (s: Step, busy: boolean) => Step;
};

afterEach(() => jest.useRealTimers());

describe("time limit", () => {
  it("gives a way out after about 15 s on a hung send", async () => {
    jest.useFakeTimers();
    const onLate = jest.fn();
    const p = withTimeLimit(new Promise<string>(() => {}), onLate);
    await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    await expect(p).resolves.toEqual({ done: false });
    expect(SEND_TIMEOUT_MS).toBe(15_000);
    expect(onLate).not.toHaveBeenCalled();
  });

  it("hands a late success to onLate, once", async () => {
    jest.useFakeTimers();
    const onLate = jest.fn();
    const p = withTimeLimit(new Promise<string>((r) => setTimeout(() => r("ok"), 40_000)), onLate);
    await jest.advanceTimersByTimeAsync(40_000);
    await expect(p).resolves.toEqual({ done: false });
    expect(onLate.mock.calls).toEqual([["ok"]]);
  });

  it("returns an on-time value and treats a throw as a failure", async () => {
    const onLate = jest.fn();
    await expect(withTimeLimit(Promise.resolve(1), onLate, 50)).resolves.toEqual({ done: true, value: 1 });
    await expect(withTimeLimit(Promise.reject(new Error("x")), onLate, 50)).resolves.toEqual({ done: false });
    expect(onLate).not.toHaveBeenCalled();
  });
});

describe("after a send", () => {
  const ok = (savedText?: string | null) => ({ error: null, savedText });
  const base = { late: false, canChange: false };

  it("keeps the sheet and the text on a failure", () => {
    expect(afterSend({ ...base, result: { error: "no net" }, sentText: "a" })).toBe("keep");
  });
  it("closes when saved as typed (the server trims)", () => {
    expect(afterSend({ ...base, result: ok("a"), sentText: " a " })).toBe("close");
    expect(afterSend({ ...base, result: ok(null), sentText: "  " })).toBe("close");
  });
  it("says so when another comment was kept", () => {
    expect(afterSend({ ...base, result: ok("old"), sentText: "new" })).toBe("notSaved");
    expect(afterSend({ ...base, result: ok(null), sentText: "new" })).toBe("notSaved");
  });
  it("counts a late success as sent, but keeps a newer text that may still be sent", () => {
    const late = { result: ok("a"), sentText: "a", late: true };
    expect(afterSend({ ...late, typedNow: "a", canChange: false })).toBe("close");
    expect(afterSend({ ...late, typedNow: "a b", canChange: true })).toBe("keep");
    expect(afterSend({ ...late, typedNow: "a b", canChange: false })).toBe("notSaved");
  });
  it("closes a pop-up without the comment box as before", () => {
    expect(afterSend({ ...base, result: ok(null) })).toBe("close");
    expect(afterSend({ ...base, result: ok(undefined), sentText: "a" })).toBe("close");
  });
});

describe("final answer", () => {
  const show = (over: Partial<PopupShowT> = {}, needsText = true) =>
    ({
      perChild: false,
      choiceId: "yes",
      canChangeAnswer: false,
      actions: [{ id: "yes", kind: "CHOICE", labelBn: "হ্যাঁ", labelEn: "", target: "", needsText }],
      ...over,
    }) as PopupShowT;

  it("is read-only when answered and unchangeable", () => {
    expect(answerIsFinal(show(), false)).toBe(true);
  });
  it("is not when changeable, unanswered, per child or read again", () => {
    expect(answerIsFinal(show({ canChangeAnswer: true }), false)).toBe(false);
    expect(answerIsFinal(show({ choiceId: null }), false)).toBe(false);
    expect(answerIsFinal(show({ perChild: true }), false)).toBe(false);
    expect(answerIsFinal(show(), true)).toBe(false);
  });
  it("leaves a pop-up without the comment switch as before", () => {
    expect(answerIsFinal(show({}, false), false)).toBe(false);
  });
});

describe("Back on the comment step", () => {
  const step = { comment: "yes", drafts: { yes: "আমার লেখা" } };
  it("returns to the buttons and keeps the text", () => {
    expect(stepBack(step, false)).toEqual({ comment: null, drafts: step.drafts });
  });
  it("does nothing while sending", () => {
    expect(stepBack(step, true)).toBe(step);
  });
});
