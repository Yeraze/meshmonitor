import { parseSpip, type SpipImage } from './spip.js';
import { detectMcoImage } from './mcoImage/detect.js';

/** A composer draft that is one whole picture (#6700). */
export type ComposerPicture =
  | { kind: 'spip'; image: SpipImage; code: string }
  | { kind: 'mco'; payload: string };

/**
 * The picture a draft holds, or null. Uses the same whole-message tests as
 * the chat bubbles, so the composer previews exactly what the bubble draws.
 */
export function detectComposerPicture(draft: string): ComposerPicture | null {
  const spip = parseSpip(draft);
  if (spip) return { kind: 'spip', image: spip, code: draft.trim() };
  const mco = detectMcoImage(draft);
  if (mco) return { kind: 'mco', payload: mco.payload };
  return null;
}
