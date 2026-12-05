/**
 * @vitest-environment jsdom
 *
 * #6700: a draft that is one im3/im4/SPIP picture shows a preview card in
 * place of the text box, with Edit text and Remove.
 */
import React, { useRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});

// The real renderer lazy-loads a codec; a stub keeps these tests about the composer.
vi.mock('./McoImage/compose/McoImageComposeDialog', async () => {
  const React = await import('react');
  return {
    default: (p: { onChoose(t: string): void }) =>
      React.createElement('button', { onClick: () => p.onChoose(IM4_FOR_DIALOG) }, 'choose-image'),
  };
});

vi.mock('./McoImage/McoImage', async () => {
  const React = await import('react');
  return {
    McoImage: ({ payload }: { payload: string }) =>
      React.createElement('span', { 'data-testid': 'mco-image', 'data-payload': payload }),
  };
});

import MessageComposeInput from './MessageComposeInput';
import { base91Encode } from '../utils/mcoImage/base91';
import { ComposeDraftContext, createComposeDraftStore } from '../contexts/composeDraftStore';

const IM3 = 'im3:abcdef';
const IM4_FOR_DIALOG = 'im4:abcdefgh';
const IM4 = `im4:${base91Encode(Uint8Array.from({ length: 12 }, (_, i) => (i * 37 + 11) & 0xff))}`;
const SPIP = '3:yzyzyzyzy';

function setup(draft: string, opts: { disabled?: boolean; imageByteLimit?: number } = {}) {
  const store = createComposeDraftStore(draft);
  const onSend = vi.fn(() => store.set(''));
  const Host = () => {
    const ref = useRef<HTMLTextAreaElement>(null);
    return (
      <MessageComposeInput
        listId="t-list"
        textareaRef={ref}
        mentionCandidates={[]}
        homoglyphEnabled={false}
        placeholder="Say"
        disabled={opts.disabled ?? false}
        onSend={onSend}
        sendAriaLabel="Send"
        maxBytes={200}
        imageByteLimit={opts.imageByteLimit}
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

const preview = () => screen.queryByTestId('composer-image-preview');

describe('MessageComposeInput picture preview (#6700)', () => {
  it.each([
    ['im3', IM3],
    ['im4', IM4],
  ])('previews an %s draft with the MCOimg renderer', (_label, text) => {
    const { box, container } = setup(text);
    expect(preview()).not.toBeNull();
    expect(screen.getByTestId('mco-image').getAttribute('data-payload')).toBe(text);
    expect(box.hidden).toBe(true);
    // The byte counter still shows against the limit.
    expect(container.textContent).toContain(`${text.length}/200`);
  });

  it('previews a SPIP draft with the SPIP renderer', () => {
    const { box } = setup(`  ${SPIP}\n`);
    expect(preview()).not.toBeNull();
    expect(screen.getByTestId('spip-image')).toBeTruthy();
    expect(box.hidden).toBe(true);
  });

  it.each([
    ['plain text', 'hello there'],
    ['text with im4: mid-string', `look ${IM4}`],
    ['empty', ''],
  ])('shows the text box for %s', (_label, text) => {
    const { box } = setup(text);
    expect(preview()).toBeNull();
    expect(box.hidden).toBe(false);
  });

  it('Edit text reveals the text box with the raw string and focuses it', () => {
    const { box } = setup(IM4);
    fireEvent.click(screen.getByRole('button', { name: /Edit text/ }));
    expect(preview()).toBeNull();
    expect(box.hidden).toBe(false);
    expect(box.value).toBe(IM4);
    expect(document.activeElement).toBe(box);
  });

  it('stays in text mode while editing, and previews again once the draft empties', () => {
    const { box, store } = setup(IM4);
    fireEvent.click(screen.getByRole('button', { name: /Edit text/ }));
    fireEvent.change(box, { target: { value: `${IM4}x` } });
    fireEvent.change(box, { target: { value: IM4 } });
    expect(preview()).toBeNull();
    act(() => store.set(''));
    act(() => store.set(SPIP));
    expect(preview()).not.toBeNull();
  });

  it('Remove clears the draft and shows the empty text box', () => {
    const { box, store } = setup(IM3);
    fireEvent.click(screen.getByRole('button', { name: /Remove/ }));
    expect(store.get()).toBe('');
    expect(preview()).toBeNull();
    expect(box.hidden).toBe(false);
    expect(document.activeElement).toBe(box);
  });

  it('Send still sends the raw picture text', () => {
    const { onSend, store } = setup(IM4);
    let sent = '';
    onSend.mockImplementation(() => {
      sent = store.get();
      store.set('');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(sent).toBe(IM4);
  });

  it('disables Edit text and Remove with the composer', () => {
    setup(SPIP, { disabled: true });
    expect((screen.getByRole('button', { name: /Edit text/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Remove/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe('only a non-typed change shows the preview', () => {
    it('typing "2:okay" key by key keeps the text box visible and focused', async () => {
      const user = userEvent.setup();
      const { box, store } = setup('');
      await user.click(box);
      await user.keyboard('2:okay');
      expect(preview()).toBeNull();
      expect(box.hidden).toBe(false);
      expect(document.activeElement).toBe(box);
      expect(store.get()).toBe('2:okay');
    });

    it('typing an im4 string by hand keeps the text box', async () => {
      const user = userEvent.setup();
      const { box, store } = setup('');
      await user.click(box);
      await user.keyboard('im4:abcdefgh');
      expect(store.get()).toBe('im4:abcdefgh');
      expect(preview()).toBeNull();
      expect(document.activeElement).toBe(box);
    });

    it('pasting an im4 picture shows the preview', async () => {
      const user = userEvent.setup();
      const { box, store } = setup('');
      await user.click(box);
      await user.paste(IM4);
      expect(store.get()).toBe(IM4);
      expect(preview()).not.toBeNull();
    });

    it('an insertFromPaste input event shows the preview', () => {
      const { box } = setup('');
      fireEvent.input(box, { target: { value: SPIP }, inputType: 'insertFromPaste' });
      expect(preview()).not.toBeNull();
    });

    it('inserting from the picture composer shows the preview', async () => {
      const { store } = setup('', { imageByteLimit: 200 });
      fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Insert image/ }));
      fireEvent.click(await screen.findByText('choose-image'));
      expect(store.get()).toBe(IM4_FOR_DIALOG);
      expect(preview()).not.toBeNull();
    });

    it('a draft set from outside while the box is unfocused shows the preview', () => {
      const { store } = setup('');
      act(() => store.set(IM3));
      expect(preview()).not.toBeNull();
    });
  });
});
