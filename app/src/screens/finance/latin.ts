/** Daily Entry and Set student fees write every number in Latin digits (owner 27 Dec 2026). */
import { latinDigits } from "../../lib/financeInput";
import { isoDateLabel, money } from "../../lib/labels";

export const latinMoney = (n: number): string => latinDigits(money(n));
export const latinDate = (iso: string): string => latinDigits(isoDateLabel(iso));
