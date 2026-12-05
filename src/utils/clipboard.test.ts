/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { copyTextToClipboard } from './clipboard.js';

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

describe('copyTextToClipboard', () => {
  afterEach(() => {
    setClipboard(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses navigator.clipboard when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    expect(await copyTextToClipboard('abc')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('abc');
  });

  it('writes a text/plain ClipboardItem when write() and ClipboardItem exist (#6699)', async () => {
    class FakeClipboardItem {
      constructor(public items: Record<string, Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ write, writeText });
    expect(await copyTextToClipboard('im4:^>"')).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    const [item] = write.mock.calls[0][0] as FakeClipboardItem[];
    expect(Object.keys(item.items)).toEqual(['text/plain']);
    expect(await item.items['text/plain'].text()).toBe('im4:^>"');
  });

  it('falls back to writeText when ClipboardItem is missing', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ write, writeText });
    expect(await copyTextToClipboard('abc')).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('abc');
  });

  it('falls back to writeText when write() rejects', async () => {
    vi.stubGlobal('ClipboardItem', class {
      constructor(public items: Record<string, Blob>) {}
    });
    const write = vi.fn().mockRejectedValue(new Error('NotAllowed'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ write, writeText });
    expect(await copyTextToClipboard('abc')).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('abc');
  });

  it('falls back to execCommand when writeText rejects', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('no')) });
    document.execCommand = vi.fn().mockReturnValue(true);
    expect(await copyTextToClipboard('abc')).toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });

  it('uses execCommand when there is no clipboard, and removes the textarea', async () => {
    setClipboard(undefined);
    document.execCommand = vi.fn().mockReturnValue(true);
    expect(await copyTextToClipboard('abc')).toBe(true);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false when execCommand fails', async () => {
    setClipboard(undefined);
    document.execCommand = vi.fn().mockReturnValue(false);
    expect(await copyTextToClipboard('abc')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false when execCommand throws', async () => {
    setClipboard(undefined);
    document.execCommand = vi.fn(() => {
      throw new Error('boom');
    });
    expect(await copyTextToClipboard('abc')).toBe(false);
  });
});
