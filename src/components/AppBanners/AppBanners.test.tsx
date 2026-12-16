/**
 * @vitest-environment jsdom
 *
 * AppBanners — TX/config-issue warning banners plus the update-available
 * banner. Auto-upgrade execution UI (upgrade progress, circuit-breaker
 * banner) was retired in v4.13; only detection/notification remains.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  AppBanners,
  DISMISSED_CONFIG_ISSUE_KEY_PREFIX,
  DISMISSED_UPDATE_VERSION_KEY,
  type DeploymentMethod,
} from './AppBanners';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  const t = (key: string, opts?: string | Record<string, unknown>) => {
    if (typeof opts === 'string') return opts;
    if (opts && typeof opts === 'object' && 'version' in opts) {
      return `${key}:${(opts as { version: string }).version}`;
    }
    return key;
  };
  return createReactI18nextMock(t);
});

const baseProps = {
  isTxDisabled: false,
  configIssues: [],
  updateAvailable: true,
  latestVersion: '5.0.0',
  releaseUrl: 'https://github.com/Yeraze/meshmonitor/releases/tag/v5.0.0',
};

function renderBanners(deploymentMethod: DeploymentMethod, overrides: Partial<typeof baseProps> = {}) {
  return render(
    <AppBanners {...baseProps} {...overrides} deploymentMethod={deploymentMethod} />
  );
}

describe('AppBanners — update banner', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('is hidden when updateAvailable is false', () => {
    renderBanners('docker', { updateAvailable: false });
    expect(screen.queryByText(/banners\.update_available/)).not.toBeInTheDocument();
  });

  it('renders the update banner with the release link when updateAvailable is true', () => {
    renderBanners('docker');
    expect(screen.getByText(/banners\.update_available:5\.0\.0/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /banners\.view_release_notes/ });
    expect(link).toHaveAttribute('href', baseProps.releaseUrl);
  });

  it('shows docker-specific instructions when expanded', () => {
    renderBanners('docker');
    fireEvent.click(screen.getByText('banners.update_show_details'));
    expect(screen.getByText('docker compose pull && docker compose up -d')).toBeInTheDocument();
    expect(screen.getByText(/banners\.update_docker_watchtower/)).toBeInTheDocument();
  });

  it('shows lxc-specific instructions when expanded', () => {
    renderBanners('lxc');
    fireEvent.click(screen.getByText('banners.update_show_details'));
    expect(screen.getByText('banners.update_lxc')).toBeInTheDocument();
  });

  it('shows kubernetes-specific instructions when expanded', () => {
    renderBanners('kubernetes');
    fireEvent.click(screen.getByText('banners.update_show_details'));
    expect(screen.getByText('banners.update_kubernetes')).toBeInTheDocument();
  });

  it('shows manual instructions with a docs link when expanded', () => {
    renderBanners('manual');
    fireEvent.click(screen.getByText('banners.update_show_details'));
    expect(screen.getByText(/banners\.update_manual/)).toBeInTheDocument();
    const guideLink = screen.getByRole('link', { name: 'banners.update_guide_link' });
    expect(guideLink).toHaveAttribute('href', 'https://yeraze.github.io/meshmonitor/configuration/updating');
  });

  it('details are collapsed by default', () => {
    renderBanners('docker');
    expect(screen.queryByText('docker compose pull && docker compose up -d')).not.toBeInTheDocument();
  });

  it('dismissing the banner persists the version in localStorage and hides it', () => {
    renderBanners('docker');
    expect(screen.getByText(/banners\.update_available:5\.0\.0/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'banners.update_dismiss' }));

    expect(localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY)).toBe('5.0.0');
    expect(screen.queryByText('banners.update_available:5.0.0')).not.toBeInTheDocument();
  });

  it('does not show the banner on mount if the current version was already dismissed', () => {
    localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, '5.0.0');
    renderBanners('docker');
    expect(screen.queryByText('banners.update_available:5.0.0')).not.toBeInTheDocument();
  });

  it('re-shows the banner when a newer version is available after a previous dismissal', () => {
    localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, '5.0.0');
    renderBanners('docker', { latestVersion: '5.1.0' });
    expect(screen.getByText(/banners\.update_available:5\.1\.0/)).toBeInTheDocument();
  });
});

describe('AppBanners — warning banners', () => {
  it('renders the TX disabled banner', () => {
    render(<AppBanners {...baseProps} updateAvailable={false} isTxDisabled deploymentMethod="docker" />);
    expect(screen.getByText(/^banners\.tx_disabled$/)).toBeInTheDocument();
  });

  // #4394: radio TX off + UDP Broadcast on — sends still reach the mesh through a
  // LAN peer, so the banner must explain the relay instead of claiming the device
  // cannot send.
  it('renders the UDP-relay banner instead of the "cannot send" one', () => {
    render(
      <AppBanners {...baseProps} updateAvailable={false} isTxDisabled={false} isUdpRelay deploymentMethod="docker" />
    );
    expect(screen.getByText(/^banners\.tx_disabled_udp_relay$/)).toBeInTheDocument();
  });

  it('shows no TX banner when TX is fine and there is no relay', () => {
    render(<AppBanners {...baseProps} updateAvailable={false} isTxDisabled={false} deploymentMethod="docker" />);
    expect(screen.queryByText(/banners\.tx_disabled/)).not.toBeInTheDocument();
  });

  // #4547 Phase 2 WP5: MeshCore has no LoRa Configuration screen, so a
  // receive-only MeshCore source gets the MeshCore-worded banner instead of
  // the Meshtastic "LoRa configuration" copy.
  it('renders the MeshCore receive-only banner when isMeshCore is true', () => {
    render(
      <AppBanners {...baseProps} updateAvailable={false} isTxDisabled isMeshCore deploymentMethod="docker" />
    );
    expect(screen.getByText(/^banners\.receive_only_meshcore$/)).toBeInTheDocument();
    expect(screen.queryByText(/^banners\.tx_disabled$/)).not.toBeInTheDocument();
  });

  it('renders the unchanged Meshtastic banner when isMeshCore is false/omitted', () => {
    render(<AppBanners {...baseProps} updateAvailable={false} isTxDisabled deploymentMethod="docker" />);
    expect(screen.getByText(/^banners\.tx_disabled$/)).toBeInTheDocument();
    expect(screen.queryByText(/banners\.receive_only_meshcore/)).not.toBeInTheDocument();
  });

  it('renders a config issue banner with a docs link', () => {
    render(
      <AppBanners
        {...baseProps}
        updateAvailable={false}
        deploymentMethod="docker"
        configIssues={[
          { type: 'cookie_secure', severity: 'error', message: 'Cookie is insecure', docsUrl: 'https://example.com/docs' },
        ]}
      />
    );
    expect(screen.getByText(/Cookie is insecure/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /banners\.learn_more/ });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
  });
});

describe('AppBanners — LoRa transparent mode banner (#6181)', () => {
  it('renders the warning when isTransparentMode is true', () => {
    render(<AppBanners {...baseProps} updateAvailable={false} isTransparentMode deploymentMethod="docker" />);
    const banner = screen.getByTestId('transparent-mode-banner');
    expect(banner).toHaveTextContent('banners.transparent_mode');
    expect(banner.getAttribute('style')).not.toContain('--banner-height');
  });

  it('renders nothing when isTransparentMode is false or omitted', () => {
    const { unmount } = render(
      <AppBanners {...baseProps} updateAvailable={false} isTransparentMode={false} deploymentMethod="docker" />
    );
    expect(screen.queryByTestId('transparent-mode-banner')).not.toBeInTheDocument();
    unmount();
    render(<AppBanners {...baseProps} updateAvailable={false} deploymentMethod="docker" />);
    expect(screen.queryByTestId('transparent-mode-banner')).not.toBeInTheDocument();
  });

  it('stacks below the TX banner and pushes the config issue banners down', () => {
    render(
      <AppBanners
        {...baseProps}
        updateAvailable={false}
        isTxDisabled
        isTransparentMode
        deploymentMethod="docker"
        configIssues={[
          { type: 'cookie_secure', severity: 'error', message: 'Cookie is insecure', docsUrl: 'https://example.com/docs' },
        ]}
      />
    );
    expect(screen.getByTestId('transparent-mode-banner').getAttribute('style')).toContain('var(--banner-height) * 1');
    const issue = screen.getByText(/Cookie is insecure/).closest('.warning-banner') as HTMLElement;
    expect(issue.getAttribute('style')).toContain('var(--banner-height) * 2');
  });
});

describe('AppBanners — dismissing config issue banners (#6642)', () => {
  const cookieIssue = {
    type: 'cookie_secure',
    severity: 'error' as const,
    message: 'Cookie is insecure',
    docsUrl: 'https://example.com/docs',
  };

  beforeEach(() => {
    localStorage.clear();
  });

  function renderIssues(configIssues: (typeof cookieIssue)[], updateAvailable = false) {
    return render(
      <AppBanners {...baseProps} updateAvailable={updateAvailable} deploymentMethod="docker" configIssues={configIssues} />
    );
  }

  it('hides the banner and stores the dismissed message per issue type', () => {
    renderIssues([cookieIssue]);
    fireEvent.click(screen.getByRole('button', { name: 'banners.config_dismiss' }));
    expect(screen.queryByText(/Cookie is insecure/)).not.toBeInTheDocument();
    expect(localStorage.getItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + 'cookie_secure')).toBe('Cookie is insecure');
  });

  it('stays hidden on a later mount', () => {
    localStorage.setItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + 'cookie_secure', 'Cookie is insecure');
    renderIssues([cookieIssue]);
    expect(screen.queryByText(/Cookie is insecure/)).not.toBeInTheDocument();
  });

  it('shows again when the issue message changes', () => {
    localStorage.setItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + 'cookie_secure', 'old message');
    renderIssues([cookieIssue]);
    expect(screen.getByText(/Cookie is insecure/)).toBeInTheDocument();
  });

  it('moves the update banner up when an issue is dismissed', () => {
    const { container } = renderIssues([cookieIssue], true);
    expect(container.querySelector('.update-banner')!.getAttribute('style')).toContain('var(--banner-height) * 1');
    fireEvent.click(screen.getByRole('button', { name: 'banners.config_dismiss' }));
    expect(container.querySelector('.update-banner')!.getAttribute('style')).not.toContain('--banner-height');
  });
});
