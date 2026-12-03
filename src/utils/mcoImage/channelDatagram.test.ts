import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Connection, Constants } from '@liamcottle/meshcore.js';
import { base91Decode } from './base91.js';
import { decodeMcoImageText } from './decode.js';
import {
  buildSendChannelDataFrame,
  decodeMcoChannelDatagram,
  encodeMcoChannelDatagram,
  MCO_ADVANCED_DATA_TYPE,
  MESHCORE_MAX_GROUP_DATA_LENGTH,
} from './channelDatagram.js';

const IM3_SAMPLE = 'im3:2nTxb8bL@u#f!+~Xv(}LpQrfRJ+tBMPKr*JTvu0t6EbJbeD"%qhto7o)L(:>=5Mf%u}"[7EE%MACq%H"EA';

interface Im4Fixture {
  text: string;
  result: 'ok' | 'invalid' | 'unsupported';
}
const im4Entries = (
  JSON.parse(readFileSync(new URL('./__fixtures__/v4-reference-fixtures.json', import.meta.url), 'utf8')) as {
    entries: Im4Fixture[];
  }
).entries;
// A small valid v4 picture that fits a datagram with a name.
const IM4_SAMPLE = im4Entries.find(e => e.result === 'ok' && base91Decode(e.text.slice(4)).length <= 120)!.text;

const enc = new TextEncoder();

/** MCO Advanced envelope: varuint name length | name | subtypeVersion | body. */
function envelope(name: string, subtypeVersion: number, body: Uint8Array): Uint8Array {
  const nameBytes = enc.encode(name);
  return Uint8Array.from([nameBytes.length, ...nameBytes, subtypeVersion, ...body]);
}

/** RESP_CODE_CHANNEL_DATA_RECV as firmware MyMesh.cpp onChannelDataRecv writes it. */
function channelDataRecvFrame(opts: { snrX4: number; channelIdx: number; pathLen: number; dataType: number; data: Uint8Array }): Uint8Array {
  return Uint8Array.from([
    0x1b,
    opts.snrX4 & 0xff,
    0, 0, // reserved
    opts.channelIdx,
    opts.pathLen,
    opts.dataType & 0xff,
    opts.dataType >> 8,
    opts.data.length,
    ...opts.data,
  ]);
}

describe('decodeMcoChannelDatagram (#6680)', () => {
  it('turns a v4 (0x14) envelope into the im4: text', () => {
    const body = base91Decode(IM4_SAMPLE.slice(4));
    const out = decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, envelope('Alice', 0x14, body));
    expect(out).toEqual({ senderName: 'Alice', text: IM4_SAMPLE });
    expect(decodeMcoImageText(out!.text)?.format).toBe('im4');
  });

  it('turns a v3 (0x13) envelope into the im3: text, subtype byte included', () => {
    const payload = base91Decode(IM3_SAMPLE.slice(4)); // 0x13 | body
    expect(payload[0]).toBe(0x13);
    const out = decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, envelope('Bob', 0x13, payload.subarray(1)));
    expect(out).toEqual({ senderName: 'Bob', text: IM3_SAMPLE });
    expect(decodeMcoImageText(out!.text)?.width).toBe(48);
  });

  it('keeps an empty sender name and a UTF-8 name', () => {
    const body = base91Decode(IM4_SAMPLE.slice(4));
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, envelope('', 0x14, body))?.senderName).toBe('');
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, envelope('Zoë 📡', 0x14, body))?.senderName).toBe('Zoë 📡');
  });

  it.each([
    ['another data_type', 0x0100, envelope('A', 0x14, Uint8Array.of(1, 2, 3, 4, 5))],
    ['MCMP subtype', MCO_ADVANCED_DATA_TYPE, envelope('A', 0x20, Uint8Array.of(1, 2, 3, 4, 5))],
    ['MCOimg unknown revision', MCO_ADVANCED_DATA_TYPE, envelope('A', 0x15, Uint8Array.of(1, 2, 3, 4, 5))],
    ['empty', MCO_ADVANCED_DATA_TYPE, new Uint8Array(0)],
    ['name runs past the end', MCO_ADVANCED_DATA_TYPE, Uint8Array.of(40, 0x41, 0x14, 1)],
    ['truncated varuint', MCO_ADVANCED_DATA_TYPE, Uint8Array.of(0x80)],
    ['six-byte varuint', MCO_ADVANCED_DATA_TYPE, Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x00, 0x14, 1)],
    ['invalid UTF-8 name', MCO_ADVANCED_DATA_TYPE, Uint8Array.of(1, 0xff, 0x14, 1, 2, 3, 4, 5)],
    ['body too short for a picture', MCO_ADVANCED_DATA_TYPE, envelope('A', 0x14, Uint8Array.of(1))],
    ['over the firmware limit', MCO_ADVANCED_DATA_TYPE, envelope('A', 0x14, new Uint8Array(170))],
  ])('rejects %s', (_label, dataType, data) => {
    expect(decodeMcoChannelDatagram(dataType, data)).toBeNull();
  });

  it('reads the picture from a raw 0x1B companion frame via meshcore.js', async () => {
    const body = base91Decode(IM4_SAMPLE.slice(4));
    const frame = channelDataRecvFrame({
      snrX4: -22, // -5.5 dB
      channelIdx: 2,
      pathLen: 0x41, // flooded, 2-byte hashes, 1 hop
      dataType: MCO_ADVANCED_DATA_TYPE,
      data: envelope('Alice', 0x14, body),
    });
    const conn: any = new (Connection as any)();
    // The library's emitter delivers on a timer.
    const got: any = await new Promise(resolve => {
      conn.once(Constants.ResponseCodes.ChannelDataRecv, resolve);
      conn.onFrameReceived(frame);
    });
    expect(Constants.ResponseCodes.ChannelDataRecv).toBe(27);
    expect(got).toMatchObject({ snr: -5.5, channelIdx: 2, pathLen: 0x41, dataType: 0x0120 });
    expect(decodeMcoChannelDatagram(got.dataType, got.data)).toEqual({ senderName: 'Alice', text: IM4_SAMPLE });
  });
});

