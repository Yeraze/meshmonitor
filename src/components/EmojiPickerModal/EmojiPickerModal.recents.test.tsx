/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EmojiPickerModal } from './EmojiPickerModal';
import {
  TAPBACK_RECENTS_KEY,
  TAPBACK_RECENTS_MAX,
  addTapbackRecent,
  readTapbackRecents,
} from '../../utils/tapbackRecents';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

interface Row { id: string }
const row: Row = { id: 'r1' };
const set = [{ emoji: '👍', title: 'Up' }];

beforeEach(() => localStorage.clear());

describe('tapbackRecents (#6858)', () => {
  it('keeps newest first, dedupes, and caps the list', () => {
    for (let i = 0; i < TAPBACK_RECENTS_MAX + 2; i++) addTapbackRecent(String.fromCodePoint(0x1f600 + i));
    addTapbackRecent('😃');
    const list = readTapbackRecents();
    expect(list).toHaveLength(TAPBACK_RECENTS_MAX);
    expect(list[0]).toBe('😃');
    expect(list.filter((e) => e === '😃')).toHaveLength(1);
  });

  it('survives corrupt storage', () => {
    localStorage.setItem(TAPBACK_RECENTS_KEY, '{not json');
    expect(readTapbackRecents()).toEqual([]);
  });
});

describe('EmojiPickerModal recents (#6858)', () => {
  it('records a custom emoji and offers it next time', async () => {
    const onSelect = vi.fn();
    const { unmount } = render(
      <EmojiPickerModal<Row> message={row} onSelectEmoji={onSelect} onClose={vi.fn()} customEmojis={set} />,
    );
    expect(screen.queryByText('Recent')).toBeNull();
    await userEvent.click(screen.getByTitle('Custom emoji'));
    await userEvent.type(screen.getByPlaceholderText('Type or paste emoji...'), '🦊{Enter}');
    expect(onSelect).toHaveBeenCalledWith('🦊', row);
    unmount();

    render(<EmojiPickerModal<Row> message={row} onSelectEmoji={onSelect} onClose={vi.fn()} customEmojis={set} />);
    expect(screen.getByText('Recent')).not.toBeNull();
    await userEvent.click(screen.getByTitle('🦊'));
    expect(onSelect).toHaveBeenLastCalledWith('🦊', row);
  });

  it('hides recents already in the set or not allowed', () => {
    addTapbackRecent('👍');
    addTapbackRecent('7');
    render(<EmojiPickerModal<Row> message={row} onSelectEmoji={vi.fn()} onClose={vi.fn()} customEmojis={set} />);
    expect(screen.queryByText('Recent')).toBeNull();
  });
});
