/** @vitest-environment jsdom */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ObserverReportLine } from './ObserverReportLine';
import { mergeMeshCoreCopies } from '../../utils/meshcoreHeardBy';
import { parseMeshCoreObserverReport, type MeshCoreObserverReport } from '../../utils/meshcoreObserverReport';

vi.mock('react-i18next', () => {
  const t = (_k: string, o: string | { count: number; defaultValue: string }) =>
    typeof o === 'string' ? o : o.defaultValue.replace('{{count}}', String(o.count));
  return { useTranslation: () => ({ t }) };
});

describe('ObserverReportLine', () => {
  it('shows the count and the regions', () => {
    render(<ObserverReportLine report={{ count: 7, regions: [{ code: 'MCO', count: 4 }, { code: 'TPA', count: 3 }] }} />);
    expect(screen.getByTestId('mc-observer-report')).toHaveTextContent('Heard by 7 observers · MCO (4), TPA (3)');
  });
  it('leaves out an empty region list', () => {
    render(<ObserverReportLine report={{ count: 2, regions: [] }} />);
    expect(screen.getByTestId('mc-observer-report').textContent).toBe('Heard by 2 observers');
  });
  it('draws nothing without a result', () => {
    const { container } = render(<ObserverReportLine report={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('parseMeshCoreObserverReport', () => {
  it.each([null, '', 'x', '[]', '{"count":0}', '{"count":"3"}'])('reads %s as no report', (raw) => expect(parseMeshCoreObserverReport(raw)).toBeNull());
  it('drops bad regions', () =>
    expect(parseMeshCoreObserverReport('{"count":2,"regions":[{"code":"MCO","count":1},{"code":5},null]}')).toEqual({ count: 2, regions: [{ code: 'MCO', count: 1 }] }));
});

describe('mergeMeshCoreCopies', () => {
  type Copy = { id: string; heardBy?: Array<{ hash: string }>; observerReport?: MeshCoreObserverReport | null };
  const r = (count: number) => ({ count, regions: [] });
  it('keeps a stored count the live copy lacks, and takes a higher live one', () => {
    const live: Copy = { id: 'a' };
    expect(mergeMeshCoreCopies<Copy>({ id: 'a', observerReport: r(3) }, live).observerReport).toEqual(r(3));
    expect(mergeMeshCoreCopies<Copy>({ id: 'a', observerReport: r(3) }, { id: 'a', observerReport: r(5) }).observerReport).toEqual(r(5));
    expect(mergeMeshCoreCopies<Copy>(undefined, live)).toEqual(live);
  });
});
