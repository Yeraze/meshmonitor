import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildResponderHostname, MdnsAnnouncer, type AnnounceRequest, type MdnsResponderLike } from './mdnsAnnouncer.js';

interface FakeService {
  options: any;
  advertise: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  updateTxt: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emit(event: string, value: string): void;
}

function makeResponder() {
  const services: FakeService[] = [];
  const responder = {
    createService: vi.fn((options: any) => {
      const listeners = new Map<string, (v: string) => void>();
      const service: FakeService = {
        options,
        advertise: vi.fn().mockResolvedValue(undefined),
        end: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn().mockResolvedValue(undefined),
        updateTxt: vi.fn(),
        on: vi.fn((event: string, cb: (v: string) => void) => { listeners.set(event, cb); }),
        emit: (event, value) => listeners.get(event)?.(value),
      };
      services.push(service);
      return service;
    }),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { responder, services };
}

const request = (over: Partial<AnnounceRequest> = {}): AnnounceRequest => ({
  key: 'src-1:meshtastic',
  type: 'meshtastic',
  name: 'Home Base (MM Virtual Node)',
  port: 4404,
  txt: { shortname: 'BASE (MM Virtual Node)', via: 'meshmonitor' },
  ...over,
});

describe('MdnsAnnouncer', () => {
  let fake: ReturnType<typeof makeResponder>;
  let factory: ReturnType<typeof vi.fn>;
  let announcer: MdnsAnnouncer;

  beforeEach(() => {
    fake = makeResponder();
    factory = vi.fn().mockResolvedValue(fake.responder as unknown as MdnsResponderLike);
    announcer = new MdnsAnnouncer({
      decision: { enabled: true },
      responderFactory: factory as any,
      hostname: 'meshmonitor-test',
      operationTimeoutMs: 50,
    });
  });

  it('announces a service and reports it', async () => {
    await announcer.announce(request());
    expect(fake.responder.createService).toHaveBeenCalledWith({
      name: 'Home Base (MM Virtual Node)',
      type: 'meshtastic',
      port: 4404,
      txt: { shortname: 'BASE (MM Virtual Node)', via: 'meshmonitor' },
      hostname: 'meshmonitor-test',
    });
    expect(fake.services[0].advertise).toHaveBeenCalledTimes(1);
    expect(announcer.getState('src-1:meshtastic')).toEqual({
      state: 'announced',
      serviceName: 'Home Base (MM Virtual Node)',
    });
  });

  it('checks stillValid when the request runs, and withdraws instead when it is false', async () => {
    await announcer.announce(request());
    let valid = true;
    const late = announcer.announce(request({ port: 4405, stillValid: () => valid }));
    valid = false; // the listener stopped while the request waited
    await late;
    expect(fake.services[0].end).toHaveBeenCalled();
    expect(fake.responder.createService).toHaveBeenCalledTimes(1);
    expect(announcer.getState('src-1:meshtastic').state).not.toBe('announced');
  });

  it('creates the responder once, on first use', async () => {
    expect(factory).not.toHaveBeenCalled();
    await announcer.announce(request());
    await announcer.announce(request({ key: 'src-2:meshtastic', name: 'Other (MM Virtual Node)', port: 4405 }));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(fake.services).toHaveLength(2);
  });

  it('passes the interface restriction to the responder', async () => {
    const a = new MdnsAnnouncer({ decision: { enabled: true }, responderFactory: factory as any, interfaceName: 'eth1' });
    await a.announce(request());
    expect(factory).toHaveBeenCalledWith({ interfaceName: 'eth1' });
  });

  it('does nothing for a request that matches what is announced', async () => {
    await announcer.announce(request());
    await announcer.announce(request());
    expect(fake.services).toHaveLength(1);
    expect(fake.services[0].updateTxt).not.toHaveBeenCalled();
  });

  it('updates TXT in place when only TXT changes', async () => {
    await announcer.announce(request());
    await announcer.announce(request({ txt: { shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor' } }));
    expect(fake.services).toHaveLength(1);
    expect(fake.services[0].updateTxt).toHaveBeenCalledWith({
      shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor',
    });
    expect(fake.services[0].end).not.toHaveBeenCalled();
    // And the new TXT is now the baseline: repeating it is a no-op.
    await announcer.announce(request({ txt: { shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor' } }));
    expect(fake.services[0].updateTxt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['name', { name: 'Renamed (MM Virtual Node)' }],
    ['port', { port: 4500 }],
  ])('withdraws and announces again when the %s changes', async (_label, change) => {
    await announcer.announce(request());
    await announcer.announce(request(change));
    expect(fake.services).toHaveLength(2);
    expect(fake.services[0].end).toHaveBeenCalledTimes(1);
    expect(fake.services[0].destroy).toHaveBeenCalledTimes(1);
    expect(fake.services[1].advertise).toHaveBeenCalledTimes(1);
  });

  it('withdraws with a goodbye and forgets the service', async () => {
    await announcer.announce(request());
    await announcer.withdraw('src-1:meshtastic');
    expect(fake.services[0].end).toHaveBeenCalledTimes(1);
    expect(announcer.getState('src-1:meshtastic')).toEqual({ state: 'off', reason: 'not-announced' });
  });

  it('withdrawing an unknown key is harmless', async () => {
    await expect(announcer.withdraw('nope')).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
  });

  it('applies calls in order: announce then withdraw ends withdrawn', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fake.responder.createService.mockImplementationOnce((options: any) => {
      const service: any = {
        options,
        advertise: vi.fn(() => gate),
        end: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn().mockResolvedValue(undefined),
        updateTxt: vi.fn(),
        on: vi.fn(),
      };
      fake.services.push(service);
      return service;
    });
    const announcing = announcer.announce(request());
    const withdrawing = announcer.withdraw('src-1:meshtastic');
    release();
    await Promise.all([announcing, withdrawing]);
    expect(fake.services[0].end).toHaveBeenCalledTimes(1);
    expect(announcer.getState('src-1:meshtastic').state).toBe('off');
  });

  it('records a failed announce as unavailable, without throwing, and cleans up', async () => {
    fake.responder.createService.mockImplementationOnce((options: any) => {
      const service: any = {
        options,
        advertise: vi.fn().mockRejectedValue(new Error('no multicast')),
        end: vi.fn(), destroy: vi.fn().mockResolvedValue(undefined), updateTxt: vi.fn(), on: vi.fn(),
      };
      fake.services.push(service);
      return service;
    });
    await expect(announcer.announce(request())).resolves.toBeUndefined();
    expect(announcer.getState('src-1:meshtastic')).toEqual({ state: 'unavailable', reason: 'error' });
    expect(fake.services[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('gives up on an announce that never finishes', async () => {
    fake.responder.createService.mockImplementationOnce((options: any) => {
      const service: any = {
        options,
        advertise: vi.fn(() => new Promise(() => {})),
        end: vi.fn(), destroy: vi.fn().mockResolvedValue(undefined), updateTxt: vi.fn(), on: vi.fn(),
      };
      fake.services.push(service);
      return service;
    });
    await announcer.announce(request());
    expect(announcer.getState('src-1:meshtastic').state).toBe('unavailable');
  });

  it('survives a responder that cannot be created, and retries next time', async () => {
    factory.mockRejectedValueOnce(new Error('EADDRINUSE 5353'));
    await announcer.announce(request());
    expect(announcer.getState('src-1:meshtastic').state).toBe('unavailable');
    await announcer.announce(request());
    expect(announcer.getState('src-1:meshtastic').state).toBe('announced');
  });

  it('reports the name the responder settled on after a conflict', async () => {
    await announcer.announce(request());
    fake.services[0].emit('name-change', 'Home Base (MM Virtual Node) (2)');
    expect(announcer.getState('src-1:meshtastic').serviceName).toBe('Home Base (MM Virtual Node) (2)');
  });

  it('withdrawAll says goodbye for every service and shuts the responder down', async () => {
    await announcer.announce(request());
    await announcer.announce(request({ key: 'src-2:meshtastic', name: 'Other (MM Virtual Node)', port: 4405 }));
    await announcer.withdrawAll();
    expect(fake.services[0].end).toHaveBeenCalledTimes(1);
    expect(fake.services[1].end).toHaveBeenCalledTimes(1);
    expect(fake.responder.shutdown).toHaveBeenCalledTimes(1);
    expect(announcer.getState('src-2:meshtastic').state).toBe('off');
  });

  describe('when the process does not announce', () => {
    it.each(['container', 'process-disabled'] as const)('reason %s: opens no socket and reports why', async (reason) => {
      const off = new MdnsAnnouncer({ decision: { enabled: false, reason }, responderFactory: factory as any });
      await off.announce(request());
      expect(factory).not.toHaveBeenCalled();
      expect(off.getState('src-1:meshtastic')).toEqual({ state: 'off', reason });
    });
  });
});

describe('buildResponderHostname', () => {
  it.each([
    ['proxmox-lxc', 'meshmonitor-proxmox-lxc'],
    ['Randalls-MacBook.local', 'meshmonitor-randalls-macbook'],
    ['DESKTOP_ABC 1', 'meshmonitor-desktop-abc-1'],
    ['', 'meshmonitor-host'],
  ])('%s -> %s', (machine, expected) => {
    expect(buildResponderHostname(machine)).toBe(expected);
  });

  it('fits in one DNS label', () => {
    expect(buildResponderHostname('h'.repeat(100)).length).toBeLessThanOrEqual(63);
  });
});
