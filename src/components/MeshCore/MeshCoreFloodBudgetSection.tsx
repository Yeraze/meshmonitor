/**
 * MeshCore automatic-flood budget section (#6748). Its own section since
 * Auto-Pathfinding was removed: the budget still caps every automatic
 * neighbour / telemetry request that has to flood.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { useSaveBar } from '../../hooks/useSaveBar';
import { useAuth } from '../../contexts/AuthContext';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { ConfigSection } from '../shared/config/ConfigSection';
import { MeshCoreAutoFloodBudget, type AutoFloodStatsView } from './MeshCoreAutoFloodBudget';
import { AUTO_FLOOD_BUDGET_DEFAULT, clampAutoFloodBudget } from '../../utils/meshcoreAutoFloodBudget';

interface Props {
  baseUrl: string;
  sourceId: string;
}

export const MeshCoreFloodBudgetSection: React.FC<Props> = ({ baseUrl, sourceId }) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('automation', 'write');
  const url = `${baseUrl}/api/sources/${sourceId}/meshcore/automation/flood-budget`;

  const [budget, setBudget] = useState(AUTO_FLOOD_BUDGET_DEFAULT);
  const [initial, setInitial] = useState(AUTO_FLOOD_BUDGET_DEFAULT);
  const [stats, setStats] = useState<AutoFloodStatsView | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      const res = await csrfFetch(url);
      if (!res.ok) return;
      const json = await res.json();
      if (!json?.success || !json.data) return;
      const b = clampAutoFloodBudget(json.data.autoFloodBudgetPerDay);
      setBudget(b);
      setInitial(b);
      setStats(json.data.floodStats ?? null);
    } catch {
      // keep defaults on a failed load
    }
  }, [csrfFetch, url]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      const res = await csrfFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoFloodBudgetPerDay: clampAutoFloodBudget(budget) }),
      });
      if (!res.ok) return;
      const json = await res.json().catch(() => null);
      const saved = clampAutoFloodBudget(json?.data?.autoFloodBudgetPerDay ?? budget);
      setBudget(saved);
      setInitial(saved);
    } finally {
      setIsSaving(false);
    }
  }, [budget, csrfFetch, url]);

  const numberScope = useNumberInputScope();
  useSaveBar({
    numberScope,
    id: 'meshcore-flood-budget',
    sectionName: t('meshcore.automation.flood_budget.section_title', 'Automatic Flood Budget'),
    hasChanges: budget !== initial,
    isSaving,
    onSave: handleSave,
    onDismiss: () => setBudget(initial),
  });

  return (
    <NumberInputScope scope={numberScope}>
      <ConfigSection
        title={t('meshcore.automation.flood_budget.section_title', 'Automatic Flood Budget')}
        canWrite={canWrite}
        description={t(
          'meshcore.automation.flood_budget.section_description',
          'A daily cap on the floods other automations may send on their own, such as neighbor and telemetry requests to nodes with no known path.',
        )}
      >
        <MeshCoreAutoFloodBudget budget={budget} onBudgetChange={setBudget} canWrite={canWrite} stats={stats} />
      </ConfigSection>
    </NumberInputScope>
  );
};

export default MeshCoreFloodBudgetSection;
