/**
 * The reports Classic's Analysis tab adds beside the shared registry
 * (`ClassicOnlyReportId` in AnalysisTab): Walkabout for signed-in users,
 * Direct RF Contacts for everyone, Firmware Status for admins. The
 * Workspace lists them in Classic's card order without changing the registry
 * Classic shares. None of them sends anything on the mesh.
 */
import { ANALYSIS_REPORTS, type AnalysisReportDef } from '../../components/Analysis/analysisReports';
import { useAuth } from '../../contexts/AuthContext';

export type ExtraReportId = 'walkabout' | 'direct-rf-contacts' | 'firmware-status';

export interface ExtraReportDef extends Omit<AnalysisReportDef, 'id'> {
  id: ExtraReportId;
  /** Classic's gate for its card. */
  gate: 'signed-in' | 'admin' | null;
}

export type ReportDef = AnalysisReportDef | ExtraReportDef;

export const EXTRA_REPORTS: readonly ExtraReportDef[] = [
  {
    id: 'walkabout',
    slug: 'walkabout',
    icon: 'location',
    titleKey: 'analysis.walkabout.card_title',
    title: 'Walkabout',
    descriptionKey: 'analysis.walkabout.card_description',
    description: 'Walk or drive with your phone; every packet this source hears is mapped to where you are. Needs HTTPS.',
    gate: 'signed-in',
  },
  {
    id: 'direct-rf-contacts',
    slug: 'direct-rf',
    icon: 'radio',
    titleKey: 'analysis.direct_rf.title',
    title: 'Direct RF Contacts',
    descriptionKey: 'analysis.direct_rf.description',
    description: 'Every node your radio heard directly over RF.',
    gate: null,
  },
  {
    id: 'firmware-status',
    slug: 'firmware-status',
    icon: 'firmware',
    titleKey: 'analysis.firmware_status.title',
    title: 'Firmware Status',
    descriptionKey: 'analysis.firmware_status.description',
    description: "Installed firmware on every Meshtastic and MeshCore source's own radio, against the newest release on each source's channel. Admin only.",
    gate: 'admin',
  },
];

/** The reports this viewer may open, in Classic's card order: Walkabout and Direct RF before the Traceroute Explorer, Firmware Status last. */
export function useReportDefs(): ReportDef[] {
  const { authStatus } = useAuth();
  const allowed = (d: ExtraReportDef) =>
    d.gate === null || (d.gate === 'signed-in' ? authStatus?.authenticated === true : authStatus?.authenticated === true && authStatus.user?.isAdmin === true);
  const extra = (id: ExtraReportId) => EXTRA_REPORTS.filter((d) => d.id === id && allowed(d));
  return [
    ...ANALYSIS_REPORTS.flatMap((r): ReportDef[] =>
      r.id === 'traceroute-explorer' ? [...extra('walkabout'), ...extra('direct-rf-contacts'), r] : [r],
    ),
    ...extra('firmware-status'),
  ];
}
