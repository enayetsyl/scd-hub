/**
 * Markdown helper left from the English Drive screens (D-#344), which the Phonics section replaced
 * (owner 24 Dec 2026). TeachingNoteUploadScreen still uses it.
 */

/** Title default: the first `# heading` of the markdown, else null. */
export function titleFromMarkdown(content: string): string | null {
  const m = /^#\s+(.+)$/m.exec(content);
  return m ? m[1].trim().replace(/\s*#+\s*$/, "") : null;
}
