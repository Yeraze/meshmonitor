import { describe, it, expect } from 'vitest';
import { aiConversationSummaryTemplate } from './aiConversationSummary';
import { validateAutomationGraph } from '../../../types/automation';
import type { BuiltAutomation } from './types';

const BASE = { sourceIds: ['src1'], channels: [{ name: 'LongFast', protocol: 'meshtastic' }] };

function build(values: Record<string, unknown>) {
  const built = aiConversationSummaryTemplate.build({ ...BASE, ...values }) as BuiltAutomation;
  const node = (type: string) => built.config.nodes.find((n) => n.type === type)!;
  return { built, trigger: node('trigger.schedule'), summarize: node('action.aiSummarize'), notify: node('action.notify') };
}

describe('aiConversationSummaryTemplate', () => {
  it('requires sources and channels', () => {
    expect(aiConversationSummaryTemplate.required).toEqual(['sourceIds', 'channels']);
  });

  it('builds schedule → summarize → notify with the summary in the body', () => {
    const { built, trigger, summarize, notify } = build({ timezone: 'America/New_York' });
    expect(validateAutomationGraph(built.config).valid).toBe(true);
    expect(trigger.params).toEqual({ cron: '0 8 * * *', timezone: 'America/New_York' });
    expect(summarize.params).toMatchObject({
      ...BASE, outputName: 'summary', window: 'sinceLastRun', excludeAutomated: true,
    });
    expect(notify.params).toMatchObject({ title: 'Mesh chat summary', body: '{{ steps.summary.output }}' });
    const edges = built.config.edges.map((e) => `${e.from}>${e.to}`);
    expect(edges).toEqual([`${trigger.id}>${summarize.id}`, `${summarize.id}>${notify.id}`]);
  });

  it('maps every schedule choice to a cron', () => {
    const crons = aiConversationSummaryTemplate.params
      .find((p) => p.name === 'schedule')!.options!
      .map((o) => build({ schedule: o.value }).trigger.params.cron);
    expect(crons).toEqual(['0 8 * * *', '0 20 * * *', '0 8,20 * * *', '0 */6 * * *', '0 * * * *', '0 8 * * 1']);
  });

  it('passes the optional fields through', () => {
    const { summarize, notify } = build({
      includeAutomated: true, minMessages: '5', prompt: ' Use bullets. ', title: 'Overnight', urls: 'tgram://x',
    });
    expect(summarize.params).toMatchObject({ excludeAutomated: false, minMessages: 5, prompt: 'Use bullets.' });
    expect(notify.params).toMatchObject({ title: 'Overnight', urls: 'tgram://x' });
  });

  it('drops a skip threshold below 1 and rounds a fractional one down', () => {
    expect(build({ minMessages: '0' }).summarize.params).not.toHaveProperty('minMessages');
    expect(build({ minMessages: '0.5' }).summarize.params).not.toHaveProperty('minMessages');
    expect(build({ minMessages: '2.5' }).summarize.params.minMessages).toBe(2);
  });

  it('falls back to daily at 08:00 for an unknown schedule', () => {
    expect(build({ schedule: 'bogus' }).trigger.params.cron).toBe('0 8 * * *');
  });
});
