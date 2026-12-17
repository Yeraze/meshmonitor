/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EmojiPickerSheet from './EmojiPickerSheet';
import { addTapbackRecent, readTapbackRecents } from '../../utils/tapbackRecents';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/SettingsContext', () => ({ useSettings: () => ({ tapbackEmojis: [] }) }));

const set = [{ emoji: '👍', title: 'Up' }];

beforeEach(() => localStorage.clear());

describe('EmojiPickerSheet recents (#6858)', () => {
  it('shows recents not in the set and moves a picked one to the front', async () => {
    addTapbackRecent('🦊');
    addTapbackRecent('🚀');
    addTapbackRecent('👍');
    const onPick = vi.fn();
    render(<EmojiPickerSheet sends="Sends 1 tapback" onPick={onPick} onClose={vi.fn()} emojis={set} />);
    expect(screen.getByText('Recent')).not.toBeNull();
    expect(screen.queryAllByTitle('👍')).toHaveLength(0);
    await userEvent.click(screen.getByTitle('🦊'));
    expect(onPick).toHaveBeenCalledWith('🦊');
    expect(readTapbackRecents()[0]).toBe('🦊');
  });

  it('records a custom emoji', async () => {
    render(<EmojiPickerSheet sends="Sends 1 tapback" onPick={vi.fn()} onClose={vi.fn()} emojis={set} />);
    expect(screen.queryByText('Recent')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Custom emoji/ }));
    await userEvent.type(screen.getByPlaceholderText('Type or paste emoji...'), '🌮{Enter}');
    expect(readTapbackRecents()).toEqual(['🌮']);
  });
});
