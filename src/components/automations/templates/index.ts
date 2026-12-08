import type { AutomationTemplate } from './types';
import { aiConversationSummaryTemplate } from './aiConversationSummary';
import { autoAckTemplate } from './autoAck';
import { bridgeTemplate } from './bridge';
import { deviceHealthTemplate } from './deviceHealth';
import { mtLxmfForwardTemplate, mtLxmfTwoWayTemplate } from './lxmfForward';
import { timedAnnouncementTemplate } from './timedAnnouncement';

/** Registry of installable automation templates. Populated per template file. */
export const TEMPLATES: AutomationTemplate[] = [autoAckTemplate, bridgeTemplate, mtLxmfForwardTemplate, mtLxmfTwoWayTemplate, deviceHealthTemplate, timedAnnouncementTemplate, aiConversationSummaryTemplate];
