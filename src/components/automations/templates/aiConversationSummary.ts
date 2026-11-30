/**
 * AI Conversation Summary template (#6566). Quick-creates one scheduled
 * automation: `trigger.schedule` → `action.aiSummarize` → `action.notify`,
 * the daily-digest recipe from docs/features/automation-engine-reference.md.
 *
 * MESH IMPACT: none. The summary step reads stored messages and calls the AI
 * endpoint set in Global Settings; the notify step goes out through Apprise.
 * Nothing is sent over the radio, so there is no airtime cost to clamp.
 * "Since last run" plus the step's skip-when-quiet rule means a quiet window
 * sends no notification.
 */
import { compile, type WorkflowForm } from '../compile';
import { isValidTimeZone } from '../../../types/scheduleWindow';
import type { AutomationTemplate, BuiltAutomation, ParamSpec } from './types';
import { asSourceIds, asChannelSelection, browserTimeZone } from './helpers';

/** Schedule choice → cron, read in the chosen time zone. */
const SCHEDULE_CRON: Record<string, string> = {
  daily8: '0 8 * * *',
  daily20: '0 20 * * *',
  twiceDaily: '0 8,20 * * *',
  every6h: '0 */6 * * *',
  hourly: '0 * * * *',
  weekly: '0 8 * * 1',
};
const DEFAULT_SCHEDULE = 'daily8';
const OUTPUT_NAME = 'summary';

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** A whole count of at least 1, or undefined for blank / junk input. */
function wholeCount(v: unknown): number | undefined {
  const n = Math.floor(Number(v));
  return v !== '' && v != null && Number.isFinite(n) && n >= 1 ? n : undefined;
}

const PARAMS: ParamSpec[] = [
  { name: 'sourceIds', label: 'Read from sources', kind: 'sourceMulti', help: 'Which sources to read the channels from. MQTT sources work too.' },
  { name: 'channels', label: 'Channels to summarize', kind: 'channelMulti', help: 'Matched by name on each chosen source.' },
  {
    // 'daily8' MUST stay first: the form seeds a select from options[0].
    name: 'schedule', label: 'Send the summary', kind: 'select',
    options: [
      { value: 'daily8', label: 'Every day at 08:00' },
      { value: 'daily20', label: 'Every day at 20:00' },
      { value: 'twiceDaily', label: 'Twice a day (08:00 and 20:00)' },
      { value: 'every6h', label: 'Every 6 hours' },
      { value: 'hourly', label: 'Every hour' },
      { value: 'weekly', label: 'Every Monday at 08:00' },
    ],
    help: 'Each summary covers the messages since the last one. Each run is one request to your AI endpoint, which may cost money.',
  },
  { name: 'timezone', label: 'Time zone', kind: 'timeZone', help: 'Zone the times above are in. Blank = your browser\'s zone.' },
  { name: 'includeAutomated', label: 'Include automated messages', kind: 'checkbox', help: 'Off leaves out Meshtastic messages flagged as automated (bots, auto-replies, MeshMonitor\'s own automations).' },
  { name: 'minMessages', label: 'Skip when fewer than this many messages', kind: 'number', placeholder: '1', help: 'A quieter window sends no summary.' },
  { name: 'prompt', label: 'Extra instructions', kind: 'textarea', placeholder: 'e.g. Use bullet points. Highlight anything about the repeater.', help: 'Added to the built-in prompt.' },
  { name: 'title', label: 'Notification title', kind: 'text', placeholder: 'Mesh chat summary' },
  { name: 'urls', label: 'Apprise URL(s)', kind: 'textarea', placeholder: 'discord://… or tgram://… (one per line)', help: 'Optional. Blank uses the Apprise API server\'s configured targets.' },
];

function build(values: Record<string, unknown>): BuiltAutomation {
  const cron = SCHEDULE_CRON[text(values.schedule)] ?? SCHEDULE_CRON[DEFAULT_SCHEDULE];
  // A half-typed zone must not produce an automation the server rejects.
  const typedZone = text(values.timezone);
  const timezone = isValidTimeZone(typedZone) ? typedZone : browserTimeZone();

  const summarize: Record<string, unknown> = {
    sourceIds: asSourceIds(values.sourceIds),
    channels: asChannelSelection(values.channels),
    outputName: OUTPUT_NAME,
    window: 'sinceLastRun',
    excludeAutomated: values.includeAutomated !== true,
  };
  const minMessages = wholeCount(values.minMessages);
  if (minMessages !== undefined) summarize.minMessages = minMessages;
  if (text(values.prompt)) summarize.prompt = text(values.prompt);

  const notify: Record<string, unknown> = {
    title: text(values.title) || 'Mesh chat summary',
    body: `{{ steps.${OUTPUT_NAME}.output }}`,
    type: 'info',
  };
  if (text(values.urls)) notify.urls = text(values.urls);

  const form: WorkflowForm = {
    trigger: { type: 'trigger.schedule', params: { cron, timezone } },
    rules: [{
      conditions: [],
      actions: [
        { type: 'action.aiSummarize', params: summarize },
        { type: 'action.notify', params: notify },
      ],
    }],
    combine: null,
  };

  return {
    name: 'AI Conversation Summary',
    description: 'Summarizes the chosen channels with AI on a schedule and sends the summary as a notification.',
    config: compile(form),
  };
}

export const aiConversationSummaryTemplate: AutomationTemplate = {
  id: 'ai-conversation-summary',
  name: 'AI Conversation Summary',
  description: 'Get a scheduled AI digest of what was said on your channels, sent as a notification. Nothing goes out over the mesh. Needs the AI endpoint set in Global Settings → AI channel summaries.',
  icon: 'sparkles',
  tags: ['Schedule', 'AI', 'Notification'],
  params: PARAMS,
  required: ['sourceIds', 'channels'],
  build,
};
