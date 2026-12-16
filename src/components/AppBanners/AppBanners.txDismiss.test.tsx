/**
 * @vitest-environment jsdom
 *
 * #6845: the Transmit Disabled banner can be dismissed per source. The
 * dismissal lasts until TX comes back on, and a header chip stands in for it.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AppBanners } from './AppBanners';
import { TxStatusChip } from './TxStatusChip';
import { DISMISSED_TX_BANNER_KEY_PREFIX, useTxBannerDismissal } from './useTxBannerDismissal';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});

/** What App.tsx does: one hook feeds the banner and the header chip. */
function Harness({
  sourceId,
  isTxDisabled,
  isUdpRelay = false,
  isMeshCore = false,
}: {
  sourceId: string | null;
  isTxDisabled: boolean;
  isUdpRelay?: boolean;
  isMeshCore?: boolean;
}) {
  const tx = useTxBannerDismissal(sourceId, isTxDisabled || isUdpRelay);
  return (
    <>
      {tx.dismissed && (isTxDisabled || isUdpRelay) && (
        <TxStatusChip isTxDisabled={isTxDisabled} isMeshCore={isMeshCore} onRestore={tx.restore} />
      )}
      <AppBanners
        isTxDisabled={isTxDisabled}
        isUdpRelay={isUdpRelay}
        isMeshCore={isMeshCore}
        txBannerDismissed={tx.dismissed}
        onDismissTxBanner={tx.dismiss}
        configIssues={[]}
        updateAvailable={false}
        latestVersion=""
        releaseUrl=""
        deploymentMethod="docker"
      />
    </>
  );
}

const dismissButton = () => screen.getByRole('button', { name: 'banners.tx_dismiss' });

describe('AppBanners — dismissable TX banner (#6845)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dismissing hides the banner, stores it per source and shows the RX-only chip', () => {
    render(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('tx-status-chip')).not.toBeInTheDocument();

    fireEvent.click(dismissButton());

    expect(screen.queryByTestId('tx-banner')).not.toBeInTheDocument();
    expect(localStorage.getItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a')).toBe('1');
    const chip = screen.getByTestId('tx-status-chip');
    expect(chip).toHaveTextContent('banners.tx_chip');
    expect(chip).toHaveAttribute('title', 'banners.tx_disabled');
  });

  it('stays hidden on a later mount for the same source', () => {
    localStorage.setItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a', '1');
    render(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.queryByTestId('tx-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('tx-status-chip')).toBeInTheDocument();
  });

  it('still shows the banner on another source', () => {
    const { rerender } = render(<Harness sourceId="src-a" isTxDisabled />);
    fireEvent.click(dismissButton());
    rerender(<Harness sourceId="src-b" isTxDisabled />);
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('tx-status-chip')).not.toBeInTheDocument();
    // Switching back keeps the first source's dismissal.
    rerender(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.queryByTestId('tx-banner')).not.toBeInTheDocument();
  });

  it('returns after TX goes on and then off again', () => {
    const { rerender } = render(<Harness sourceId="src-a" isTxDisabled />);
    fireEvent.click(dismissButton());
    rerender(<Harness sourceId="src-a" isTxDisabled={false} />);
    expect(localStorage.getItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a')).toBeNull();
    rerender(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
  });

  it('keeps the dismissal when TX first reads off, before status loads', () => {
    // useTxStatus reports false until its query loads; that is not "TX on".
    localStorage.setItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a', '1');
    const { rerender } = render(<Harness sourceId="src-a" isTxDisabled={false} />);
    rerender(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.queryByTestId('tx-banner')).not.toBeInTheDocument();
    expect(localStorage.getItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a')).toBe('1');
  });

  it('the chip brings the banner back', () => {
    render(<Harness sourceId="src-a" isTxDisabled />);
    fireEvent.click(dismissButton());
    fireEvent.click(screen.getByTestId('tx-status-chip'));
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
    expect(localStorage.getItem(DISMISSED_TX_BANNER_KEY_PREFIX + 'src-a')).toBeNull();
  });

  it('covers the UDP-relay and MeshCore variants', () => {
    const { unmount } = render(<Harness sourceId="src-a" isTxDisabled={false} isUdpRelay />);
    fireEvent.click(dismissButton());
    expect(screen.getByTestId('tx-status-chip')).toHaveTextContent('banners.tx_chip_udp_relay');
    unmount();
    render(<Harness sourceId="mc" isTxDisabled isMeshCore />);
    expect(screen.getByText('banners.receive_only_meshcore_short')).toBeInTheDocument();
    fireEvent.click(dismissButton());
    expect(screen.getByTestId('tx-status-chip')).toHaveAttribute('title', 'banners.receive_only_meshcore');
  });

  it('renders the one-line phone text alongside the full text', () => {
    render(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.getByText('banners.tx_disabled')).toBeInTheDocument();
    expect(screen.getByText('banners.tx_disabled_short')).toHaveAttribute('title', 'banners.tx_disabled');
  });

  it('does not crash when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { rerender } = render(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
    fireEvent.click(dismissButton());
    // Hidden for this session even though nothing was stored.
    expect(screen.queryByTestId('tx-banner')).not.toBeInTheDocument();
    rerender(<Harness sourceId="src-a" isTxDisabled={false} />);
    rerender(<Harness sourceId="src-a" isTxDisabled />);
    expect(screen.getByTestId('tx-banner')).toBeInTheDocument();
  });

  it('moves the banners below up when the TX banner is dismissed', () => {
    render(
      <AppBanners
        isTxDisabled
        txBannerDismissed
        isTransparentMode
        configIssues={[]}
        updateAvailable={false}
        latestVersion=""
        releaseUrl=""
        deploymentMethod="docker"
      />
    );
    expect(screen.getByTestId('transparent-mode-banner').getAttribute('style')).not.toContain('--banner-height');
  });

  it('has no close button when no dismiss handler is passed', () => {
    render(
      <AppBanners
        isTxDisabled
        configIssues={[]}
        updateAvailable={false}
        latestVersion=""
        releaseUrl=""
        deploymentMethod="docker"
      />
    );
    expect(screen.queryByRole('button', { name: 'banners.tx_dismiss' })).not.toBeInTheDocument();
  });
});
