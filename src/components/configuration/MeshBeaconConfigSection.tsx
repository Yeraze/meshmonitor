import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useSaveBar } from '../../hooks/useSaveBar';
import { useSectionBaseline } from '../../hooks/useSectionBaseline';
import { MODEM_PRESET_OPTIONS, REGION_OPTIONS } from './constants';
import BroadcastTargetsEditor from './BroadcastTargetsEditor';
import { MeshBeaconByteHint, MeshBeaconNotes } from './MeshBeaconHints';
import {
  MESH_BEACON_MIN_INTERVAL_SECS,
  MESH_BEACON_MESSAGE_MAX_BYTES,
  MESH_BEACON_OFFER_NAME_MAX_BYTES,
  MESH_BEACON_OFFER_PSK_MAX_BYTES,
  measureMeshBeacon,
  type BroadcastTarget,
} from '../admin-commands/useAdminCommandsState';
import type { Channel } from '../../types/device';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { ConfigSection } from '../shared/config/ConfigSection';

/**
 * MeshBeacon module config editor (firmware 2.8+, issue #3854).
 *
 * MeshBeacon lets a node periodically broadcast a short text message plus an
 * optional "offer" — a channel, region, and modem preset advertising another
 * mesh. Listening nodes deliver the text to their inbox and cache the offer for
 * the client app; firmware never auto-applies it.
 *
 * The wire message packs listen/broadcast/legacy-split into one `flags`
 * bitfield; this component works in three booleans and the parent packs them
 * (see packMeshBeaconFlags in admin-commands/useAdminCommandsState).
 *
 * Where the beacon is *transmitted* lives entirely in the Broadcast Targets
 * list. The single `broadcast_on_channel` / `broadcast_on_region` /
 * `broadcast_on_preset` fields were removed from the firmware and their tags
 * reserved (protobufs #1048 / firmware #11646); sending them now is a no-op the
 * device does not report (issue #5062).
 */
interface MeshBeaconConfigSectionProps {
  /** False disables every control: no configuration:write on this source (#5830). */
  canWrite?: boolean;
  listenEnabled: boolean;
  setListenEnabled: (value: boolean) => void;
  broadcastEnabled: boolean;
  setBroadcastEnabled: (value: boolean) => void;
  legacySplit: boolean;
  setLegacySplit: (value: boolean) => void;
  broadcastMessage: string;
  setBroadcastMessage: (value: string) => void;
  broadcastOfferChannelName: string;
  setBroadcastOfferChannelName: (value: string) => void;
  broadcastOfferChannelPsk: string;
  setBroadcastOfferChannelPsk: (value: string) => void;
  broadcastOfferChannelUseAead: boolean;
  setBroadcastOfferChannelUseAead: (value: boolean) => void;
  broadcastOfferRegion: number;
  setBroadcastOfferRegion: (value: number) => void;
  /** null = advertise no preset (the proto field is `optional`). */
  broadcastOfferPreset: number | null;
  setBroadcastOfferPreset: (value: number | null) => void;
  /** null = receivers derive the slot. */
  broadcastOfferFrequencySlot: number | null;
  setBroadcastOfferFrequencySlot: (value: number | null) => void;
  broadcastIntervalSecs: number;
  setBroadcastIntervalSecs: (value: number) => void;
  broadcastTargets: BroadcastTarget[];
  setBroadcastTargets: (value: BroadcastTarget[]) => void;
  /** The node's channel table, for the per-target channel slot picker. */
  channels?: Channel[];
  isDisabled: boolean;
  isSaving: boolean;
  /** Resolves true when the node accepted the save. */
  onSave: () => Promise<boolean>;
}

