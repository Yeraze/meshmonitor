/**
 * @vitest-environment jsdom
 *
 * #6586 phase 3: the composer's "Insert image" entry in the + menu.
 */
import React, { useRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';

const PAYLOAD = 'MCOimg-test-payload';
vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});

// The lazy dialog is WP3's; here it only reports the props it got and
// hands back a fixed payload.
vi.mock('./McoImage/compose/McoImageComposeDialog', async () => {
  const React = await import('react');
  return {
    default: (p: { limit: number; draftNotEmpty: boolean; onChoose(t: string): void; onClose(): void; channelDataSenderName?: string }) =>
      React.createElement(
        'div',
        {
          role: 'dialog',
          'data-limit': String(p.limit),
          'data-draft': String(p.draftNotEmpty),
          'data-channel-data': String(p.channelDataSenderName ?? ''),
        },
        React.createElement('button', { onClick: () => p.onChoose(PAYLOAD) }, 'choose-image'),
      ),
  };
});

import MessageComposeInput from './MessageComposeInput';
import { base91Encode } from '../utils/mcoImage/base91';
import { ComposeDraftContext, createComposeDraftStore } from '../contexts/composeDraftStore';

function setup(props: { imageByteLimit?: number; disabled?: boolean; draft?: string; imageChannelDataSenderName?: string; maxBytes?: number } = {}) {
  const store = createComposeDraftStore(props.draft ?? '');
  const onSend = vi.fn();
  const Host = () => {
    const ref = useRef<HTMLTextAreaElement>(null);
    return (
      <MessageComposeInput
        listId="t-list"
        textareaRef={ref}
        mentionCandidates={[]}
        homoglyphEnabled={false}
        placeholder="Say"
        disabled={props.disabled ?? false}
        disabledTitle="TX off"
        onSend={onSend}
        sendAriaLabel="Send"
        imageByteLimit={props.imageByteLimit}
        imageChannelDataSenderName={props.imageChannelDataSenderName}
        maxBytes={props.maxBytes}
        blockSendOverLimit
      />
    );
  };
  const utils = render(
    <ComposeDraftContext.Provider value={store}>
      <Host />
    </ComposeDraftContext.Provider>,
  );
  const box = utils.container.querySelector('textarea.message-input') as HTMLTextAreaElement;
  return { ...utils, store, onSend, box };
}

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

describe('MessageComposeInput insert image', () => {
  it('has no + menu without imageByteLimit', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Insert' })).toBeNull();
  });

  it('shows Insert image in the + menu when imageByteLimit is set', () => {
    setup({ imageByteLimit: 200 });
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Insert image/ })).toBeTruthy();
  });

  it('opens the dialog with the limit and the draft state', async () => {
    setup({ imageByteLimit: 151, draft: 'hello' });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg.getAttribute('data-limit')).toBe('151');
    expect(dlg.getAttribute('data-draft')).toBe('true');
  });

  it('reports an empty draft as not-needing-replace', async () => {
    setup({ imageByteLimit: 200, draft: '   ' });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    expect((await screen.findByRole('dialog')).getAttribute('data-draft')).toBe('false');
  });

  it('choosing replaces the draft, closes the dialog and focuses the box', async () => {
    const { store, box } = setup({ imageByteLimit: 200, draft: 'old text' });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    fireEvent.click(await screen.findByText('choose-image'));
    expect(store.get()).toBe(PAYLOAD);
    expect(box.value).toBe(PAYLOAD);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it('send passes exactly the payload on', async () => {
    const { onSend, store } = setup({ imageByteLimit: 200 });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    fireEvent.click(await screen.findByText('choose-image'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(store.get()).toBe(PAYLOAD);
  });

  it('disables the + button with the composer', () => {
    setup({ imageByteLimit: 200, disabled: true });
    expect((screen.getByRole('button', { name: 'Insert' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Insert' }).getAttribute('title')).toBe('TX off');
  });

  it('tells the dialog when a picture leaves as MeshCore channel data (#6680)', async () => {
    setup({ imageByteLimit: 126, imageChannelDataSenderName: 'Bob' });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    expect((await screen.findByRole('dialog')).getAttribute('data-channel-data')).toBe('Bob');
  });

  it('keeps the text hint by default, as on Meshtastic (#6680)', async () => {
    setup({ imageByteLimit: 200 });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
    expect((await screen.findByRole('dialog')).getAttribute('data-channel-data')).toBe('');
  });

  describe('byte counter for a picture draft (#6680)', () => {
    // 145-byte body: 183 chars of text, 150 bytes of group data under "Bob".
    const body = Uint8Array.from({ length: 145 }, (_, i) => (i * 37 + 11) & 0xff);
    const PIC = `im4:${base91Encode(body)}`;
    const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;

    it('counts a picture as group data against 165 on a channel-data conversation', () => {
      const { container } = setup({ maxBytes: 155, imageChannelDataSenderName: 'Bob', draft: PIC });
      expect(container.textContent).toContain('150/165');
      expect(sendButton().disabled).toBe(false);
    });

    it('counts the same picture as text against the text limit elsewhere', () => {
      const { container } = setup({ maxBytes: 155, draft: PIC });
      expect(container.textContent).toContain(`${PIC.length}/155`);
      expect(sendButton().disabled).toBe(true);
    });

    it('counts ordinary text as text on a channel-data conversation', () => {
      const { container } = setup({ maxBytes: 155, imageChannelDataSenderName: 'Bob', draft: 'hello' });
      expect(container.textContent).toContain('5/155');
    });
  });
});
