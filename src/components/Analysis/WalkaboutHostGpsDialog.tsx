/**
 * Admin-only host GPS setting for one source's Walkabout (#6604): browser
 * (default), gpsd over TCP, or a serial NMEA port on the MeshMonitor host.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../common/Modal';
import NumberInput from '../common/NumberInput';
import { useSaveWalkaboutHostGps } from '../../hooks/useWalkabout';
import {
  WALKABOUT_GPSD_DEFAULT_PORT,
  WALKABOUT_SERIAL_BAUDS,
  WALKABOUT_SERIAL_DEFAULT_BAUD,
  parseWalkaboutHostGpsConfig,
  type WalkaboutHostGpsConfig,
  type WalkaboutHostGpsProvider,
} from '../../utils/walkabout';
import styles from './WalkaboutReport.module.css';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  sourceId: string;
  current: WalkaboutHostGpsConfig | undefined;
}

export function WalkaboutHostGpsDialog({ isOpen, onClose, sourceId, current }: Props) {
  const { t } = useTranslation();
  const save = useSaveWalkaboutHostGps(sourceId);
  const [provider, setProvider] = useState<WalkaboutHostGpsProvider>('browser');
  const [host, setHost] = useState('localhost');
  const [port, setPort] = useState(WALKABOUT_GPSD_DEFAULT_PORT);
  const [path, setPath] = useState('/dev/ttyAMA0');
  const [baud, setBaud] = useState(WALKABOUT_SERIAL_DEFAULT_BAUD);
  const [error, setError] = useState<string | null>(null);

  // Seed from the stored setting each time the dialog opens.
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    const c = current ?? { provider: 'browser' as const };
    setProvider(c.provider);
    if (c.provider === 'gpsd') { setHost(c.host); setPort(c.port); }
    if (c.provider === 'serial') { setPath(c.path); setBaud(c.baud); }
  }, [isOpen, current]);

  const build = (): WalkaboutHostGpsConfig | null => {
    if (provider === 'gpsd') return parseWalkaboutHostGpsConfig({ provider, host, port });
    if (provider === 'serial') return parseWalkaboutHostGpsConfig({ provider, path, baud });
    return { provider: 'browser' };
  };

  const onSave = async () => {
    const cfg = build();
    if (!cfg) {
      setError(provider === 'gpsd'
        ? t('analysis.walkabout.host_gps_bad_gpsd', 'Enter a host name or IP and a port from 1 to 65535.')
        : t('analysis.walkabout.host_gps_bad_serial', 'Enter a device path under /dev/ (or COMn on Windows).'));
      return;
    }
    setError(null);
    try {
      await save.mutateAsync(cfg);
      onClose();
    } catch (err) {
      setError((err as Error)?.message || t('analysis.walkabout.host_gps_save_failed', 'Could not save the host GPS setting.'));
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('analysis.walkabout.host_gps_title', 'Host GPS for this source')}>
      <div className={styles.modalBody} data-testid="walkabout-host-gps-modal">
        <p className={styles.note}>
          {t('analysis.walkabout.host_gps_intro', 'Use a GPS attached to the MeshMonitor server instead of a phone. The server reads fixes itself, so the walkabout page does not need to stay open. Use this only when the GPS travels with this source radio.')}
        </p>
        <label className={styles.field}>
          {t('analysis.walkabout.host_gps_provider', 'Position from')}
          <select value={provider} onChange={(e) => setProvider(e.target.value as WalkaboutHostGpsProvider)} data-testid="walkabout-host-gps-provider">
            <option value="browser">{t('analysis.walkabout.host_gps_browser', 'Phone or browser only')}</option>
            <option value="gpsd">{t('analysis.walkabout.host_gps_gpsd', 'gpsd (TCP)')}</option>
            <option value="serial">{t('analysis.walkabout.host_gps_serial', 'Serial NMEA port')}</option>
          </select>
        </label>
        {provider === 'gpsd' && (
          <>
            <label className={styles.field}>
              {t('analysis.walkabout.host_gps_host', 'gpsd host')}
              <input type="text" value={host} onChange={(e) => setHost(e.target.value)} data-testid="walkabout-host-gps-host" />
            </label>
            <label className={styles.field}>
              {t('analysis.walkabout.host_gps_port', 'gpsd port')}
              <NumberInput integer min={1} max={65535} value={port} onChange={setPort} data-testid="walkabout-host-gps-port" />
            </label>
            <p className={styles.note}>
              {t('analysis.walkabout.host_gps_docker_gpsd', 'In Docker, localhost is the container. Use the host address (for example host.docker.internal) or run with host networking.')}
            </p>
          </>
        )}
        {provider === 'serial' && (
          <>
            <label className={styles.field}>
              {t('analysis.walkabout.host_gps_path', 'Device path')}
              <input type="text" value={path} onChange={(e) => setPath(e.target.value)} data-testid="walkabout-host-gps-path" />
            </label>
            <label className={styles.field}>
              {t('analysis.walkabout.host_gps_baud', 'Baud rate')}
              <select value={baud} onChange={(e) => setBaud(Number(e.target.value))} data-testid="walkabout-host-gps-baud">
                {WALKABOUT_SERIAL_BAUDS.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
            <p className={styles.note}>
              {t('analysis.walkabout.host_gps_serial_note', 'In Docker, map the device into the container. The port cannot be shared: stop gpsd if it already reads this device.')}
            </p>
          </>
        )}
        {error && <p className={styles.error} role="alert" data-testid="walkabout-host-gps-error">{error}</p>}
        <div className={styles.actions}>
          <button type="button" className={styles.primary} disabled={save.isPending} onClick={() => { void onSave(); }} data-testid="walkabout-host-gps-save">
            {t('analysis.walkabout.host_gps_save', 'Save')}
          </button>
          <button type="button" className={styles.secondary} onClick={onClose}>
            {t('analysis.walkabout.cancel', 'Cancel')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
