import databaseService from '../../services/database.js';
import { DbNode } from '../../db/types.js';
import { isLookupOnlySource } from '../../utils/lookupOnlySource.js';
import { logger } from '../../utils/logger.js';
import {
  copyNodeInfo,
  isNodeInfoFieldBlank,
  countFilledNodeInfoFields,
  compareNodeInfoDonors,
  lookupOnlyKeysDisagree,
  ANALYZE_NODE_INFO_FIELDS,
  type NodeInfoField,
} from './nodeInfoCopyService.js';

export interface EnrichmentTarget {
  targetSourceId: string;
  targetSourceName: string;
  fillableFields: NodeInfoField[]; // excludes hasPKC
  donorSourceId: string;
  donorSourceName: string;
  /** The donor row's `updatedAt`, in ms (#6800 Phase 2 provenance). */
  donorUpdatedAt: number;
  /**
   * For each fillable field, the names of the sources (within the caller's
   * allowed set only) whose row holds the donor's value.
   */
  fieldSources: Partial<Record<NodeInfoField, string[]>>;
  /**
   * The donor is lookup-only and the lookup-only sources disagree on the
   * public key, so `publicKey` was dropped from `fillableFields`.
   */
  keyConflict: boolean;
}

export interface EnrichmentNode {
  nodeNum: number;
  nodeId: string;
  displayName: string; // longName || shortName || nodeId
  targets: EnrichmentTarget[];
}

export interface EnrichmentAnalysis {
  nodes: EnrichmentNode[];
  /** `keyConflictCount`: targets whose key was withheld because lookup-only sources disagree. */
  summary: { nodeCount: number; targetCount: number; fieldCount: number; keyConflictCount: number };
}

export interface EnrichmentApplyItem {
  nodeNum: number;
  targetSourceId: string;
  donorSourceId: string;
}

export interface EnrichmentApplyItemResult extends EnrichmentApplyItem {
  copiedFields: string[];
  pushedToDevice: boolean;
  error?: string; // per-item failure; does NOT abort the batch
}

export interface EnrichmentApplyResult {
  applied: EnrichmentApplyItemResult[];
  totalFieldsCopied: number;
}

/**
 * `getAllNodes()` rows carry a `sourceId` column at runtime (the repo does
 * `select()` over the full `nodes` table), but `DbNode` (src/db/types.ts)
 * does not declare it — same pattern as `RepoNodeInput` in
 * nodeCacheService.ts. Type it locally rather than widening DbNode itself.
 */
type NodeRow = DbNode & { sourceId: string };

/**
 * Analyze all nodes present in more than one source and compute, for each
 * source row that is missing NodeInfo fields (a "target"), the best donor
 * row (from another source) that could fill some of those blanks.
 *
 * Divergence from `findCopyCandidates` (nodeInfoCopyService.ts): donor
 * validity here is "can fill >= 1 of the target's blank fields", not the
 * `longName || shortName` gate used by `findCopyCandidates` — the
 * enrichment definition is field-driven rather than name-driven, since the
 * point of enrichment is filling arbitrary blank fields (not just names).
 *
 * @param allowedSourceIds  restrict the source universe (used for permission
 *   filtering by the route). `undefined` = all sources (admin path).
 */
