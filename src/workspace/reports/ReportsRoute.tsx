/**
 * `/reports[/<report>]` and `/overview/reports[/<report>]` (Task 4.4): the
 * Reports list, or one report by its registry slug. `/reports?report=coverage&…`
 * (today's Coverage deep link, `parseCoverageDeepLink`) opens Coverage, and
 * `?report=walkabout` opens Walkabout, as Classic's Reports tab does. The
 * Traceroute Explorer, Solar, ok_to_mqtt and NodeInfo Enrichment pages (Task
 * 4.5) load as their own chunks. An unknown slug goes back to the list.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import type { AnalysisReportId } from '../../components/Analysis/analysisReports';
import { useReportDefs, type ExtraReportId } from './extraReports';
import ReportFrame from './ReportFrame';
import { parseCoverageDeepLink } from '../../utils/coverageDeepLink';
import ReportsList from './ReportsList';
import MeshIssuesPage from './MeshIssuesPage';
import CoveragePage from './CoveragePage';
import { useReportsBase } from './reportsPaths';

/** The other reports, one chunk each (recharts and Leaflet stay out of the list's chunk). */
/** One of today's reports as-is, under the Reports frame (it draws its own heading). */
const classicReport = (load: () => Promise<{ default: ComponentType }>) =>
  lazy(async () => {
    const { default: Report } = await load();
    return {
      default: () => (
        <ReportFrame back="reports">
          <Report />
        </ReportFrame>
      ),
    };
  });

const PAGES: Record<Exclude<AnalysisReportId | ExtraReportId, 'mesh-issues' | 'coverage'>, LazyExoticComponent<ComponentType>> = {
  'solar-monitoring': lazy(() => import('./SolarPage.tsx')),
  'nodeinfo-enrichment': lazy(() => import('./EnrichmentPage.tsx')),
  'mqtt-oktomqtt-violations': lazy(() => import('./MqttViolationsPage.tsx')),
  'traceroute-explorer': lazy(() => import('./TracerouteExplorerPage.tsx')),
  walkabout: classicReport(() => import('../../components/Analysis/WalkaboutReport')),
  'direct-rf-contacts': classicReport(() => import('../../components/Analysis/DirectRfContactsReport')),
  'firmware-status': classicReport(() => import('../../components/Analysis/FirmwareStatusReport')),
};

export default function ReportsRoute() {
  const { report } = useParams();
  const [searchParams] = useSearchParams();
  const base = useReportsBase();
  const defs = useReportDefs();
  // Today's deep links on the list's URL: Coverage's, and Walkabout's `?report=walkabout` (AnalysisTab).
  const slug =
    report ??
    (parseCoverageDeepLink(searchParams) ? 'coverage' : searchParams.get('report') === 'walkabout' ? 'walkabout' : undefined);
  // A report this viewer may not open (Classic's gate) is not found: back to the list.
  const def = defs.find((r) => r.slug === slug);

  if (!def) return report ? <Navigate replace to={base} /> : <ReportsList />;
  if (def.id === 'mesh-issues') return <MeshIssuesPage />;
  if (def.id === 'coverage') return <CoveragePage />;
  const Page = PAGES[def.id];
  return <Page />;
}
