/**
 * @vitest-environment jsdom
 *
 * #6644: "Mark all as read" bumps `scrollToBottomSignal`, and the stream
 * scrolls its list to the newest message. The value seen at mount never scrolls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

import { MeshCoreMessageStream } from './MeshCoreMessageStream';
import type { MeshCoreMessage } from './hooks/useMeshCore';

const SELF = 'a'.repeat(64);
const msg: MeshCoreMessage = {
  id: 'm1',
  fromPublicKey: 'b'.repeat(64),
  toPublicKey: 'channel-0',
  text: 'hello',
  timestamp: Date.UTC(2026, 11, 1, 12, 0, 0),
};

describe('MeshCoreMessageStream scrollToBottomSignal (#6644)', () => {
  // jsdom lacks Element.scrollTo; install a mock and restore after.
  const original = Element.prototype.scrollTo;
  let scrollSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    scrollSpy = vi.fn();
    Element.prototype.scrollTo = scrollSpy as unknown as typeof Element.prototype.scrollTo;
  });

  afterEach(() => {
    Element.prototype.scrollTo = original;
  });

  const renderStream = (signal?: number) => (
    <MeshCoreMessageStream messages={[msg]} selfPublicKey={SELF} onSend={async () => true} scrollToBottomSignal={signal} />
  );

  it('does not scroll on mount, even with a non-zero signal', () => {
    render(renderStream(3));
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('scrolls the list to the bottom each time the signal changes', () => {
    const { rerender } = render(renderStream(0));
    rerender(renderStream(0));
    expect(scrollSpy).not.toHaveBeenCalled();

    rerender(renderStream(1));
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy.mock.instances[0]).toBe(document.querySelector('.meshcore-message-list'));
    expect(scrollSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));

    rerender(renderStream(2));
    expect(scrollSpy).toHaveBeenCalledTimes(2);
  });
});