export async function analyzeEnrichment(
  allowedSourceIds?: readonly string[],
): Promise<EnrichmentAnalysis> {
  const empty: EnrichmentAnalysis = {
    nodes: [], summary: { nodeCount: 0, targetCount: 0, fieldCount: 0, keyConflictCount: 0 },
  };

  const allSources = await databaseService.sources.getAllSources();
  const sourceNameById = new Map<string, string>(allSources.map(s => [s.id, s.name]));

  let allowedSet: Set<string> | null = null;
  if (allowedSourceIds !== undefined) {
    allowedSet = new Set(allowedSourceIds);
    if (allowedSet.size === 0) return empty;
  }

  // #6800: lookup-only MQTT sources are donors only. Name every source
  // explicitly: an `ALL_SOURCES` read leaves lookup-only rows out.
  const lookupOnlyIds = new Set(allSources.filter(s => isLookupOnlySource(s)).map(s => s.id));
  if (allSources.length === 0) return empty;
  const allNodes = (await databaseService.nodes.getAllNodes(allSources.map(s => s.id))) as NodeRow[];

  // Group rows by physical nodeNum (coerced to Number — BIGINT on PG/MySQL),
  // keeping only rows whose sourceId is in the allowed set (if restricted).
  const byNodeNum = new Map<number, NodeRow[]>();
  // #6800 Phase 2: every lookup-only row per node, read BEFORE the allowed-set
  // filter — key agreement is a safety gate over all lookup-only sources.
  const lookupOnlyByNodeNum = new Map<number, NodeRow[]>();
  for (const row of allNodes) {
    if (lookupOnlyIds.has(row.sourceId)) {
      const n = Number(row.nodeNum);
      const list = lookupOnlyByNodeNum.get(n);
      if (list) list.push(row);
      else lookupOnlyByNodeNum.set(n, [row]);
    }
    if (allowedSet && !allowedSet.has(row.sourceId)) continue;
    const nodeNum = Number(row.nodeNum);
    const group = byNodeNum.get(nodeNum);
    if (group) {
      group.push(row);
    } else {
      byNodeNum.set(nodeNum, [row]);
    }
  }

  // #6800 Phase 2B: per-broker keys of the lookup-only sources, read once for
  // every node that has both a lookup-only row and another row to enrich.
  const brokerKeysByNodeNum = new Map<number, string[]>();
  if (lookupOnlyIds.size > 0) {
    const candidates = [...byNodeNum.entries()]
      .filter(([n, rows]) => rows.length >= 2 && lookupOnlyByNodeNum.has(n))
      .map(([n]) => n);
    if (candidates.length > 0) {
      const keyRows = await databaseService.lookupOnlyNodeKeys.listKeys([...lookupOnlyIds], candidates);
      for (const k of keyRows) {
        const list = brokerKeysByNodeNum.get(k.nodeNum);
        if (list) list.push(k.publicKey);
        else brokerKeysByNodeNum.set(k.nodeNum, [k.publicKey]);
      }
    }
  }

  const nodes: EnrichmentNode[] = [];
  let targetCount = 0;
  let fieldCount = 0;
  let keyConflictCount = 0;

  for (const [nodeNum, rows] of byNodeNum) {
    if (rows.length < 2) continue;

    const targets: EnrichmentTarget[] = [];
    const lookupKeysDisagree = lookupOnlyKeysDisagree(
      lookupOnlyByNodeNum.get(nodeNum) ?? [],
      brokerKeysByNodeNum.get(nodeNum) ?? [],
    );

    for (const targetRow of rows) {
      const targetSourceId = targetRow.sourceId;
      // A lookup-only source is never an enrichment target (#6800).
      if (lookupOnlyIds.has(targetSourceId)) continue;
      const blanks = ANALYZE_NODE_INFO_FIELDS.filter(f => isNodeInfoFieldBlank(targetRow[f as keyof DbNode], f));
      if (blanks.length === 0) continue;

      // Donor candidates: other source rows for this nodeNum that can fill
      // at least one of the target's blank fields.
      const donorCandidates = rows.filter(r => {
        if (r.sourceId === targetSourceId) return false;
        return blanks.some(f => !isNodeInfoFieldBlank(r[f as keyof DbNode], f));
      });
      if (donorCandidates.length === 0) continue;

      // Rank with the same comparator as findCopyCandidates (#6800 Phase 2):
      // real sources first, then lookup-only by freshness.
      const rank = (r: NodeRow) => ({
        lookupOnly: lookupOnlyIds.has(r.sourceId),
        fieldsFilled: countFilledNodeInfoFields(r),
        updatedAt: r.updatedAt,
      });
      donorCandidates.sort((a, b) => compareNodeInfoDonors(rank(a), rank(b)));
      const donor = donorCandidates[0];
      const donorSourceId = donor.sourceId;

      let fillableFields = blanks.filter(f => !isNodeInfoFieldBlank(donor[f as keyof DbNode], f));
      // Same rule copyNodeInfo enforces: a disputed lookup-only key is never copied.
      const keyConflict = lookupOnlyIds.has(donorSourceId) && lookupKeysDisagree
        && fillableFields.includes('publicKey');
      if (keyConflict) fillableFields = fillableFields.filter(f => f !== 'publicKey');
      if (fillableFields.length === 0) continue;

      // Provenance: which visible sources hold the donor's value for each field.
      const fieldSources: Partial<Record<NodeInfoField, string[]>> = {};
      for (const f of fillableFields) {
        const value = String(donor[f as keyof DbNode]);
        fieldSources[f] = rows
          .filter(r => !isNodeInfoFieldBlank(r[f as keyof DbNode], f) && String(r[f as keyof DbNode]) === value)
          .map(r => sourceNameById.get(r.sourceId) ?? r.sourceId);
      }

      if (keyConflict) keyConflictCount += 1;
      targets.push({
        targetSourceId,
        targetSourceName: sourceNameById.get(targetSourceId) ?? targetSourceId,
        fillableFields,
        donorSourceId,
        donorSourceName: sourceNameById.get(donorSourceId) ?? donorSourceId,
        donorUpdatedAt: Number(donor.updatedAt) || 0,
        fieldSources,
        keyConflict,
      });
    }

    if (targets.length === 0) continue;

    // nodeId/displayName sourced from the row with the most fields filled.
    const bestRow = [...rows].sort(
      (a, b) => countFilledNodeInfoFields(b) - countFilledNodeInfoFields(a),
    )[0];
    const displayName = bestRow.longName || bestRow.shortName || bestRow.nodeId;

    nodes.push({
      nodeNum,
      nodeId: bestRow.nodeId,
      displayName,
      targets,
    });

    targetCount += targets.length;
    fieldCount += targets.reduce((sum, t) => sum + t.fillableFields.length, 0);
  }

  return { nodes, summary: { nodeCount: nodes.length, targetCount, fieldCount, keyConflictCount } };
}