const MeshBeaconConfigSection: React.FC<MeshBeaconConfigSectionProps> = ({
  canWrite = true,
  listenEnabled,
  setListenEnabled,
  broadcastEnabled,
  setBroadcastEnabled,
  legacySplit,
  setLegacySplit,
  broadcastMessage,
  setBroadcastMessage,
  broadcastOfferChannelName,
  setBroadcastOfferChannelName,
  broadcastOfferChannelPsk,
  setBroadcastOfferChannelPsk,
  broadcastOfferChannelUseAead,
  setBroadcastOfferChannelUseAead,
  broadcastOfferRegion,
  setBroadcastOfferRegion,
  broadcastOfferPreset,
  setBroadcastOfferPreset,
  broadcastOfferFrequencySlot,
  setBroadcastOfferFrequencySlot,
  broadcastIntervalSecs,
  setBroadcastIntervalSecs,
  broadcastTargets,
  setBroadcastTargets,
  channels,
  isDisabled,
  isSaving,
  onSave
}) => {
  const { t } = useTranslation();

  const values = {
    listenEnabled, broadcastEnabled, legacySplit, broadcastMessage,
    broadcastOfferChannelName, broadcastOfferChannelPsk, broadcastOfferChannelUseAead,
    broadcastOfferRegion, broadcastOfferPreset, broadcastOfferFrequencySlot, broadcastIntervalSecs,
    broadcastTargets
  };
  const { baseline, hasChanges, commit } = useSectionBaseline(values);

  const resetChanges = useCallback(() => {
    setListenEnabled(baseline.listenEnabled);
    setBroadcastEnabled(baseline.broadcastEnabled);
    setLegacySplit(baseline.legacySplit);
    setBroadcastMessage(baseline.broadcastMessage);
    setBroadcastOfferChannelName(baseline.broadcastOfferChannelName);
    setBroadcastOfferChannelPsk(baseline.broadcastOfferChannelPsk);
    setBroadcastOfferChannelUseAead(baseline.broadcastOfferChannelUseAead);
    setBroadcastOfferRegion(baseline.broadcastOfferRegion);
    setBroadcastOfferPreset(baseline.broadcastOfferPreset);
    setBroadcastOfferFrequencySlot(baseline.broadcastOfferFrequencySlot);
    setBroadcastIntervalSecs(baseline.broadcastIntervalSecs);
    setBroadcastTargets(baseline.broadcastTargets);
  }, [baseline, setListenEnabled, setBroadcastEnabled, setLegacySplit, setBroadcastMessage,
    setBroadcastOfferChannelName, setBroadcastOfferChannelPsk, setBroadcastOfferChannelUseAead,
    setBroadcastOfferRegion, setBroadcastOfferPreset, setBroadcastOfferFrequencySlot, setBroadcastIntervalSecs,
    setBroadcastTargets]);

  const handleSave = async () => {
    if (await onSave()) commit(values);
  };

  const { messageBytes, nameBytes, pskBytes, tooLong } = measureMeshBeacon(values);

  const numberScope = useNumberInputScope();
  useSaveBar({
    id: 'meshbeacon-config',
    sectionName: t('meshbeacon_config.title', 'MeshBeacon'),
    // Block the save bar on an over-length field rather than letting the
    // server 400 it — the byte count is right next to the field.
    hasChanges: hasChanges && !isDisabled && !tooLong,
    isSaving,
    onSave: handleSave,
    onDismiss: resetChanges,
    numberScope
  });

  const subGroupStyle = {
    marginLeft: '1rem',
    paddingLeft: '1rem',
    borderLeft: '2px solid var(--color-surface-hover)',
    marginBottom: '1rem'
  };

  const subGroupTitleStyle = {
    fontSize: '0.9rem',
    fontWeight: 600 as const,
    color: 'var(--color-text)',
    marginBottom: '0.5rem',
    marginTop: '0.75rem'
  };

  return (
    <NumberInputScope scope={numberScope}>
    <ConfigSection canWrite={canWrite} title={t('meshbeacon_config.title', 'MeshBeacon')}>

      {isDisabled && (
        <div style={{
          padding: '1rem',
          backgroundColor: 'var(--color-surface)',
          borderRadius: '0.5rem',
          color: 'var(--color-text-subtle)',
          fontStyle: 'italic',
          marginBottom: '1rem'
        }}>
          {t('meshbeacon_config.unsupported', 'Unsupported by this device — the MeshBeacon module is not in any released Meshtastic firmware yet (it is only on the development branch for 2.8). Saving here would not persist on the device. It requires firmware 2.8 or newer.')}
        </div>
      )}

      <div style={isDisabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}>
        {/* Listen */}
        <div className="setting-item">
          <label htmlFor="meshBeaconListenEnabled" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              id="meshBeaconListenEnabled"
              type="checkbox"
              checked={listenEnabled}
              onChange={(e) => setListenEnabled(e.target.checked)}
              disabled={isDisabled}
              style={{ marginTop: '0.2rem', flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('meshbeacon_config.listen_enabled', 'Listen for beacons')}</div>
              <span className="setting-description">{t('meshbeacon_config.listen_enabled_description', 'Receive beacons from other nodes. The text goes to the local inbox; any offered channel or preset is cached for you to act on — firmware never applies it automatically.')}</span>
            </div>
          </label>
        </div>

        {/* Broadcast */}
        <div className="setting-item">
          <label htmlFor="meshBeaconBroadcastEnabled" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
            <input
              id="meshBeaconBroadcastEnabled"
              type="checkbox"
              checked={broadcastEnabled}
              onChange={(e) => setBroadcastEnabled(e.target.checked)}
              disabled={isDisabled}
              style={{ marginTop: '0.2rem', flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              <div>{t('meshbeacon_config.broadcast_enabled', 'Broadcast beacons')}</div>
              <span className="setting-description">{t('meshbeacon_config.broadcast_enabled_description', 'Periodically broadcast this node\'s beacon to the mesh.')}</span>
            </div>
          </label>
        </div>

        {/* An over-length field blocks Save, so keep it in view even with broadcast off. */}
        {(broadcastEnabled || isDisabled || tooLong) && (
          <>
            <div style={subGroupStyle}>
              <div style={subGroupTitleStyle}>{t('meshbeacon_config.broadcast_section', 'Broadcast Content')}</div>
              <MeshBeaconNotes />

              <div className="setting-item">
                <label htmlFor="meshBeaconBroadcastMessage">{t('meshbeacon_config.broadcast_message', 'Beacon Message')}</label>
                <input
                  id="meshBeaconBroadcastMessage"
                  type="text"
                  value={broadcastMessage}
                  onChange={(e) => setBroadcastMessage(e.target.value)}
                  disabled={isDisabled}
                  className="setting-input"
                  placeholder={t('meshbeacon_config.broadcast_message_placeholder', 'e.g. Welcome to the local mesh')}
                />
                <span className="setting-description">
                  {t('meshbeacon_config.broadcast_message_desc', 'Human-readable text sent with each beacon.')}
                  {' '}
                  <MeshBeaconByteHint used={messageBytes} max={MESH_BEACON_MESSAGE_MAX_BYTES} />
                </span>
              </div>

              <div className="setting-item">
                <label htmlFor="meshBeaconLegacySplit" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                  <input
                    id="meshBeaconLegacySplit"
                    type="checkbox"
                    checked={legacySplit}
                    onChange={(e) => setLegacySplit(e.target.checked)}
                    disabled={isDisabled}
                    style={{ marginTop: '0.2rem', flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div>{t('meshbeacon_config.legacy_split', 'Legacy split')}</div>
                    <span className="setting-description">{t('meshbeacon_config.legacy_split_desc', 'Send the text and the offer as two packets, so nodes that only decode text messages still see the text. Costs one extra transmission per beacon.')}</span>
                  </div>
                </label>
              </div>

            </div>

            <div style={subGroupStyle}>
              <div style={subGroupTitleStyle}>{t('meshbeacon_config.offer_section', 'Offered Network (optional)')}</div>

              <div className="setting-item">
                <label htmlFor="meshBeaconOfferChannelName">{t('meshbeacon_config.offer_channel_name', 'Offer Channel Name')}</label>
                <input
                  id="meshBeaconOfferChannelName"
                  type="text"
                  value={broadcastOfferChannelName}
                  onChange={(e) => setBroadcastOfferChannelName(e.target.value)}
                  disabled={isDisabled}
                  className="setting-input"
                />
                <span className="setting-description">{t('meshbeacon_config.offer_channel_name_desc', 'Channel advertised to listeners. Leave blank to advertise no channel.')}{' '}<MeshBeaconByteHint used={nameBytes} max={MESH_BEACON_OFFER_NAME_MAX_BYTES} /></span>
              </div>

              {broadcastOfferChannelName.trim().length > 0 && (
                <>
                  <div className="setting-item">
                    <label htmlFor="meshBeaconOfferChannelPsk">{t('meshbeacon_config.offer_channel_psk', 'Offer Channel PSK')}</label>
                    <input
                      id="meshBeaconOfferChannelPsk"
                      type="text"
                      value={broadcastOfferChannelPsk}
                      onChange={(e) => setBroadcastOfferChannelPsk(e.target.value)}
                      disabled={isDisabled}
                      className="setting-input"
                      placeholder={t('meshbeacon_config.offer_channel_psk_placeholder', 'base64, e.g. AQ==')}
                    />
                    <span className="setting-description">{t('meshbeacon_config.offer_channel_psk_desc', 'Base64 pre-shared key for the advertised channel. Anyone receiving the beacon can read this key.')}{' '}<MeshBeaconByteHint used={pskBytes} max={MESH_BEACON_OFFER_PSK_MAX_BYTES} /></span>
                  </div>
                  <div className="setting-item">
                    <label htmlFor="meshBeaconOfferChannelUseAead" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                      <input
                        id="meshBeaconOfferChannelUseAead"
                        type="checkbox"
                        checked={broadcastOfferChannelUseAead}
                        onChange={(e) => setBroadcastOfferChannelUseAead(e.target.checked)}
                        disabled={isDisabled}
                        style={{ marginTop: '0.2rem', flexShrink: 0 }}
                      />
                      <div style={{ flex: 1 }}>
                        <div>{t('meshbeacon_config.offer_channel_aead', 'Offered channel uses AEAD')}</div>
                        <span className="setting-description">{t('meshbeacon_config.offer_channel_aead_desc', 'Tells listeners the channel uses AES-CCM. Turn it on only if the channel itself uses AEAD. Joining needs firmware 2.8.1 or later, and older nodes cannot read the channel.')}</span>
                      </div>
                    </label>
                  </div>
                </>
              )}

              <div className="setting-item">
                <label htmlFor="meshBeaconOfferRegion">{t('meshbeacon_config.offer_region', 'Offer Region')}</label>
                <select
                  id="meshBeaconOfferRegion"
                  value={broadcastOfferRegion}
                  onChange={(e) => setBroadcastOfferRegion(parseInt(e.target.value) || 0)}
                  disabled={isDisabled}
                  className="setting-input"
                >
                  {REGION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <span className="setting-description">{t('meshbeacon_config.offer_region_desc', 'Region advertised alongside the preset.')}</span>
              </div>

              <div className="setting-item">
                <label htmlFor="meshBeaconOfferPreset">{t('meshbeacon_config.offer_preset', 'Offer Modem Preset')}</label>
                <select
                  id="meshBeaconOfferPreset"
                  value={broadcastOfferPreset === null ? '' : broadcastOfferPreset}
                  onChange={(e) => setBroadcastOfferPreset(e.target.value === '' ? null : parseInt(e.target.value))}
                  disabled={isDisabled}
                  className="setting-input"
                >
                  {/* Distinct from LONG_FAST (0): the proto field is optional, so
                      "none" and "LONG_FAST" say different things to listeners. */}
                  <option value="">{t('meshbeacon_config.offer_preset_none', 'None — advertise no preset')}</option>
                  {MODEM_PRESET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.name} — {option.description}</option>
                  ))}
                </select>
                <span className="setting-description">{t('meshbeacon_config.offer_preset_desc', 'Modem preset advertised with the region — tells listeners "there is a mesh on this preset".')}</span>
              </div>

              <div className="setting-item">
                <label htmlFor="meshBeaconOfferFrequencySlot">{t('meshbeacon_config.offer_frequency_slot', 'Offer Frequency Slot')}</label>
                <NumberInput
                  id="meshBeaconOfferFrequencySlot"
                  allowEmpty
                  integer
                  min={1}
                  value={broadcastOfferFrequencySlot}
                  onChange={setBroadcastOfferFrequencySlot}
                  disabled={isDisabled}
                  className="setting-input"
                  placeholder={t('meshbeacon_config.frequency_slot_auto', 'Automatic')}
                />
                <span className="setting-description">{t('meshbeacon_config.frequency_slot_desc', 'Frequency slot, counting from 1. Leave blank to let nodes work it out from the region, channel name and preset. The radio ignores a slot that does not fit the region and preset. Needs firmware 2.8.2 or newer.')}</span>
              </div>
            </div>

            <div style={subGroupStyle}>
              <div style={subGroupTitleStyle}>{t('meshbeacon_config.transmit_section', 'Transmit Settings')}</div>

              <div className="setting-item">
                <label htmlFor="meshBeaconInterval">{t('meshbeacon_config.interval', 'Broadcast Interval (seconds)')}</label>
                <NumberInput
                  id="meshBeaconInterval"
                  min={MESH_BEACON_MIN_INTERVAL_SECS}
                  integer
                  value={broadcastIntervalSecs}
                  onChange={setBroadcastIntervalSecs}
                  disabled={isDisabled}
                  className="setting-input"
                />
                <span className="setting-description">{t('meshbeacon_config.interval_desc', 'How often to broadcast. Firmware enforces a minimum of 3600 seconds (1 hour) and rejects lower values, so a shorter interval will not persist on the device.')}</span>
              </div>

              <BroadcastTargetsEditor
                targets={broadcastTargets}
                onChange={setBroadcastTargets}
                disabled={isDisabled}
                channels={channels}
              />
            </div>
          </>
        )}
      </div>
    </ConfigSection>
    </NumberInputScope>
  );
};

export default MeshBeaconConfigSection;
