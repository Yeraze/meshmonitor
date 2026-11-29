import { parseSpip } from './spip.js';
import { isMcoImageCandidate } from './mcoImage/detect.js';

/** True when a message is drawn as an image (SPIP or MCOimg candidate); such messages are not translatable. */
export function isImageMessageText(text: string | null | undefined): boolean {
  return !!text && (parseSpip(text) != null || isMcoImageCandidate(text));
}

/**
 * Text for places that show a message as a one-line preview (reply quotes, search
 * results, notifications): an image message becomes `imageLabel`, anything else is
 * returned unchanged (#6592).
 */
export function previewMessageText<T extends string | null | undefined>(text: T, imageLabel: string): T | string {
  return isImageMessageText(text) ? imageLabel : text;
}