describe('encodeMcoChannelDatagram (#6680 send)', () => {
  it('builds the v4 (0x14) envelope for an im4: text and decodes back to it', () => {
    const out = encodeMcoChannelDatagram(IM4_SAMPLE, 'Alice');
    expect(out).not.toBeNull();
    expect(Array.from(out!)).toEqual(Array.from(envelope('Alice', 0x14, base91Decode(IM4_SAMPLE.slice(4)))));
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, out)).toEqual({ senderName: 'Alice', text: IM4_SAMPLE });
  });

  it('keeps the 0x13 byte of an im3: payload as the subtype byte', () => {
    const out = encodeMcoChannelDatagram(IM3_SAMPLE, 'Bob');
    const payload = base91Decode(IM3_SAMPLE.slice(4));
    expect(Array.from(out!)).toEqual(Array.from(envelope('Bob', 0x13, payload.subarray(1))));
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, out)?.text).toBe(IM3_SAMPLE);
  });

  it('allows an empty sender name and trims surrounding space', () => {
    const out = encodeMcoChannelDatagram(`  ${IM3_SAMPLE}\n`, '');
    expect(out![0]).toBe(0);
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, out)).toEqual({ senderName: '', text: IM3_SAMPLE });
  });

  it('writes a two-byte varuint for a 128-byte name', () => {
    const name = 'n'.repeat(128);
    // A tiny v4 body so the 128-byte name still fits in 165 bytes.
    const tiny = im4Entries.find(e => e.result === 'ok' && base91Decode(e.text.slice(4)).length <= 30)!.text;
    const out = encodeMcoChannelDatagram(tiny, name);
    expect(out).not.toBeNull();
    expect([out![0], out![1]]).toEqual([0x80, 0x01]);
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, out)).toEqual({ senderName: name, text: tiny });
  });

  it('returns null for plain text, a picture with extra words, or one over 165 bytes', () => {
    expect(encodeMcoChannelDatagram('hello world', 'A')).toBeNull();
    expect(encodeMcoChannelDatagram(`${IM3_SAMPLE} hi`, 'A')).toBeNull();
    expect(encodeMcoChannelDatagram(IM3_SAMPLE, 'x'.repeat(MESHCORE_MAX_GROUP_DATA_LENGTH))).toBeNull();
  });

  it('builds the CMD_SEND_CHANNEL_DATA flood frame [62][ch][0xFF][type LE][payload]', async () => {
    const frame = buildSendChannelDataFrame(3, MCO_ADVANCED_DATA_TYPE, Uint8Array.from([1, 2, 3]));
    expect(Array.from(frame)).toEqual([62, 3, 0xff, 0x20, 0x01, 1, 2, 3]);
    // Same bytes as meshcore.js's own builder.
    const conn: any = new (Connection as any)();
    let written: Uint8Array | null = null;
    conn.sendToRadioFrame = async (b: Uint8Array) => {
      written = b;
    };
    await conn.sendCommandSendChannelData(3, 0xff, new Uint8Array(0), MCO_ADVANCED_DATA_TYPE, Uint8Array.from([1, 2, 3]));
    expect(Array.from(written as unknown as Uint8Array)).toEqual(Array.from(frame));
  });
});
