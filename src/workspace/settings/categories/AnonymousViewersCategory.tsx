/**
 * In MeshMonitor › Anonymous viewers: today's per-source switch
 * (AnonMqttConsentSection) that hides, from signed-out viewers, nodes that
 * reached this source over MQTT with "OK to MQTT" off and were never heard
 * here over RF. Writes `anonHideMqttNoConsent?sourceId=` as you go. The
 * server applies it to every signed-out viewer, whether or not public-instance
 * mode is on. Nothing here sends on the mesh.
 */
import { useTranslation } from 'react-i18next';
import { ANON_HIDE_MQTT_NO_CONSENT_SETTING, isAnonHideFlagOn } from '../../../utils/mqttConsentFilter';
import SettingGroup from '../kit/SettingGroup';
import { AutosavePage, AutoToggle } from './autosave';
import { bool01 } from './autosaveValues';

export default function AnonymousViewersCategory() {
  const { t } = useTranslation();
  return (
    <AutosavePage>
      <SettingGroup>
        <AutoToggle
          k={ANON_HIDE_MQTT_NO_CONSENT_SETTING}
          id="anonymous-viewers.anonHideMqttNoConsent"
          label={t('settings.anon_mqtt_consent.label', 'Hide nodes without MQTT consent from signed-out viewers')}
          help={t('settings.anon_mqtt_consent.description')}
          parse={isAnonHideFlagOn}
          serialize={bool01.serialize}
          scoped
        />
      </SettingGroup>
    </AutosavePage>
  );
}
