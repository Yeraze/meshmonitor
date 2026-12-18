import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface SourceMultiSelectProps {
  sources: Array<{ id: string; name: string }>;
  value: string[];
  onChange: (next: string[]) => void;
}

export default function SourceMultiSelect({ sources, value, onChange }: SourceMultiSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = value.length === 0
    ? t('map.source_select.all', { total: sources.length })
    : t('map.source_select.selected', { count: value.length });

  function toggle(id: string) {
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  }

  return (
    <div className="map-analysis-source-select">
      <button type="button" onClick={() => setOpen((o) => !o)} className="map-analysis-pill">
        {label}
      </button>
      {open && (
        <div className="map-analysis-source-popover" role="dialog">
          {sources.map((s) => (
            <label key={s.id} className="map-analysis-source-row">
              <input
                type="checkbox"
                checked={value.includes(s.id)}
                onChange={() => toggle(s.id)}
              />
              {s.name}
            </label>
          ))}
          {value.length > 0 && (
            <button type="button" onClick={() => onChange([])}>{t('common.clear')}</button>
          )}
        </div>
      )}
    </div>
  );
}
