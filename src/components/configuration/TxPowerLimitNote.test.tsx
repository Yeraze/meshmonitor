/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key: string, o?: object) => (o ? `${key} ${JSON.stringify(o)}` : key);
  return { useTranslation: () => ({ t }) };
});

import { TxPowerLimitNote } from './TxPowerLimitNote';
import { maxTxPowerDbm, regionPowerLimitDbm } from './constants';

const NZ_865 = 11;
const JP = 5;
const UA_868 = 15;

describe('region transmit power limit (#6961)', () => {
  it('caps at the region limit, and at the protobuf limit when licensed or unknown', () => {
    expect(maxTxPowerDbm(JP, false)).toBe(13);
    expect(maxTxPowerDbm(JP, true)).toBe(36);
    expect(maxTxPowerDbm(NZ_865, false)).toBe(36);
    expect(regionPowerLimitDbm(UA_868)).toBeNull();
    expect(maxTxPowerDbm(UA_868, false)).toBe(36);
  });

  it('warns when the stored value is above the limit', () => {
    render(<TxPowerLimitNote region={JP} txPower={30} isLicensed={false} />);
    expect(screen.getByRole('alert').textContent).toContain('"limit":13');
  });

  it('does not warn at the limit, or for a licensed node', () => {
    const { rerender } = render(<TxPowerLimitNote region={JP} txPower={13} isLicensed={false} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<TxPowerLimitNote region={JP} txPower={30} isLicensed />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/tx_power_limit_licensed/)).toBeTruthy();
  });

  it('says nothing for a region with no known limit', () => {
    const { container } = render(<TxPowerLimitNote region={UA_868} txPower={30} isLicensed={false} />);
    expect(container.textContent).toBe('');
  });
});
