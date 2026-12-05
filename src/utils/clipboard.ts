/**
 * Copy text with the secure-context Clipboard API, else a hidden-textarea
 * execCommand('copy') fallback (plain-HTTP LAN installs have no navigator.clipboard).
 * Resolves false on failure; never throws.
 *
 * Tries an explicit text/plain ClipboardItem first: iPadOS stores writeText("im4:...")
 * as a URL item, which pastes percent-encoded (#6699). Keep the write as the first
 * await so it stays inside the user gesture iOS requires.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard?.write &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }) }),
      ]);
      return true;
    }
  } catch {
    // fall through to writeText
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the execCommand path
  }
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    document.body.appendChild(textArea);
    try {
      textArea.select();
      return document.execCommand('copy');
    } finally {
      document.body.removeChild(textArea);
    }
  } catch {
    return false;
  }
}
