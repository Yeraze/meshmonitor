/**
 * "Local network discovery" panel in the source edit form (#6010 Part 2).
 *
 * When MeshMonitor cannot announce a Virtual Node itself (the usual case is a
 * container on Docker's bridge network), this builds an Avahi service file for
 * the Docker host. Everything is generated in the browser; no new endpoint.
 * Hidden once the server reports the Virtual Node as announced.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import apiService from '../services/api';
import { logger } from '../utils/logger';
import { buildMeshtasticAnnouncement } from '../utils/virtualNodeMdns';
import { AVAHI_CHECK_COMMAND, buildAvahiInstallCommand, buildAvahiServiceFile } from '../utils/avahiServiceFile';
import { UiIcon } from './icons';
import { NumberInput } from './common/NumberInput';
import styles from './VirtualNodeDiscoveryPanel.module.css';
import { copyTextToClipboard } from '../utils/clipboard';

interface MdnsStatus {
  state: 'announced' | 'off' | 'unavailable';
  reason?: string;
}

interface VirtualNodeStatusEntry {
  sourceId: string;
  mdns?: MdnsStatus;
}

export interface VirtualNodeDiscoveryPanelProps {
  /** Saved source id; null while adding a source. */
  sourceId: string | null;
  sourceName: string;
  /** The Virtual Node port typed in the form. */
  vnPort: string;
}

const VirtualNodeDiscoveryPanel: React.FC<VirtualNodeDiscoveryPanelProps> = ({ sourceId, sourceName, vnPort }) => {
  const { t } = useTranslation();
  const [mdns, setMdns] = useState<MdnsStatus | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const formPort = parseInt(vnPort, 10);
  const [hostPort, setHostPort] = useState<number | null>(isNaN(formPort) ? null : formPort);
  const [copied, setCopied] = useState(false);

  // Follow the form's port until the user types a host port of their own.
  const [hostPortTouched, setHostPortTouched] = useState(false);
  useEffect(() => {
    if (!hostPortTouched) setHostPort(isNaN(formPort) ? null : formPort);
  }, [formPort, hostPortTouched]);

  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;
    void (async () => {
      // Independent: a failed status read must not cost the file its node id.
      const [vnStatus, srcStatus] = await Promise.allSettled([
        apiService.getVirtualNodeStatus() as Promise<{ sources?: VirtualNodeStatusEntry[] }>,
        apiService.get<{ nodeId?: string }>(`/api/sources/${encodeURIComponent(sourceId)}/status`),
      ]);
      if (cancelled) return;
      if (vnStatus.status === 'fulfilled') {
        setMdns(vnStatus.value.sources?.find((s) => s.sourceId === sourceId)?.mdns ?? null);
      } else {
        logger.debug('Virtual Node discovery status unavailable:', vnStatus.reason);
      }
      if (srcStatus.status === 'fulfilled') setNodeId(srcStatus.value?.nodeId ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  const port = hostPort ?? 0;
  const portValid = Number.isInteger(port) && port >= 1 && port <= 65535;

  const file = useMemo(() => {
    if (!portValid) return null;
    // TXT shortname uses the source name: the browser does not know the
    // radio's short name, which the in-process announcer uses when it can.
    const { name, txt } = buildMeshtasticAnnouncement({ sourceName, nodeId });
    return buildAvahiServiceFile({ type: 'meshtastic', name, port, txt, label: sourceName.trim() || 'MeshMonitor' });
  }, [sourceName, nodeId, port, portValid]);

  if (mdns?.state === 'announced') return null;

  const handleCopy = async () => {
    if (!file) return;
    try {
      if (!(await copyTextToClipboard(buildAvahiInstallCommand(file)))) throw new Error('Clipboard copy failed');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      logger.error('Could not copy the Avahi install command:', err);
    }
  };

  const handleDownload = () => {
    if (!file) return;
    const url = URL.createObjectURL(new Blob([file.xml], { type: 'application/xml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  // Open by default only when the server says it cannot announce by itself.
  const openByDefault = mdns?.reason === 'container' || mdns?.state === 'unavailable';

  return (
    <details className={styles.panel} open={openByDefault} data-testid="vn-discovery-panel">
      <summary className={styles.summary}>{t('source.form.vn_discovery_title', 'Local network discovery')}</summary>
      <p className={styles.text}>
        {t(
          'source.form.vn_discovery_intro',
          'A container on Docker\'s bridge network cannot announce itself on your network. Install this file on the Docker host and its Avahi service announces the Virtual Node instead.'
        )}
      </p>
      <label className={styles.field}>
        {t('source.form.vn_discovery_host_port', 'Host port')}
        <NumberInput
          className={`dashboard-form-input ${styles.portInput}`}
          integer
          min={1}
          max={65535}
          value={hostPort}
          onChange={(v) => {
            setHostPortTouched(true);
            setHostPort(v);
          }}
        />
      </label>
      <p className={styles.hint}>
        {t('source.form.vn_discovery_host_port_help', 'The port on the Docker host. Change it if your compose file maps a different one, for example 4405:4404.')}
      </p>
      <div className={styles.actions}>
        <button type="button" className="button" onClick={handleDownload} disabled={!file}>
          <UiIcon name="download" size={16} />
          {t('source.form.vn_discovery_download', 'Download file')}
        </button>
        <button type="button" className="button" onClick={handleCopy} disabled={!file}>
          <UiIcon name={copied ? 'check' : 'copy'} size={16} />
          {copied ? t('common.copied', 'Copied') : t('source.form.vn_discovery_copy', 'Copy install command')}
        </button>
      </div>
      <p className={styles.hint}>
        {t('source.form.vn_discovery_check', 'Check it on the host with:')} <code>{AVAHI_CHECK_COMMAND}</code>
      </p>
      <p className={styles.hint}>
        {t(
          'source.form.vn_discovery_static',
          'The file does not update itself. If you rename the source, change the port or turn the Virtual Node off, generate it again or delete it from /etc/avahi/services/.'
        )}{' '}
        <a className={styles.link} href="https://meshmonitor.org/configuration/virtual-node#network-discovery" target="_blank" rel="noopener noreferrer">
          {t('source.form.vn_discovery_help_link', 'Help')}
        </a>
      </p>
    </details>
  );
};

export default VirtualNodeDiscoveryPanel;
