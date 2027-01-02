/** Readable refusals for the distribution feature. Only the text reaches the phone. */
export const DISTRIBUTION_ERRORS = {
  NO_PLAN: "এ বছরের বিতরণের পরিকল্পনা এখনো তৈরি হয়নি।",
  BAD_ID: "তথ্যটি সঠিক নয়। পাতাটি আবার খুলুন।",
  NO_SECTION: "শাখাটি এ বছরের তালিকায় নেই।",
  NO_STUDENT: "শিক্ষার্থীকে পাওয়া যায়নি।",
  NO_ITEM: "জিনিসটি তালিকায় নেই অথবা বন্ধ করা হয়েছে।",
  BAD_QTY: "সংখ্যা ঠিক নেই। পূর্ণ সংখ্যা লিখুন।",
  NO_ROWS: "অন্তত একটি সংখ্যা দিন।",
  BAD_ROWS: "তালিকাটি সঠিক নয়। পাতাটি আবার খুলুন।",
  BAD_KEY: "পাতাটি আবার খুলে চেষ্টা করুন।",
  CHANGED: "এর মধ্যে অন্য কেউ হিসাব বদলেছেন। নতুন হিসাব দেখে আবার লিখুন।",
  NO_CHANGE: "সংখ্যাটি আগের মতোই আছে।",
  NEED_REASON: "কারণ লিখুন।",
  TOO_MANY: "এই শিক্ষার্থীর এন্ট্রি অনেক বেশি হয়ে গেছে। অফিসে জানান।",
  NO_HANDOVER: "হিসাবটি পাওয়া যায়নি।",
  SELF_CONFIRM: "নিজের পাঠানো জিনিস নিজে বুঝে নেওয়া যায় না।",
  ALREADY_DONE: "এটি আগেই বুঝে নেওয়া বা বাতিল হয়েছে।",
  LINES_MISMATCH: "সব জিনিসের গণনা লিখুন।",
  BAD_NAME: "জিনিসের নাম লিখুন (সর্বোচ্চ ৬০ অক্ষর)।",
  SAME_NAME: "এই নামে একটি জিনিস আগে থেকেই আছে।",
  NO_TEACHER: "শিক্ষককে পাওয়া যায়নি।",
  BAD_BOOK: "আরবি বইটি তালিকায় নেই।",
  VIEW_AS: "অন্যের অ্যাকাউন্ট দেখার সময় বিতরণের হিসাব লেখা যায় না।",
  BAD_PRICE: "দাম পূর্ণ টাকায় লিখুন (০ থেকে ১০০০০০)।",
  TICK_NEEDS_ITEM: "শিশুর হিসাবে ধরতে হলে আগে বিতরণের একটি জিনিস বেছে নিন।",
  LINK_TAKEN: "এই শ্রেণিতে ওই জিনিসের দাম আগে থেকেই আছে।",
  LINK_USED: "এই দামে জিনিস দেওয়া হয়েছে, তাই বিতরণের জিনিস বদলানো যাবে না। সারিটি বন্ধ করে নতুন সারি যোগ করুন।",
  NO_PRICE_ROW: "দামের সারিটি পাওয়া যায়নি। পাতাটি আবার খুলুন।",
  PRICE_USED: "এই দামে জিনিস দেওয়া হয়েছে, তাই মোছা যাবে না। বন্ধ করে রাখুন।",
  NO_NEXT_YEAR: "পরের শিক্ষাবর্ষ এখনো তৈরি হয়নি।",
  NEXT_HAS_PRICES: "পরের বছরে আগে থেকেই দাম আছে, তাই কপি করা হলো না।",
  NOTHING_TO_COPY: "কপি করার মতো কোনো দাম নেই।",
} as const;

export type DistributionErrorCode = keyof typeof DISTRIBUTION_ERRORS;

export class DistributionError extends Error {
  readonly code: DistributionErrorCode;
  constructor(code: DistributionErrorCode) {
    super(DISTRIBUTION_ERRORS[code]);
    this.code = code;
  }
}
