import { describe, it, expect } from 'vitest';
import { missingChannelDeletePermission } from './channelReadAccess';

const holding = (...granted: string[]) => (resource: string) => granted.includes(resource);

describe('missingChannelDeletePermission', () => {
  it('takes channel_N on a device channel', () => {
    expect(missingChannelDeletePermission(2, holding('channel_2'))).toBeUndefined();
    expect(missingChannelDeletePermission(2, holding('channel_database', 'messages'))).toBe('channel_2');
  });

  it('takes both channel_database and messages on a Channel Database channel', () => {
    expect(missingChannelDeletePermission(104, holding('channel_database', 'messages'))).toBeUndefined();
    expect(missingChannelDeletePermission(104, holding('messages'))).toBe('channel_database');
    expect(missingChannelDeletePermission(104, holding('channel_database'))).toBe('messages');
  });
});
