// @vitest-environment jsdom
/**
 * Mesh-controlled names must render as text in Leaflet divIcon html (#6651).
 * Leaflet assigns `html` through innerHTML, so each test parses the produced
 * html the same way and checks no injected element appears.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('leaflet', () => ({
  default: {
    divIcon: vi.fn((opts: unknown) => opts),
    icon: vi.fn(),
  },
}));

import { createNodeIcon, createAtakContactIcon } from './markerIcons';

const PAYLOAD = '<img src=x onerror=alert(1)>';

function parse(icon: unknown): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = (icon as { html: string }).html;
  return el;
}

function expectInert(icon: unknown) {
  const el = parse(icon);
  expect(el.querySelector('img')).toBeNull();
  expect(el.textContent).toContain(PAYLOAD);
}

describe('marker icon html escaping (#6651)', () => {
  it('official pin style: short name renders as text', () => {
    expectInert(createNodeIcon({ hops: 1, shortName: PAYLOAD, pinStyle: 'official', nodeNum: 1234 }));
  });

  it('meshmonitor pin style: short-name label renders as text', () => {
    expectInert(createNodeIcon({ hops: 1, shortName: PAYLOAD, showLabel: true }));
  });

  it('meshcore variant: name pill renders as text (MeshCore and Reticulum names)', () => {
    expectInert(createNodeIcon({ variant: 'meshcore', labelName: PAYLOAD }));
  });

  it('ATAK contact: callsign renders as text', () => {
    expectInert(createAtakContactIcon({ color: '#00ffff', callsign: PAYLOAD, stale: false }));
  });

  it('does not double-escape an ordinary name', () => {
    const el = parse(createNodeIcon({ hops: 1, shortName: 'A&B', showLabel: true }));
    expect(el.textContent).toContain('A&B');
    expect(el.textContent).not.toContain('&amp;');
  });
});
