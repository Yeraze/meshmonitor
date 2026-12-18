import type { PublicInstanceView } from '../hooks/usePublicInstanceView';

/**
 * The contact URL packs the long name and public key in base64 the
 * public-instance redactor cannot see into, so the server refuses it to a
 * signed-out viewer while either is hidden (`nodesRoutes` contact-url, #5156).
 * The contact share card and its callers use it to not offer what would be
 * refused.
 */
export function contactShareRefused(view: PublicInstanceView): boolean {
  return view.active && (view.hideLongNames || view.hidePublicKeys);
}
