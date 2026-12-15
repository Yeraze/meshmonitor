import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  GeofenceTrigger,
  GeofenceShape,
  GeofenceEvent,
  GeofenceNodeFilter,
  GeofenceResponseType,
  ScriptMetadata,
} from './auto-responder/types';
import { useToast } from './ToastContainer';
import { useCsrfFetch } from '../hooks/useCsrfFetch';
import { UiIcon } from './icons';
import { useSourceQuery } from '../hooks/useSourceQuery';
import { Channel, DeviceInfo } from '../types/device';
import { useSaveBar } from '../hooks/useSaveBar';
import { useScriptLibraryVersion } from '../hooks/useScriptLibraryVersion.js';
import { NumberInput } from './common/NumberInput';
import { NumberInputScope } from './common/NumberInputScope';
import { useNumberInputScope } from './common/numberInputScopeContext';
import GeofenceMapEditor from './GeofenceMapEditor';
import GeofenceNodeSelector from './GeofenceNodeSelector';
import ScriptTestModal from './ScriptTestModal';
import apiService from '../services/api';
import layout from './AutomationFormLayout.module.css';
import { AutomationEngineNote } from './shared/config/AutomationEngineNote';
import {
  GEOFENCE_COOLDOWN_MINUTES_MAX,
  GEOFENCE_INTERVAL_MINUTES_MAX,
  GEOFENCE_INTERVAL_MINUTES_MIN,
} from './automationInputLimits';

// Available tokens for geofence text message expansion
const AVAILABLE_TOKENS = [
  { token: '{GEOFENCE_NAME}', description: 'Geofence name' },
  { token: '{EVENT}', description: 'Event type (entry/exit/while_inside)' },
  { token: '{LONG_NAME}', description: 'Node long name' },
  { token: '{SHORT_NAME}', description: 'Node short name' },
  { token: '{NODE_ID}', description: 'Node ID' },
  { token: '{NODE_LAT}', description: 'Node latitude' },
  { token: '{NODE_LON}', description: 'Node longitude' },
  { token: '{DISTANCE_TO_CENTER}', description: 'Distance to geofence center (km)' },
  { token: '{IP}', description: 'Connected Meshtastic node IP address' },
  { token: '{VERSION}', description: 'MeshMonitor version' },
  { token: '{NODECOUNT}', description: 'Active nodes (heard in last 2h, matches Sources panel)' },
  { token: '{TOTALNODES}', description: 'Total nodes ever seen' },
];

const formatScriptDisplay = (script: ScriptMetadata): string => {
  if (script.name) {
    return `${script.emoji ? `${script.emoji} ` : ''}${script.name} | ${script.filename} | ${script.language}`;
  }
  return script.filename;
};

interface GeofenceTriggersSectionProps {
  triggers: GeofenceTrigger[];
  channels: Channel[];
  nodes: DeviceInfo[];
  baseUrl: string;
  onTriggersChange: (triggers: GeofenceTrigger[]) => void;
}