/**
 * Apply a batch of enrichment copies. Permission is enforced by the caller
 * (the route), not here — this service is permission-agnostic and
 * unit-testable in isolation.
 *
 * Database only: this never transmits. Pushing the filled nodes to a radio is
 * the caller's separate, paced step through the auto-enrichment scheduler
 * (`sendPacedPushes` for a manual Fix All, a run's push phase otherwise) —
 * pushing inline here sent one request per item back to back (#6365).
 *
 * Each item is applied in its own try/catch so one bad item never aborts
 * the rest of the batch (partial success).
 */
export async function applyEnrichment(
  items: readonly EnrichmentApplyItem[],
): Promise<EnrichmentApplyResult> {
  const applied: EnrichmentApplyItemResult[] = [];

  for (const item of items) {
    try {
      // NOTE: no `fields` arg here — this delegates to copyNodeInfo's legacy
      // fill-blanks-only path, which never overwrites a non-blank target
      // field. This is the fill-blanks-only invariant for enrichment; do not
      // add a `fields` argument, which would flip copyNodeInfo into its
      // overwrite mode (#4244).
      const { copiedFields, pushedToDevice } = await copyNodeInfo(
        Number(item.nodeNum),
        item.donorSourceId,
        item.targetSourceId,
        false,
      );
      applied.push({ ...item, copiedFields, pushedToDevice });
    } catch (error) {
      logger.error(
        `Enrichment apply failed for node ${item.nodeNum} (${item.donorSourceId} -> ${item.targetSourceId}):`,
        error,
      );
      applied.push({ ...item, copiedFields: [], pushedToDevice: false, error: String(error) });
    }
  }

  const totalFieldsCopied = applied.reduce((sum, a) => sum + a.copiedFields.length, 0);
  return { applied, totalFieldsCopied };
}
