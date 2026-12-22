/**
 * What a message offers (spec s10n0, boards 10-01, 10-08), shared by the
 * desktop hover bar and the phone's long-press sheet. Gates are today's
 * (ChannelsTab / MessagesTab): reply, react and resend on a device channel
 * or a DM, not on an MQTT mirror; reply on theirs, resend on ours; translate
 * when the viewer may translate and there is text. An item the viewer may
 * not use is listed, off, with the reason.
 */
import { DEFAULT_TAPBACK_EMOJIS, type TapbackEmoji } from '../../components/EmojiPickerModal';
import type { UiIconName } from '../../components/icons';
import type { MeshMessage } from '../../types/message';

/** `node`: the sender's Node Details (MeshCore, Task 7.1; offered only when `nodeDetails` is set). */
export type MessageActionKind = 'reply' | 'react' | 'translate' | 'resend' | 'details' | 'node' | 'copy' | 'delete';

/** Per conversation; the screen memoizes it so the rows keep their memo. */
export interface MessageActionContext {
  /** Reply, react and resend apply (a device channel or a DM, not an MQTT mirror). */
  canSend: boolean;
  /** Missing write grant for the channel or DM ("Needs write access to Channel 0 (Primary)"). */
  writeReason?: string;
  /** Why a send is off: the write grant, TX disabled, or the device disconnected. */
  sendReason?: string;
  deleteReason?: string;
  canTranslate: boolean;
  /** "Into English · shown under the message". */
  translateHint: string;
  /** The Sends lines: 1 tapback, 1 new copy. */
  sendsTapback: string;
  sendsResend: string;
  /**
   * Per message (MeshCore, Task 7.1): drop an item (null) or change it, e.g. Resend only while
   * today's resend window is open, Reply only on a channel message from someone else.
   */
  filter?(item: MessageActionItem, msg: MeshMessage, mine: boolean): MessageActionItem | null;
  /** Offer "Node Details" on someone else's message (MeshCore: today's sender-name link). */
  nodeDetails?: boolean;
}

export interface MessageActionItem {
  kind: MessageActionKind;
  reason?: string;
  sends?: string;
}

export const ACTION_ICON: Record<MessageActionKind, UiIconName> = {
  reply: 'reply',
  react: 'reaction',
  translate: 'translate',
  resend: 'resend',
  details: 'info',
  node: 'nodes',
  copy: 'copy',
  delete: 'delete',
};

/** Visible labels (board wording; no control has them today). */
export const ACTION_LABEL: Record<MessageActionKind, string> = {
  reply: 'workspace.chat.reply',
  react: 'workspace.chat.react',
  translate: 'messages.translate_btn',
  resend: 'workspace.chat.resend',
  details: 'common.details',
  node: 'meshcore.nav.dms',
  copy: 'workspace.chat.copy_text',
  delete: 'workspace.chat.delete',
};

/** The sheet's second lines (board 10-08); translate's names the language (`translateHint`). */
export const ACTION_HINT: Partial<Record<MessageActionKind, string>> = {
  details: 'workspace.chat.details_hint',
  delete: 'workspace.chat.delete_hint',
};

/** Today's tooltips for the same buttons (ChannelMessageRow / DmMessageRow). */
export const ACTION_TITLE: Partial<Record<MessageActionKind, string>> = {
  reply: 'channels.reply_button_title',
  react: 'channels.emoji_button_title',
  translate: 'messages.translate',
  resend: 'channels.resend_button_title',
  delete: 'channels.delete_button_title',
};

export function messageActionItems(ctx: MessageActionContext, msg: MeshMessage, mine: boolean): MessageActionItem[] {
  const items: MessageActionItem[] = [];
  if (ctx.canSend && !mine) items.push({ kind: 'reply', reason: ctx.writeReason });
  if (ctx.canSend) items.push({ kind: 'react', reason: ctx.sendReason, sends: ctx.sendsTapback });
  // As Classic: per-message Translate sits with the other actions, behind write.
  if (ctx.canTranslate && msg.text) items.push({ kind: 'translate', reason: ctx.writeReason });
  if (ctx.canSend && mine) items.push({ kind: 'resend', reason: ctx.sendReason, sends: ctx.sendsResend });
  items.push({ kind: 'details' });
  if (ctx.nodeDetails && !mine) items.push({ kind: 'node' });
  if (msg.text) items.push({ kind: 'copy' });
  items.push({ kind: 'delete', reason: ctx.deleteReason });
  if (!ctx.filter) return items;
  return items.flatMap((i) => {
    const kept = ctx.filter!(i, msg, mine);
    return kept ? [kept] : [];
  });
}

/** EmojiPickerModal's set: the one saved in Appearance replaces the defaults. */
export function tapbackSet(saved: TapbackEmoji[] | undefined): TapbackEmoji[] {
  return saved && saved.length > 0 ? saved : DEFAULT_TAPBACK_EMOJIS;
}

/**
 * Custom tapback input limit in UTF-16 units. Room for long ZWJ sequences
 * (the four-person family is 11); isReactionEmoji does the real check (#6855).
 */
export const CUSTOM_EMOJI_MAX_LENGTH = 32;