const GeofenceTriggersSection: React.FC<GeofenceTriggersSectionProps> = ({
  triggers,
  channels,
  nodes,
  baseUrl,
  onTriggersChange,
}) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const sourceQuery = useSourceQuery();
  const { showToast } = useToast();

  const [localTriggers, setLocalTriggers] = useState<GeofenceTrigger[]>(triggers);
  const [hasChanges, setHasChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [availableScripts, setAvailableScripts] = useState<ScriptMetadata[]>([]);

  // New trigger form state
  const [newName, setNewName] = useState('');
  const [newShapeType, setNewShapeType] = useState<'circle' | 'polygon'>('circle');
  const [newShape, setNewShape] = useState<GeofenceShape | null>(null);
  const [newEvent, setNewEvent] = useState<GeofenceEvent>('entry');
  const [newWhileInsideInterval, setNewWhileInsideInterval] = useState<number>(5);
  const [newNodeFilter, setNewNodeFilter] = useState<GeofenceNodeFilter>({ type: 'all' });
  const [newResponseType, setNewResponseType] = useState<GeofenceResponseType>('text');
  const [newScriptPath, setNewScriptPath] = useState('');
  const [newScriptArgs, setNewScriptArgs] = useState('');
  const [newResponse, setNewResponse] = useState('');
  const [newChannel, setNewChannel] = useState<number | 'dm' | 'none'>('dm');
  const [newVerifyResponse, setNewVerifyResponse] = useState(false);
  const [newCooldownMinutes, setNewCooldownMinutes] = useState<number>(0);
  // #5649: the add/edit form's interval and cooldown. Blank or out-of-range text
  // never reaches the state above, so the form's own button has to ask.
  const formNumberScope = useNumberInputScope();

  // Edit mode state
  const [editingTriggerId, setEditingTriggerId] = useState<string | null>(null);

  // Re-seed the draft only when the SAVED triggers change content, not when a
  // parent hands down a new array with the same content; that would wipe an
  // unsaved edit. The first run matches the initial key, so mount is a no-op.
  const savedTriggersKey = useMemo(() => JSON.stringify(triggers), [triggers]);
  const seededTriggersKeyRef = useRef(savedTriggersKey);
  useEffect(() => {
    if (seededTriggersKeyRef.current === savedTriggersKey) return;
    seededTriggersKeyRef.current = savedTriggersKey;
    setLocalTriggers(triggers);
  }, [savedTriggersKey, triggers]);

  useEffect(() => {
    const changed = JSON.stringify(localTriggers) !== JSON.stringify(triggers);
    setHasChanges(changed);
  }, [localTriggers, triggers]);

  // Fetch available scripts; refetch when the library changes (#6834).
  const scriptLibraryVersion = useScriptLibraryVersion();
  useEffect(() => {
    const fetchScripts = async () => {
      try {
        const data = await apiService.get<{ scripts?: (ScriptMetadata | string)[] }>('/api/scripts');
        const scripts: ScriptMetadata[] = (data.scripts || []).map((script: ScriptMetadata | string) => {
          if (typeof script === 'string') {
            const filename = script.split('/').pop() || script;
            const ext = filename.split('.').pop()?.toLowerCase() || '';
            const language = ext === 'py' ? 'Python' : ext === 'js' || ext === 'mjs' ? 'JavaScript' : ext === 'sh' ? 'Shell' : 'Script';
            return { path: script, filename, language };
          }
          return script;
        });
        setAvailableScripts(scripts);
      } catch (error) {
        console.error('Failed to fetch available scripts:', error);
      }
    };
    void fetchScripts();
  }, [baseUrl, scriptLibraryVersion]);

  const handleSaveForSaveBar = useCallback(async () => {
    setIsSaving(true);
    try {
      const response = await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          geofenceTriggers: JSON.stringify(localTriggers),
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save settings');
      }

      onTriggersChange(localTriggers);
      showToast(t('automation.geofence_triggers.saved', 'Geofence triggers saved'), 'success');
    } catch (error) {
      showToast(t('automation.geofence_triggers.save_failed', 'Failed to save geofence triggers'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [localTriggers, baseUrl, csrfFetch, showToast, t, onTriggersChange]);

  const resetChanges = useCallback(() => {
    setLocalTriggers(triggers);
  }, [triggers]);

  useSaveBar({
    id: 'geofence-triggers',
    sectionName: t('automation.geofence_triggers.title', 'Geofence Triggers'),
    hasChanges,
    isSaving,
    onSave: handleSaveForSaveBar,
    onDismiss: resetChanges,
  });

  const handleAddOrUpdateTrigger = () => {
    if (formNumberScope.invalid) return;
    if (!newName.trim()) {
      showToast(t('automation.geofence_triggers.name_required', 'Name is required'), 'error');
      return;
    }
    if (!newShape) {
      showToast(t('automation.geofence_triggers.shape_required', 'Please define a geofence shape on the map'), 'error');
      return;
    }
    if (newResponseType === 'script' && !newScriptPath) {
      showToast(t('automation.geofence_triggers.script_required', 'Script is required'), 'error');
      return;
    }
    if (newResponseType === 'text' && !newResponse.trim()) {
      showToast(t('automation.geofence_triggers.message_required', 'Message is required'), 'error');
      return;
    }

    if (editingTriggerId) {
      // Update existing trigger
      setLocalTriggers(localTriggers.map(t => {
        if (t.id === editingTriggerId) {
          return {
            ...t,
            name: newName.trim(),
            shape: newShape,
            event: newEvent,
            whileInsideIntervalMinutes: newEvent === 'while_inside' ? newWhileInsideInterval : undefined,
            nodeFilter: newNodeFilter,
            responseType: newResponseType,
            response: newResponseType === 'text' ? newResponse.trim() : undefined,
            scriptPath: newResponseType === 'script' ? newScriptPath : undefined,
            scriptArgs: newResponseType === 'script' && newScriptArgs.trim() ? newScriptArgs.trim() : undefined,
            channel: newChannel,
            verifyResponse: newChannel === 'dm' ? newVerifyResponse : false,
            cooldownMinutes: newCooldownMinutes > 0 ? newCooldownMinutes : undefined,
          };
        }
        return t;
      }));
      showToast(t('automation.geofence_triggers.updated', 'Geofence trigger updated'), 'success');
      setEditingTriggerId(null);
    } else {
      // Add new trigger
      const newTrigger: GeofenceTrigger = {
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        name: newName.trim(),
        enabled: true,
        shape: newShape,
        event: newEvent,
        whileInsideIntervalMinutes: newEvent === 'while_inside' ? newWhileInsideInterval : undefined,
        cooldownMinutes: newCooldownMinutes > 0 ? newCooldownMinutes : undefined,
        nodeFilter: newNodeFilter,
        responseType: newResponseType,
        response: newResponseType === 'text' ? newResponse.trim() : undefined,
        scriptPath: newResponseType === 'script' ? newScriptPath : undefined,
        scriptArgs: newResponseType === 'script' && newScriptArgs.trim() ? newScriptArgs.trim() : undefined,
        channel: newChannel,
        verifyResponse: newChannel === 'dm' ? newVerifyResponse : false,
      };
      setLocalTriggers([...localTriggers, newTrigger]);
      showToast(t('automation.geofence_triggers.added', 'Geofence trigger added'), 'success');
    }

    // Reset form
    setNewName('');
    setNewShape(null);
    setNewShapeType('circle');
    setNewEvent('entry');
    setNewWhileInsideInterval(5);
    setNewNodeFilter({ type: 'all' });
    setNewResponseType('text');
    setNewScriptPath('');
    setNewScriptArgs('');
    setNewResponse('');
    setNewChannel('dm');
    setNewVerifyResponse(false);
    setNewCooldownMinutes(0);
  };

  const handleRemoveTrigger = (id: string) => {
    setLocalTriggers(localTriggers.filter(t => t.id !== id));
  };

  const handleToggleEnabled = (id: string) => {
    setLocalTriggers(localTriggers.map(t =>
      t.id === id ? { ...t, enabled: !t.enabled } : t
    ));
  };

  const handleStartEdit = (trigger: GeofenceTrigger) => {
    setEditingTriggerId(trigger.id);
    formNumberScope.reset();
    setNewName(trigger.name);
    setNewShapeType(trigger.shape.type);
    setNewShape(trigger.shape);
    setNewEvent(trigger.event);
    setNewWhileInsideInterval(trigger.whileInsideIntervalMinutes ?? 5);
    setNewNodeFilter(trigger.nodeFilter);
    setNewResponseType(trigger.responseType);
    setNewScriptPath(trigger.scriptPath ?? '');
    setNewScriptArgs(trigger.scriptArgs ?? '');
    setNewResponse(trigger.response ?? '');
    setNewChannel(trigger.channel);
    setNewVerifyResponse(trigger.verifyResponse ?? false);
    setNewCooldownMinutes(trigger.cooldownMinutes ?? 0);
  };

  const handleCancelEdit = () => {
    setEditingTriggerId(null);
    formNumberScope.reset();
    setNewName('');
    setNewShape(null);
    setNewShapeType('circle');
    setNewEvent('entry');
    setNewWhileInsideInterval(5);
    setNewNodeFilter({ type: 'all' });
    setNewResponseType('text');
    setNewScriptPath('');
    setNewScriptArgs('');
    setNewResponse('');
    setNewChannel('dm');
    setNewVerifyResponse(false);
    setNewCooldownMinutes(0);
  };

  const formatLastRun = (timestamp?: number) => {
    if (!timestamp) return t('automation.geofence_triggers.never_run', 'Never');
    return new Date(timestamp).toLocaleString();
  };

  const eventLabel = (event: GeofenceEvent) => {
    switch (event) {
      case 'entry': return t('automation.geofence_triggers.event_entry', 'Entry');
      case 'exit': return t('automation.geofence_triggers.event_exit', 'Exit');
      case 'while_inside': return t('automation.geofence_triggers.event_while_inside', 'While Inside');
    }
  };

  const shapeLabel = (shape: GeofenceShape) => {
    if (shape.type === 'circle') {
      return `Circle (${shape.radiusKm.toFixed(1)} km)`;
    }
    return `Polygon (${shape.vertices.length} vertices)`;
  };

  const nodePositions = nodes
    .filter(n => (n.position?.latitude != null && n.position?.longitude != null))
    .map(n => ({
      nodeNum: n.nodeNum,
      lat: n.position!.latitude,
      lng: n.position!.longitude,
      longName: n.user?.longName,
    }));

  const selectorNodes = nodes.map(n => ({
    nodeNum: n.nodeNum,
    longName: n.user?.longName,
    shortName: n.user?.shortName,
    nodeId: n.user?.id,
  }));

  return (
    <>
      <div className="automation-section-header" style={{
        display: 'flex',
        alignItems: 'center',
        marginBottom: '1.5rem',
        padding: '1rem 1.25rem',
        background: 'var(--color-surface-hover)',
        border: '1px solid var(--color-surface-active)',
        borderRadius: '8px',
      }}>
        <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {t('automation.geofence_triggers.section_title', 'Geofence Triggers')}
        </h2>
      </div>

      <div className="settings-section">
        <p style={{ marginBottom: '1rem', color: '#666', lineHeight: '1.5', marginLeft: '1.75rem' }}>
          {t('automation.geofence_triggers.description', 'Trigger actions when nodes enter, exit, or remain inside geographic areas')}
        </p>
        <div style={{ marginLeft: '1.75rem', marginBottom: '1rem' }}>
          <AutomationEngineNote />
        </div>

        {/* Add/Edit Geofence Trigger Form */}
        <div style={{
          padding: '1rem',
          background: editingTriggerId ? 'var(--color-surface-hover)' : 'var(--color-surface)',
          borderRadius: '8px',
          marginBottom: '1rem',
          border: editingTriggerId ? '2px solid var(--color-accent)' : 'none',
        }}>
          <h4 style={{ margin: '0 0 1rem 0', fontSize: '0.95rem', color: 'var(--color-text)' }}>
            {editingTriggerId
              ? t('automation.geofence_triggers.edit_trigger', 'Edit Geofence Trigger')
              : t('automation.geofence_triggers.add_new', 'Add New Geofence Trigger')}
          </h4>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {/* Name */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.name', 'Name:')}
              </label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className={`setting-input ${layout.labeledField}`}
                style={{ flex: 1 }}
                placeholder={t('automation.geofence_triggers.name_placeholder', 'e.g., Base Camp Entry Alert')}
              />
            </div>

            {/* Shape Type */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.shape_type', 'Shape:')}
              </label>
              <div style={{ display: 'flex', gap: '1rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="newShapeType"
                    value="circle"
                    checked={newShapeType === 'circle'}
                    onChange={() => { setNewShapeType('circle'); setNewShape(null); }}
                  />
                  {t('automation.geofence_triggers.shape_circle', 'Circle')}
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="newShapeType"
                    value="polygon"
                    checked={newShapeType === 'polygon'}
                    onChange={() => { setNewShapeType('polygon'); setNewShape(null); }}
                  />
                  {t('automation.geofence_triggers.shape_polygon', 'Polygon')}
                </label>
              </div>
            </div>

            {/* Map Editor */}
            <GeofenceMapEditor
              shape={newShape}
              onShapeChange={setNewShape}
              shapeType={newShapeType}
              nodePositions={nodePositions}
            />

            {/* Event */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label htmlFor="geofence-event" style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.event', 'Event:')}
              </label>
              <select
                id="geofence-event"
                value={newEvent}
                onChange={(e) => setNewEvent(e.target.value as GeofenceEvent)}
                className={`setting-input ${layout.labeledField}`}
                style={{ flex: 1 }}
              >
                <option value="entry">{t('automation.geofence_triggers.event_entry', 'Entry')}</option>
                <option value="exit">{t('automation.geofence_triggers.event_exit', 'Exit')}</option>
                <option value="while_inside">{t('automation.geofence_triggers.event_while_inside', 'While Inside')}</option>
              </select>
            </div>

            {/* While Inside Interval */}
            {newEvent === 'while_inside' && (
              <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label className={layout.numberLabel} htmlFor="geofence-while-inside-interval" style={{ fontSize: '0.9rem' }}>
                  {t('automation.geofence_triggers.while_inside_interval', 'Interval (minutes):')}
                </label>
                <NumberInputScope scope={formNumberScope}>
                  <NumberInput
                    id="geofence-while-inside-interval"
                    value={newWhileInsideInterval}
                    onChange={setNewWhileInsideInterval}
                    className="setting-input"
                    style={{ width: '100px' }}
                    min={GEOFENCE_INTERVAL_MINUTES_MIN}
                    max={GEOFENCE_INTERVAL_MINUTES_MAX}
                    integer
                  />
                </NumberInputScope>
                <span className={layout.inlineHint} style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)' }}>
                  {t('automation.geofence_triggers.while_inside_interval_help', 'How often to fire while nodes remain inside')}
                </span>
              </div>
            )}

            {/* Cooldown */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label className={layout.numberLabel} htmlFor="geofence-cooldown-minutes" style={{ fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.cooldown', 'Cooldown (minutes):')}
              </label>
              <NumberInputScope scope={formNumberScope}>
                <NumberInput
                  id="geofence-cooldown-minutes"
                  value={newCooldownMinutes}
                  onChange={setNewCooldownMinutes}
                  className="setting-input"
                  style={{ width: '100px' }}
                  min={0}
                  max={GEOFENCE_COOLDOWN_MINUTES_MAX}
                  integer
                />
              </NumberInputScope>
              <span className={layout.inlineHint} style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)' }}>
                {t('automation.geofence_triggers.cooldown_help', 'Minimum time between triggers for each node. 0 = no cooldown.')}
              </span>
            </div>

            {/* Node Filter */}
            <GeofenceNodeSelector
              nodeFilter={newNodeFilter}
              onFilterChange={setNewNodeFilter}
              nodes={selectorNodes}
            />

            {/* Response Type */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.response_type', 'Type:')}
              </label>
              <div style={{ display: 'flex', gap: '1rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="newGeofenceResponseType"
                    value="text"
                    checked={newResponseType === 'text'}
                    onChange={() => setNewResponseType('text')}
                  />
                  {t('automation.geofence_triggers.type_text', 'Text Message')}
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="newGeofenceResponseType"
                    value="script"
                    checked={newResponseType === 'script'}
                    onChange={() => setNewResponseType('script')}
                  />
                  {t('automation.geofence_triggers.type_script', 'Script')}
                </label>
              </div>
            </div>

            {/* Script Selector */}
            {newResponseType === 'script' && (
              <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                  {t('automation.geofence_triggers.script', 'Script:')}
                </label>
                <select
                  value={newScriptPath}
                  onChange={(e) => setNewScriptPath(e.target.value)}
                  className={`setting-input ${layout.labeledField}`}
                  style={{ flex: 1 }}
                >
                  <option value="">
                    {availableScripts.length === 0
                      ? t('automation.geofence_triggers.no_scripts', 'No scripts found in /data/scripts/')
                      : t('automation.geofence_triggers.select_script', 'Select a script...')}
                  </option>
                  {availableScripts.map((script) => (
                    <option key={script.path} value={script.path}>
                      {formatScriptDisplay(script)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Script Arguments */}
            {newResponseType === 'script' && (
              <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                  {t('automation.geofence_triggers.script_args', 'Arguments:')}
                </label>
                <div className={layout.labeledField} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <input
                    type="text"
                    value={newScriptArgs}
                    onChange={(e) => setNewScriptArgs(e.target.value)}
                    className="setting-input"
                    style={{ width: '100%', fontFamily: 'monospace' }}
                    placeholder="--ip {IP} --dest {NODE_ID} --reboot"
                  />
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)' }}>
                    {t('automation.geofence_triggers.script_args_help', 'Optional CLI arguments. Tokens: {IP}, {NODE_ID}, {EVENT}, {GEOFENCE_NAME}, etc.')}
                  </span>
                </div>
              </div>
            )}

            {/* Text Message */}
            {newResponseType === 'text' && (
              <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                <label style={{ minWidth: '120px', fontSize: '0.9rem', paddingTop: '0.5rem' }}>
                  {t('automation.geofence_triggers.message', 'Message:')}
                </label>
                <div className={layout.labeledField} style={{ flex: 1 }}>
                  <textarea
                    value={newResponse}
                    onChange={(e) => setNewResponse(e.target.value)}
                    className="setting-input"
                    style={{ width: '100%', minHeight: '60px', resize: 'vertical' }}
                    placeholder={t('automation.geofence_triggers.message_placeholder', 'e.g., {LONG_NAME} entered {GEOFENCE_NAME}')}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginTop: '0.25rem' }}>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)', flex: 1 }}>
                      {t('automation.geofence_triggers.tokens_help', 'Available tokens:')}
                      {' '}
                      {AVAILABLE_TOKENS.map((tok, i) => (
                        <span key={tok.token}>
                          <code style={{ background: 'var(--color-surface-hover)', padding: '0 0.25rem', borderRadius: '2px' }}>{tok.token}</code>
                          {i < AVAILABLE_TOKENS.length - 1 && ', '}
                        </span>
                      ))}
                    </div>
                    <div style={{
                      fontSize: '0.75rem',
                      fontWeight: 'bold',
                      color: newResponse.length > 200 ? 'var(--color-error)' : newResponse.length > 150 ? 'var(--color-warning)' : 'var(--color-text-subtle)',
                      marginLeft: '0.5rem',
                      whiteSpace: 'nowrap',
                    }}>
                      {newResponse.length}/200
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Channel */}
            <div className={layout.wrapRow} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <label style={{ minWidth: '120px', fontSize: '0.9rem' }}>
                {t('automation.geofence_triggers.channel', 'Channel:')}
              </label>
              <select
                value={newChannel}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewChannel(val === 'dm' ? 'dm' : val === 'none' ? 'none' : Number(val));
                }}
                className={`setting-input ${layout.labeledField}`}
                style={{ flex: 1 }}
              >
                {newResponseType === 'script' && (
                  <option value="none">{t('automation.geofence_triggers.channel_none', 'None (no mesh output)')}</option>
                )}
                <option value="dm">{t('auto_responder.direct_messages', 'Direct Message')}</option>
                {channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    Channel {channel.id}: {channel.name}
                  </option>
                ))}
              </select>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)' }}>
                {newResponseType === 'script' && newChannel === 'none'
                  ? t('automation.geofence_triggers.channel_none_help', 'Script handles its own output (e.g., external integrations)')
                  : t('automation.geofence_triggers.channel_help', 'Output will be sent to this channel')}
              </div>
              {/* Verify Response checkbox - only for DM channel */}
              {newResponseType === 'text' && (
                <div style={{ paddingLeft: '0.5rem', marginTop: '0.25rem' }}>
                  <label style={{
                    display: 'block',
                    fontSize: '0.85rem',
                    cursor: newChannel === 'dm' ? 'pointer' : 'not-allowed',
                    color: 'var(--color-text-subtle)',
                    opacity: newChannel === 'dm' ? 1 : 0.5
                  }}>
                    <input
                      type="checkbox"
                      checked={newVerifyResponse}
                      onChange={(e) => setNewVerifyResponse(e.target.checked)}
                      disabled={newChannel !== 'dm'}
                      style={{ marginRight: '0.5rem', cursor: newChannel === 'dm' ? 'pointer' : 'not-allowed' }}
                    />
                    <span>{t('automation.geofence_triggers.verify_response', 'Verify Response (enable 3-retry delivery confirmation - DM only)')}</span>
                  </label>
                </div>
              )}
            </div>

            {/* Add/Save Button */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              {editingTriggerId && (
                <button
                  onClick={handleCancelEdit}
                  className="settings-button"
                  style={{
                    background: 'var(--color-surface-hover)',
                    color: 'var(--color-text)',
                    border: '1px solid var(--color-border-subtle)',
                  }}
                >
                  {t('common.cancel', 'Cancel')}
                </button>
              )}
              <button
                onClick={handleAddOrUpdateTrigger}
                disabled={!newName.trim() || !newShape || (newResponseType === 'script' ? !newScriptPath : !newResponse.trim()) || formNumberScope.invalid}
                className="settings-button settings-button-primary"
                style={{
                  opacity: (!newName.trim() || !newShape || (newResponseType === 'script' ? !newScriptPath : !newResponse.trim()) || formNumberScope.invalid) ? 0.5 : 1,
                  cursor: (!newName.trim() || !newShape || (newResponseType === 'script' ? !newScriptPath : !newResponse.trim()) || formNumberScope.invalid) ? 'not-allowed' : 'pointer',
                }}
              >
                {editingTriggerId
                  ? t('automation.geofence_triggers.save', 'Save Changes')
                  : t('automation.geofence_triggers.add', 'Add Geofence Trigger')}
              </button>
            </div>
          </div>
        </div>

        {/* Existing Triggers List */}
        {localTriggers.length > 0 && (
          <div style={{ marginBottom: '1rem' }}>
            <h4 style={{ margin: '0 0 0.75rem 0', fontSize: '0.95rem', color: 'var(--color-text)' }}>
              {t('automation.geofence_triggers.existing', 'Existing Geofence Triggers')} ({localTriggers.length})
            </h4>

            {localTriggers.map((trigger) => (
              <GeofenceTriggerItem
                key={trigger.id}
                trigger={trigger}
                channels={channels}
                baseUrl={baseUrl}
                onEdit={() => handleStartEdit(trigger)}
                onRemove={() => handleRemoveTrigger(trigger.id)}
                onToggleEnabled={() => handleToggleEnabled(trigger.id)}
                formatLastRun={formatLastRun}
                eventLabel={eventLabel}
                shapeLabel={shapeLabel}
              />
            ))}
          </div>
        )}

        {localTriggers.length === 0 && (
          <div style={{
            padding: '2rem',
            textAlign: 'center',
            color: 'var(--color-text-subtle)',
            background: 'var(--color-surface)',
            borderRadius: '8px',
          }}>
            {t('automation.geofence_triggers.no_triggers', 'No geofence triggers configured. Add one above to trigger actions based on node location.')}
          </div>
        )}
      </div>
    </>
  );
};

// Individual Geofence Trigger Item Component
interface GeofenceTriggerItemProps {
  trigger: GeofenceTrigger;
  channels: Channel[];
  baseUrl: string;
  onEdit: () => void;
  onRemove: () => void;
  onToggleEnabled: () => void;
  formatLastRun: (timestamp?: number) => string;
  eventLabel: (event: GeofenceEvent) => string;
  shapeLabel: (shape: GeofenceShape) => string;
}

const GeofenceTriggerItem: React.FC<GeofenceTriggerItemProps> = ({
  trigger,
  channels,
  baseUrl,
  onEdit,
  onRemove,
  onToggleEnabled,
  formatLastRun,
  eventLabel,
  shapeLabel,
}) => {
  const { t } = useTranslation();
  const [showRemoveModal, setShowRemoveModal] = useState(false);
  const [showTestModal, setShowTestModal] = useState(false);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.5rem',
        padding: '0.75rem',
        marginBottom: '0.5rem',
        background: 'var(--color-surface)',
        border: '1px solid var(--color-border-subtle)',
        borderRadius: '4px',
        opacity: trigger.enabled ? 1 : 0.6,
      }}
    >
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 'bold', marginBottom: '0.25rem' }}>{trigger.name}</div>
        <div style={{ fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
          {shapeLabel(trigger.shape)} | {eventLabel(trigger.event)}
          {trigger.event === 'while_inside' && trigger.whileInsideIntervalMinutes && (
            <> (every {trigger.whileInsideIntervalMinutes}min)</>
          )}
          {trigger.cooldownMinutes && trigger.cooldownMinutes > 0 && (
            <> | {t('automation.geofence_triggers.cooldown_display', 'Cooldown: {{minutes}}min', { minutes: trigger.cooldownMinutes })}</>
          )}
        </div>
        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-subtle)', marginTop: '0.25rem' }}>
          {trigger.responseType === 'script' ? (
            <>Script: {trigger.scriptPath?.split('/').pop()}</>
          ) : (
            <>Text: {trigger.response && trigger.response.length > 40 ? trigger.response.substring(0, 40) + '...' : trigger.response}</>
          )}
          {trigger.channel !== 'none' && (
            <> <UiIcon name="forward" size={14} /> {trigger.channel === 'dm' ? 'DM' : `Ch ${trigger.channel}: ${channels.find(c => c.id === trigger.channel)?.name || `Channel ${trigger.channel}`}`}</>
          )}
        </div>
        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-subtle)', marginTop: '0.15rem' }}>
          Nodes: {trigger.nodeFilter.type === 'all' ? 'All' : `${trigger.nodeFilter.nodeNums.length} selected`}
        </div>
        {trigger.lastRun && (
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-subtle)', marginTop: '0.25rem' }}>
            Last run: {formatLastRun(trigger.lastRun)}
            {trigger.lastResult && (
              <span style={{
                marginLeft: '0.5rem',
                color: trigger.lastResult === 'success' ? 'var(--color-success)' : 'var(--color-error)',
              }}>
                ({trigger.lastResult})
              </span>
            )}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <span style={{
          fontSize: '0.7rem',
          padding: '0.15rem 0.4rem',
          background: trigger.enabled ? 'var(--color-success)' : 'var(--color-surface-active)',
          color: trigger.enabled ? 'var(--color-bg)' : 'var(--color-text-subtle)',
          borderRadius: '3px',
          fontWeight: 'bold',
        }}>
          {trigger.enabled ? 'ENABLED' : 'DISABLED'}
        </span>
        {trigger.verifyResponse && (
          <span style={{
            fontSize: '0.7rem',
            padding: '0.15rem 0.4rem',
            background: 'var(--color-caution)',
            color: 'var(--color-bg)',
            borderRadius: '3px',
            fontWeight: 'bold',
          }}>
            VERIFY
          </span>
        )}
        <button
          onClick={onToggleEnabled}
          style={{
            padding: '0.25rem 0.5rem',
            fontSize: '12px',
            background: trigger.enabled ? 'var(--color-warning)' : 'var(--color-success)',
            color: 'var(--color-bg)',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          {trigger.enabled ? 'Disable' : 'Enable'}
        </button>
        {trigger.responseType === 'script' && (
          <button
            onClick={() => setShowTestModal(true)}
            style={{
              padding: '0.25rem 0.5rem',
              fontSize: '12px',
              background: 'var(--color-info)',
              color: 'var(--color-bg)',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
            title={t('script_test.run_test', 'Run Test')}
          >
            {t('common.test', 'Test')}
          </button>
        )}
        <button
          onClick={onEdit}
          style={{
            padding: '0.25rem 0.5rem',
            fontSize: '12px',
            background: 'var(--color-accent)',
            color: 'var(--color-bg)',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          Edit
        </button>
        <button
          onClick={() => setShowRemoveModal(true)}
          style={{
            padding: '0.25rem 0.5rem',
            fontSize: '12px',
            background: 'var(--color-error)',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          Remove
        </button>
      </div>

      {/* Remove Confirmation Modal */}
      {showRemoveModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
        }}>
          <div style={{
            background: 'var(--color-bg)',
            borderRadius: '8px',
            padding: '1.5rem',
            maxWidth: '400px',
            width: '90%',
            border: '1px solid var(--color-border-subtle)',
          }}>
            <h3 style={{ margin: '0 0 1rem 0', color: 'var(--color-text)' }}>Remove Geofence Trigger</h3>
            <p style={{ color: 'var(--color-text-subtle)', marginBottom: '1rem' }}>
              Are you sure you want to remove "{trigger.name}"?
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setShowRemoveModal(false)}
                style={{
                  padding: '0.5rem 1rem',
                  background: 'var(--color-surface-hover)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border-subtle)',
                  borderRadius: '4px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  onRemove();
                  setShowRemoveModal(false);
                }}
                style={{
                  padding: '0.5rem 1rem',
                  background: 'var(--color-error)',
                  color: 'var(--color-bg)',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                }}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Script Test Modal */}
      {trigger.responseType === 'script' && (
        <ScriptTestModal
          isOpen={showTestModal}
          onClose={() => setShowTestModal(false)}
          triggerType="geofence"
          scriptPath={trigger.scriptPath || ''}
          scriptArgs={trigger.scriptArgs}
          geofenceName={trigger.name}
          geofenceId={trigger.id}
          baseUrl={baseUrl}
        />
      )}
    </div>
  );
};

export default GeofenceTriggersSection;
