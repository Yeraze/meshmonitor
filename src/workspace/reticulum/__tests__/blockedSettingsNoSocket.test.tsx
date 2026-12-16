/**
 * @vitest-environment jsdom
 *
 * Blocked destinations (#6743) lives in the device settings, which open no
 * socket (Ruling N). Unlike the other Reticulum tests this file leaves the
 * socket context real, so the page must render without a WebSocketProvider.
 */
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { RNS_URL, renderReticulum } from './renderReticulum';

describe('Reticulum blocked destinations without a socket', () => {
  it('shows the list, not the error page', async () => {
    renderReticulum(`${RNS_URL}/settings/blocked`, {
      fixtures: { 'GET /api/sources/:id/reticulum/blocked': () => ({ success: true, data: [] }) },
    });
    expect(await screen.findByText('No blocked destinations.', {}, { timeout: 8000 })).toBeInTheDocument();
  });
});
