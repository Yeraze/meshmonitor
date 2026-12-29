import React, { useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import {
  MODEM_PRESET_OPTIONS,
  REGION_OPTIONS,
  femLnaModeOptionsFor,
  isAmateurRadioRegion,
  getLegalPresetOptions,
  getPresetIllegalReason,
  getRecipeIllegalReason,
  LORA_CUSTOM_RECIPES,
  maxTxPowerDbm,
  UNKNOWN_MODEM_PRESET,
  type LoRaCustomRecipe
} from './constants';
import { TxPowerLimitNote } from './TxPowerLimitNote';
import { MODEM_PRESET_NAMES } from '../../utils/loraFrequency';
import { useSaveBar } from '../../hooks/useSaveBar';
import { useSectionBaseline } from '../../hooks/useSectionBaseline';
import styles from './LoRaConfigSection.module.css';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { ConfigSection } from '../shared/config/ConfigSection';

interface LoRaConfigSectionProps {
  /** False disables every control: no configuration:write on this source (#5830). */
  canWrite?: boolean;
  usePreset: boolean;
  modemPreset: number;
  /**
   * Raw preset the radio reported when it could not be resolved. Set together
   * with modemPreset === UNKNOWN_MODEM_PRESET (#5547).
   */
  unknownModemPresetName?: string | null;
  /**
   * Connected node's firmware version. Below 2.8 the 2.8-only presets are
   * hidden; 2.8+ or unknown applies the firmware region preset lists (#5547).
   */
  firmwareVersion?: string | null;
  bandwidth: number;
  spreadFactor: number;
  codingRate: number;
  frequencyOffset: number;
  overrideFrequency: number;
  region: number;
  hopLimit: number;
  txPower: number;
  /** Licensed (HAM) owner: the firmware skips the region power limit. */
  isLicensed?: boolean;
  channelNum: number;
  femLnaMode: number;
  sx126xRxBoostedGain: boolean;
  ignoreMqtt: boolean;
  configOkToMqtt: boolean;
  txEnabled: boolean;
  overrideDutyCycle: boolean;
  paFanDisabled: boolean;
  setUsePreset: (value: boolean) => void;
  setModemPreset: (value: number) => void;
  setBandwidth: (value: number) => void;
  setSpreadFactor: (value: number) => void;
  setCodingRate: (value: number) => void;
  setFrequencyOffset: (value: number) => void;
  setOverrideFrequency: (value: number) => void;
  setRegion: (value: number) => void;
  setHopLimit: (value: number) => void;
  setTxPower: (value: number) => void;
  setChannelNum: (value: number) => void;
  setFemLnaMode: (value: number) => void;
  setSx126xRxBoostedGain: (value: boolean) => void;
  setIgnoreMqtt: (value: boolean) => void;
  setConfigOkToMqtt: (value: boolean) => void;
  setTxEnabled: (value: boolean) => void;
  setOverrideDutyCycle: (value: boolean) => void;
  setPaFanDisabled: (value: boolean) => void;
  /**
   * #6181: LoRaConfig.transparent_mode as the device reports it. Read-only:
   * MeshMonitor cannot turn it on, and a save keeps the device's value.
   */
  transparentMode?: boolean;
  isSaving: boolean;
  /** Resolves true when the node accepted the save. */
  onSave: () => Promise<boolean>;
  /** Bumped when the page reloads config from the node (#5797). */
  configVersion?: number;
}

const LoRaConfigSection: React.FC<LoRaConfigSectionProps> = ({
  canWrite = true,
  configVersion,
  usePreset,
  modemPreset,
  unknownModemPresetName = null,
  firmwareVersion = null,
  bandwidth,
  spreadFactor,
  codingRate,
  frequencyOffset,
  overrideFrequency,
  region,
  hopLimit,
  txPower,
  isLicensed = false,
  channelNum,
  femLnaMode,
  sx126xRxBoostedGain,
  ignoreMqtt,
  configOkToMqtt,
  txEnabled,
  overrideDutyCycle,
  paFanDisabled,
  setUsePreset,
  setModemPreset,
  setBandwidth,
  setSpreadFactor,
  setCodingRate,
  setFrequencyOffset,
  setOverrideFrequency,
  setRegion,
  setHopLimit,
  setTxPower,
  setChannelNum,
  setFemLnaMode,
  setSx126xRxBoostedGain,
  setIgnoreMqtt,
  setConfigOkToMqtt,
  setTxEnabled,
  setOverrideDutyCycle,
  setPaFanDisabled,
  transparentMode = false,
  isSaving,
  onSave
}) => {
  const { t } = useTranslation();
  const [isPresetDropdownOpen, setIsPresetDropdownOpen] = useState(false);

  // Filter the modem-preset picker to presets legal for the selected region and
  // the radio's firmware (issue #3924 Part 1, #5547). The currently selected
  // preset is always retained so the picker reflects the device state; if it
  // would otherwise be hidden, currentPresetIssue drives a warning instead.
  const legalPresetOptions = useMemo(
    () => getLegalPresetOptions(region, modemPreset, firmwareVersion),
    [region, modemPreset, firmwareVersion]
  );
  const hasFilteredPresets = legalPresetOptions.length < MODEM_PRESET_OPTIONS.length;
  const presetIsUnknown = modemPreset === UNKNOWN_MODEM_PRESET;
  const currentPresetIssue = presetIsUnknown
    ? null
    : getPresetIllegalReason(region, modemPreset, firmwareVersion);
  const currentPresetOption = MODEM_PRESET_OPTIONS.find(opt => opt.value === modemPreset);
  const currentPresetName = presetIsUnknown
    ? t('lora_config.preset_unknown_name', { name: unknownModemPresetName ?? '?' })
    : currentPresetOption?.name ?? MODEM_PRESET_NAMES[modemPreset] ?? t('lora_config.preset_unknown_name', { name: String(modemPreset) });

  // Custom-parameter recipe loader (#5548): picking a recipe opens an in-page
  // confirm; only confirming writes BW/SF/CR.
  const [pendingRecipe, setPendingRecipe] = useState<LoRaCustomRecipe | null>(null);
  const handleRecipeSelect = useCallback((id: string) => {
    const recipe = LORA_CUSTOM_RECIPES.find(r => r.id === id);
    if (!recipe || getRecipeIllegalReason(region, recipe, firmwareVersion)) {
      setPendingRecipe(null);
      return;
    }
    setPendingRecipe(recipe);
  }, [region, firmwareVersion]);
  const applyPendingRecipe = useCallback(() => {
    if (!pendingRecipe) return;
    // Re-check: the region may have changed while the confirm was open.
    if (getRecipeIllegalReason(region, pendingRecipe, firmwareVersion)) {
      setPendingRecipe(null);
      return;
    }
    setBandwidth(pendingRecipe.bandwidthKHz);
    setSpreadFactor(pendingRecipe.spreadFactor);
    setCodingRate(pendingRecipe.codingRate);
    setPendingRecipe(null);
  }, [pendingRecipe, region, firmwareVersion, setBandwidth, setSpreadFactor, setCodingRate]);

  // What the node holds; moves on a successful save or a reload (#5797)
  const values = {
    usePreset, modemPreset, bandwidth, spreadFactor, codingRate, frequencyOffset,
    overrideFrequency, region, hopLimit, txPower, channelNum, femLnaMode, sx126xRxBoostedGain,
    ignoreMqtt, configOkToMqtt, txEnabled, overrideDutyCycle, paFanDisabled
  };
  const { baseline, hasChanges, commit } = useSectionBaseline(values, { reseedKey: configVersion });

  // Reset to initial values (for SaveBar dismiss)
  const resetChanges = useCallback(() => {
    setUsePreset(baseline.usePreset);
    setModemPreset(baseline.modemPreset);
    setBandwidth(baseline.bandwidth);
    setSpreadFactor(baseline.spreadFactor);
    setCodingRate(baseline.codingRate);
    setFrequencyOffset(baseline.frequencyOffset);
    setOverrideFrequency(baseline.overrideFrequency);
    setRegion(baseline.region);
    setHopLimit(baseline.hopLimit);
    setTxPower(baseline.txPower);
    setChannelNum(baseline.channelNum);
    setFemLnaMode(baseline.femLnaMode);
    setSx126xRxBoostedGain(baseline.sx126xRxBoostedGain);
    setIgnoreMqtt(baseline.ignoreMqtt);
    setConfigOkToMqtt(baseline.configOkToMqtt);
    setTxEnabled(baseline.txEnabled);
    setOverrideDutyCycle(baseline.overrideDutyCycle);
    setPaFanDisabled(baseline.paFanDisabled);
  }, [baseline, setUsePreset, setModemPreset, setBandwidth, setSpreadFactor, setCodingRate,
      setFrequencyOffset, setOverrideFrequency, setRegion, setHopLimit, setTxPower,
      setChannelNum, setFemLnaMode, setSx126xRxBoostedGain, setIgnoreMqtt, setConfigOkToMqtt,
      setTxEnabled, setOverrideDutyCycle, setPaFanDisabled]);

  // Move the baseline only when the node took the save
  const handleSave = async () => {
    if (await onSave()) commit(values);
  };

  // Danger-confirm on the true->false TX transition (#4294). Enabling never prompts,
  // and cancelling the confirm leaves the checkbox checked.
  const handleTxEnabledChange = useCallback((checked: boolean) => {
    if (!checked && txEnabled) {
      if (!window.confirm(t('lora_config.tx_disable_confirm'))) {
        return;
      }
    }
    setTxEnabled(checked);
  }, [txEnabled, setTxEnabled, t]);

  // Register with SaveBar
  const numberScope = useNumberInputScope();
  useSaveBar({
    id: 'lora-config',
    sectionName: t('lora_config.title'),
    hasChanges,
    isSaving,
    onSave: handleSave,
    onDismiss: resetChanges,
    numberScope
  });

  return (
    <NumberInputScope scope={numberScope}>
    <ConfigSection canWrite={canWrite} title={t('lora_config.title')} docsUrl="https://meshmonitor.org/features/device#lora-radio-configuration">
      <div className="setting-item">
        <label htmlFor="usePreset" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="usePreset"
            type="checkbox"
            checked={usePreset}
            onChange={(e) => setUsePreset(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.use_preset')}</div>
            <span className="setting-description">{t('lora_config.use_preset_description')}</span>
          </div>
        </label>
      </div>
      {usePreset && (
        <div className="setting-item">
          <label htmlFor="modemPreset">
            {t('lora_config.modem_preset')}
            <span className="setting-description">{t('lora_config.modem_preset_description')}</span>
          </label>
          <div style={{ position: 'relative' }}>
            <div
              onClick={() => setIsPresetDropdownOpen(!isPresetDropdownOpen)}
              className="setting-input config-custom-dropdown"
              style={{
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '0.75rem',
                minHeight: '60px',
                width: '800px'
              }}
            >
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 'bold', fontSize: '1.1em', color: '#fff', marginBottom: '0.4rem' }}>
                  {currentPresetName}
                </div>
                <div style={{ fontSize: '0.9em', color: '#ddd', marginBottom: '0.2rem', lineHeight: '1.4' }}>
                  {currentPresetOption?.description || ''}
                </div>
                <div style={{ fontSize: '0.85em', color: '#bbb', fontStyle: 'italic', lineHeight: '1.4' }}>
                  {currentPresetOption?.params || ''}
                </div>
              </div>
              <span style={{ fontSize: '1.2em', marginLeft: '1rem', flexShrink: 0 }}><UiIcon name={isPresetDropdownOpen ? 'chevronUp' : 'chevronDown'} /></span>
            </div>
            {isPresetDropdownOpen && (
              <div
                className="config-custom-dropdown-menu"
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  width: '800px',
                  backgroundColor: 'white',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  maxHeight: '400px',
                  overflowY: 'auto',
                  zIndex: 1000,
                  boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
                }}
              >
                {legalPresetOptions.map(option => (
                  <div
                    key={option.value}
                    onClick={() => {
                      setModemPreset(option.value);
                      setIsPresetDropdownOpen(false);
                    }}
                    style={{
                      padding: '0.75rem 1rem',
                      cursor: 'pointer',
                      borderBottom: '1px solid #eee',
                      backgroundColor: option.value === modemPreset ? '#e3f2fd' : 'white',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseEnter={(e) => {
                      if (option.value !== modemPreset) {
                        e.currentTarget.style.backgroundColor = '#f5f5f5';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (option.value !== modemPreset) {
                        e.currentTarget.style.backgroundColor = 'white';
                      }
                    }}
                  >
                    <div style={{ fontWeight: 'bold', fontSize: '1em', color: '#000', marginBottom: '0.3rem' }}>
                      {option.name}
                    </div>
                    <div style={{ fontSize: '0.9em', color: '#333', marginBottom: '0.2rem', lineHeight: '1.4' }}>
                      {option.description}
                    </div>
                    <div style={{ fontSize: '0.85em', color: '#555', fontStyle: 'italic', lineHeight: '1.4' }}>
                      {option.params}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {hasFilteredPresets && (
            <span className="setting-description" style={{ marginTop: '0.4rem', display: 'block' }}>
              {t('lora_config.preset_filtered_note')}
            </span>
          )}
          {presetIsUnknown && (
            <div role="alert" className={styles.presetWarning} data-testid="lora-preset-warning">
              <UiIcon name="alert" />
              <span>{t('lora_config.preset_unknown_warning', { name: unknownModemPresetName ?? '?' })}</span>
            </div>
          )}
          {currentPresetIssue && (
            <div role="alert" className={styles.presetWarning} data-testid="lora-preset-warning">
              <UiIcon name="alert" />
              <span>{t(`lora_config.preset_illegal_${currentPresetIssue}`, { name: currentPresetName })}</span>
            </div>
          )}
        </div>
      )}
      {!usePreset && (
        <>
          <div className="setting-item">
            <label htmlFor="loraRecipe">
              {t('lora_config.recipe')}
              <span className="setting-description">{t('lora_config.recipe_description')}</span>
            </label>
            <select
              id="loraRecipe"
              value={pendingRecipe?.id ?? ''}
              onChange={(e) => handleRecipeSelect(e.target.value)}
              className={`setting-input ${styles.recipeSelect}`}
            >
              <option value="">{t('lora_config.recipe_placeholder')}</option>
              {LORA_CUSTOM_RECIPES.map(recipe => {
                const reason = getRecipeIllegalReason(region, recipe, firmwareVersion);
                const label = `${recipe.name} (BW ${recipe.bandwidthKHz} kHz, SF ${recipe.spreadFactor}, CR 4/${recipe.codingRate})`;
                return (
                  <option key={recipe.id} value={recipe.id} disabled={reason !== null}>
                    {reason ? `${label} - ${t(`lora_config.recipe_illegal_${reason}`)}` : label}
                  </option>
                );
              })}
            </select>
            {LORA_CUSTOM_RECIPES.some(r => getRecipeIllegalReason(region, r, firmwareVersion) !== null) && (
              <span className={`setting-description ${styles.recipeNote}`}>
                {t('lora_config.recipe_some_unavailable')}
              </span>
            )}
            {pendingRecipe && (
              <div role="alertdialog" aria-labelledby="loraRecipeConfirmTitle" className={styles.recipeConfirm} data-testid="lora-recipe-confirm">
                <p id="loraRecipeConfirmTitle" className={styles.recipeConfirmTitle}>
                  <UiIcon name="alert" />
                  {t('lora_config.recipe_confirm_title', { name: pendingRecipe.name })}
                </p>
                <ul className={styles.recipeConfirmList}>
                  <li>{t('lora_config.recipe_confirm_params', {
                    bandwidth: pendingRecipe.bandwidthKHz,
                    spreadFactor: pendingRecipe.spreadFactor,
                    codingRate: pendingRecipe.codingRate
                  })}</li>
                  <li>{t('lora_config.recipe_confirm_mesh')}</li>
                  <li>{t('lora_config.recipe_confirm_not_official')}</li>
                  <li>{t('lora_config.recipe_confirm_slot')}</li>
                </ul>
                <div className={styles.recipeConfirmActions}>
                  <button type="button" className={styles.confirmButton} onClick={applyPendingRecipe}>
                    {t('lora_config.recipe_confirm_apply')}
                  </button>
                  <button type="button" className={styles.cancelButton} onClick={() => setPendingRecipe(null)}>
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="setting-item">
            <label htmlFor="bandwidth">
              {t('lora_config.bandwidth')}
              <span className="setting-description">{t('lora_config.bandwidth_description')}</span>
            </label>
            <NumberInput
              id="bandwidth"
              min={1}
              max={500}
              integer
              value={bandwidth}
              onChange={setBandwidth}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="spreadFactor">
              {t('lora_config.spread_factor')}
              <span className="setting-description">{t('lora_config.spread_factor_description')}</span>
            </label>
            <NumberInput
              id="spreadFactor"
              min={7}
              max={12}
              integer
              value={spreadFactor}
              onChange={setSpreadFactor}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="codingRate">
              {t('lora_config.coding_rate')}
              <span className="setting-description">{t('lora_config.coding_rate_description')}</span>
            </label>
            <NumberInput
              id="codingRate"
              min={5}
              max={8}
              integer
              value={codingRate}
              onChange={setCodingRate}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="frequencyOffset">
              {t('lora_config.frequency_offset')}
              <span className="setting-description">{t('lora_config.frequency_offset_description')}</span>
            </label>
            <NumberInput
              id="frequencyOffset"
              step={0.001}
              value={frequencyOffset}
              onChange={setFrequencyOffset}
              className="setting-input"
            />
          </div>
        </>
      )}
      <div className="setting-item">
        <label htmlFor="overrideFrequency">
          {t('lora_config.override_frequency')}
          <span className="setting-description">{t('lora_config.override_frequency_description')}</span>
        </label>
        <NumberInput
          id="overrideFrequency"
          step={0.001}
          value={overrideFrequency}
          onChange={setOverrideFrequency}
          className="setting-input"
        />
      </div>
      <div className="setting-item">
        <label htmlFor="region">
          {t('lora_config.region')}
          <span className="setting-description">{t('lora_config.region_description')}</span>
        </label>
        <select
          id="region"
          value={region}
          onChange={(e) => setRegion(parseInt(e.target.value))}
          className="setting-input"
        >
          {REGION_OPTIONS.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {isAmateurRadioRegion(region) && (
          <div
            role="alert"
            className="setting-description"
            style={{
              marginTop: '0.5rem',
              padding: '0.6rem 0.75rem',
              border: '1px solid var(--color-warning)',
              borderRadius: '4px',
              backgroundColor: 'color-mix(in srgb, var(--color-warning) 12%, transparent)',
              color: 'var(--color-warning)',
              lineHeight: '1.4'
            }}
          >
            <UiIcon name="alert" /> {t('lora_config.amateur_band_warning')}
          </div>
        )}
      </div>
      <div className="setting-item">
        <label htmlFor="hopLimit">
          {t('lora_config.hop_limit')}
          <span className="setting-description">{t('lora_config.hop_limit_description')}</span>
        </label>
        <NumberInput
          id="hopLimit"
          min={1}
          alsoValid={[0]}
          zeroHint={t('zero_hint.hop_limit')}
          max={7}
          integer
          value={hopLimit}
          onChange={setHopLimit}
          className="setting-input"
        />
      </div>
      <div className="setting-item">
        <label htmlFor="txPower">
          {t('lora_config.tx_power')}
          <span className="setting-description">{t('lora_config.tx_power_description')}</span>
          <TxPowerLimitNote region={region} txPower={txPower} isLicensed={isLicensed} />
        </label>
        <NumberInput
          id="txPower"
          integer
          max={maxTxPowerDbm(region, isLicensed)}
          // A stored value above the limit must not block saving the rest.
          alsoValid={[baseline.txPower]}
          showReason
          value={txPower}
          onChange={setTxPower}
          className="setting-input"
        />
      </div>
      <div className="setting-item">
        <label htmlFor="channelNum">
          {t('lora_config.channel_num')}
          <span className="setting-description">{t('lora_config.channel_num_description')}</span>
        </label>
        <NumberInput
          id="channelNum"
          min={0}
          max={255}
          integer
          value={channelNum}
          onChange={setChannelNum}
          className="setting-input"
        />
      </div>
      <div className="setting-item">
        <label htmlFor="femLnaMode">
          {t('lora_config.fem_lna_mode')}
          <span className="setting-description">{t('lora_config.fem_lna_mode_description')}</span>
        </label>
        <select
          id="femLnaMode"
          value={femLnaMode}
          onChange={(e) => setFemLnaMode(parseInt(e.target.value))}
          className="setting-input"
        >
          {femLnaModeOptionsFor(femLnaMode).map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-item">
        <label htmlFor="sx126xRxBoostedGain" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="sx126xRxBoostedGain"
            type="checkbox"
            checked={sx126xRxBoostedGain}
            onChange={(e) => setSx126xRxBoostedGain(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.rx_boosted_gain')}</div>
            <span className="setting-description">{t('lora_config.rx_boosted_gain_description')}</span>
          </div>
        </label>
      </div>
      <div className="setting-item">
        <label htmlFor="ignoreMqtt" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="ignoreMqtt"
            type="checkbox"
            checked={ignoreMqtt}
            onChange={(e) => setIgnoreMqtt(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.ignore_mqtt')}</div>
            <span className="setting-description">{t('lora_config.ignore_mqtt_description')}</span>
          </div>
        </label>
      </div>
      <div className="setting-item">
        <label htmlFor="configOkToMqtt" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="configOkToMqtt"
            type="checkbox"
            checked={configOkToMqtt}
            onChange={(e) => setConfigOkToMqtt(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.ok_to_mqtt')}</div>
            <span className="setting-description">{t('lora_config.ok_to_mqtt_description')}</span>
          </div>
        </label>
      </div>
      <div className="setting-item">
        <label htmlFor="txEnabled" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="txEnabled"
            type="checkbox"
            checked={txEnabled}
            onChange={(e) => handleTxEnabledChange(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.tx_enabled')}</div>
            <span className="setting-description">{t('lora_config.tx_enabled_description')}</span>
            {/* Why this one is device configuration while MeshCore's
                receive-only is under Settings (#5683 follow-up). */}
            <span className="setting-description" style={{ display: 'block' }} data-testid="tx-enabled-why-here">
              {t('lora_config.tx_enabled_why_here', "This is the radio's own firmware switch, written to the device, so it is on Device Configuration.")}
            </span>
          </div>
        </label>
      </div>
      <div className="setting-item">
        <label htmlFor="transparentMode" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="transparentMode"
            type="checkbox"
            checked={transparentMode}
            disabled
            readOnly
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.transparent_mode')}</div>
            <span className="setting-description">{t('lora_config.transparent_mode_description')}</span>
          </div>
        </label>
        {transparentMode && (
          <div role="alert" className={styles.presetWarning} data-testid="lora-transparent-mode-warning">
            <UiIcon name="alert" />
            <span>{t('banners.transparent_mode')}</span>
          </div>
        )}
      </div>
      <div className="setting-item">
        <label htmlFor="overrideDutyCycle" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="overrideDutyCycle"
            type="checkbox"
            checked={overrideDutyCycle}
            onChange={(e) => setOverrideDutyCycle(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.override_duty_cycle')}</div>
            <span className="setting-description" style={{ color: '#ff6b6b' }}>{t('lora_config.override_duty_cycle_description')}</span>
          </div>
        </label>
      </div>
      <div className="setting-item">
        <label htmlFor="paFanDisabled" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
          <input
            id="paFanDisabled"
            type="checkbox"
            checked={paFanDisabled}
            onChange={(e) => setPaFanDisabled(e.target.checked)}
            style={{ marginTop: '0.2rem', flexShrink: 0 }}
          />
          <div style={{ flex: 1 }}>
            <div>{t('lora_config.pa_fan_disabled')}</div>
            <span className="setting-description">{t('lora_config.pa_fan_disabled_description')}</span>
          </div>
        </label>
      </div>
    </ConfigSection>
    </NumberInputScope>
  );
};

export default LoRaConfigSection;
