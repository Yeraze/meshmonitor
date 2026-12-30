/**
 * Saved observer brokers, as both broker editors use them: the picker options
 * (featured presets, regional analyzers, saved brokers), and the admin's
 * "Save broker" / "Delete saved broker" actions.
 *
 * Saving a broker only adds it to the shared list; it changes no source.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../services/api';
import {
  useCreateSavedObserverBroker,
  useDeleteSavedObserverBroker,
  useSavedObserverBrokers,
  type SavedObserverBroker,
} from '../../../hooks/useSavedObserverBrokers';
import {
  OBSERVER_BROKER_PRESETS,
  OBSERVER_REGIONAL_BROKER_PRESETS,
  observerBrokerFormKey,
  savedObserverBrokerFromForm,
  savedObserverPresetId,
  type ObserverBrokerForm,
} from '../observerConfig';

export interface ObserverPickOption {
  /** Picker id: a built-in preset id or `saved:<id>`. */
  id: string;
  label: string;
  /** The broker URL, for a tooltip. */
  title?: string;
}

export interface ObserverPickGroups {
  featured: ObserverPickOption[];
  regional: ObserverPickOption[];
  saved: ObserverPickOption[];
}

function sameBroker(a: string, b: string): boolean {
  try {
    return observerBrokerFormKey(a) === observerBrokerFormKey(b);
  } catch {
    return false;
  }
}

export function useSavedObserverBrokerActions() {
  const { t } = useTranslation();
  const list = useSavedObserverBrokers();
  const create = useCreateSavedObserverBroker();
  const remove = useDeleteSavedObserverBroker();
  const [error, setError] = useState<string | null>(null);

  const groups: ObserverPickGroups = useMemo(
    () => ({
      featured: OBSERVER_BROKER_PRESETS.map((p) => ({ id: p.id, label: t(p.labelKey, p.labelFallback), title: p.url || undefined })),
      regional: OBSERVER_REGIONAL_BROKER_PRESETS.map((p) => ({ id: p.id, label: t(p.labelKey, p.labelFallback), title: p.url })),
      saved: list.presets.map((p) => ({ id: savedObserverPresetId(p.id), label: p.name, title: p.url })),
    }),
    [t, list.presets],
  );

  /** The saved broker with this row's URL, if any. */
  const savedFor = useCallback(
    (row: ObserverBrokerForm): SavedObserverBroker | undefined =>
      row.url.trim() ? list.presets.find((p) => sameBroker(p.url, row.url)) : undefined,
    [list.presets],
  );

  const saveRow = useCallback(
    async (row: ObserverBrokerForm): Promise<boolean> => {
      setError(null);
      try {
        await create.mutateAsync(savedObserverBrokerFromForm(row));
        return true;
      } catch (e) {
        setError(
          e instanceof ApiError && e.message
            ? e.message
            : t('meshcore.observer.saved_save_failed', 'Could not save this broker.'),
        );
        return false;
      }
    },
    [create, t],
  );

  const deleteSaved = useCallback(
    async (id: number): Promise<boolean> => {
      setError(null);
      try {
        await remove.mutateAsync(id);
        return true;
      } catch (e) {
        setError(
          e instanceof ApiError && e.message
            ? e.message
            : t('meshcore.observer.saved_delete_failed', 'Could not delete this saved broker.'),
        );
        return false;
      }
    },
    [remove, t],
  );

  return {
    canManage: list.canManage,
    saved: list.presets,
    groups,
    savedFor,
    saveRow,
    deleteSaved,
    busy: create.isPending || remove.isPending,
    error,
  };
}
