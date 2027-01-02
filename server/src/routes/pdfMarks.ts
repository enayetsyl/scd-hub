/**
 * ✓ ✔ ✗ ✘ ⚠ in PDFs: no bundled font (and no built-in pdfkit one) has them — Helvetica printed "Tick (' )",
 * the Bengali subset an empty box. So they are drawn as small strokes in the text colour.
 *
 * Done where pdfkit itself measures and draws every piece of text, so wrapping, alignment and `continued`
 * runs keep working in any font. A text without these signs takes pdfkit's own path, unchanged.
 */
import PDFDocument from "pdfkit";

export const DRAWN_MARKS = "✓✔✗✘⚠";
const HAS_MARK = new RegExp(`[${DRAWN_MARKS}]`);
const SPLIT = new RegExp(`([${DRAWN_MARKS}])`);
/** The room one sign takes, as a share of the font size. */
export const MARK_EM = 0.75;

type Opts = Record<string, unknown> & { width?: number; align?: string; lineWidth?: number; textWidth?: number; wordSpacing?: number };
interface TextInternals {
  _fontSize: number;
  _font: { ascender: number };
  _fillColor?: [unknown, number?];
  widthOfString(text: string, options?: Opts): number;
  _fragment(text: string, x: number, y: number, options: Opts): void;
}

function drawMark(doc: PDFKit.PDFDocument, mark: string, x: number, baseline: number, size: number): void {
  const color = (doc as unknown as TextInternals)._fillColor;
  const at = (dx: number, up: number): [number, number] => [x + dx * size, baseline - up * size];
  doc.save();
  if (color) doc.strokeColor(color[0] as PDFKit.Mixins.ColorValue, color[1]);
  doc.lineWidth(size * (mark === "✔" || mark === "✘" ? 0.13 : 0.08)).lineCap("round").lineJoin("round");
  if (mark === "✓" || mark === "✔") {
    doc.moveTo(...at(0.1, 0.3)).lineTo(...at(0.28, 0.06)).lineTo(...at(0.66, 0.64));
  } else if (mark === "⚠") {
    doc.moveTo(...at(0.05, 0.02)).lineTo(...at(0.37, 0.68)).lineTo(...at(0.69, 0.02)).closePath();
    doc.moveTo(...at(0.37, 0.46)).lineTo(...at(0.37, 0.24));
    doc.moveTo(...at(0.37, 0.13)).lineTo(...at(0.37, 0.12));
  } else {
    doc.moveTo(...at(0.12, 0.08)).lineTo(...at(0.62, 0.6));
    doc.moveTo(...at(0.12, 0.6)).lineTo(...at(0.62, 0.08));
  }
  doc.stroke();
  doc.restore();
}

const proto = (PDFDocument as unknown as { prototype: TextInternals }).prototype;
const widthOfString = proto.widthOfString;
const fragment = proto._fragment;

proto.widthOfString = function (this: TextInternals, text: string, options?: Opts): number {
  const s = String(text);
  if (!HAS_MARK.test(s)) return widthOfString.call(this, text, options);
  const parts = s.split(SPLIT);
  const words = parts.filter((_, i) => i % 2 === 0).join("");
  return widthOfString.call(this, words, options) + ((parts.length - 1) / 2) * MARK_EM * this._fontSize;
};

proto._fragment = function (this: TextInternals, text: string, x: number, y: number, options: Opts): void {
  const line = String(text).replace(/\n/g, "");
  if (!HAS_MARK.test(line)) return fragment.call(this, text, x, y, options);
  // Alignment is worked out once for the whole line, then each piece is drawn left-aligned after the last.
  let left = x;
  let extraPerSpace = options.wordSpacing || 0;
  if (options.width) {
    if (options.align === "right") left += options.lineWidth! - this.widthOfString(line.replace(/\s+$/, ""), options);
    else if (options.align === "center") left += options.lineWidth! / 2 - options.textWidth! / 2;
    else if (options.align === "justify") {
      const spaces = line.trim().split(/\s+/).length - 1;
      if (spaces > 0) extraPerSpace = Math.max(0, (options.lineWidth! - this.widthOfString(line.trim(), options)) / spaces);
    }
  }
  for (const piece of line.split(extraPerSpace ? new RegExp(`([${DRAWN_MARKS} ])`) : SPLIT)) {
    if (!piece) continue;
    const width = this.widthOfString(piece, options);
    if (HAS_MARK.test(piece)) {
      drawMark(this as unknown as PDFKit.PDFDocument, piece, left, y + (this._font.ascender / 1000) * this._fontSize, this._fontSize);
    } else {
      const wordCount = piece.trim().split(/\s+/).length;
      fragment.call(this, piece, left, y, { ...options, width: undefined, align: "left", wordSpacing: 0, textWidth: width, wordCount });
    }
    left += width + (piece === " " ? extraPerSpace : 0);
  }
};
