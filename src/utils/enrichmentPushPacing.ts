/**
 * NodeInfo enrichment push pacing (#5287, #6365), shared by the server's
 * enrichment scheduler and the UI that describes it. A Fix All sends at most
 * this many NodeInfo requests now; the rest wait for Auto-Enrichment runs or
 * are not sent. Mesh-impact policy: change it only with the owner's OK.
 */
export const ENRICHMENT_PUSH_CAP_PER_RUN = 25;
