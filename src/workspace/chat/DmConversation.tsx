/**
 * A DM in layout D (boards 10-01, 10-07; read-only states of 10-05 / 10-14):
 * `/source/:id/dm/:nodeId` on a Meshtastic-family source.
 *
 * One owner per screen (Ruling AD): the re-hosted Classic App is not mounted
 * here. The page mounts App's providers itself (ChatProviders, with Classic's
 * `/messages` location, so useMessagingView's DM effects run: mark-read,
 * scroll, paging) and runs App's poll processing (useChatRuntime).
 *
 * Read-only states, as today (s10n3): an MQTT mirror hides the DM log, the
 * composer and Ask the node, and says why, unless Classic's send over MQTT
 * (#4305) is on, when it gets the composer and sends through that route; an unmessageable node hides the log
 * and composer until "Message anyway" (per node, this visit, as today; both
 * through today's computeMessagesReadOnlyState); TX
 * disabled keeps the composer, off, with today's tooltip; without
 * messages:read (a guest) the DM is not shown.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { MESHTASTIC_MAX_TEXT_BYTES } from '../../utils/messageSplitLimits';
import { useAuth } from '../../contexts/AuthContext';
import { useUI } from '../../contexts/UIContext';
import { useData } from '../../contexts/DataContext';
import { useMessaging, useUnreadDividerAnchors } from '../../contexts/MessagingContext';
import { useNotificationMuteSettings, useSettings } from '../../contexts/SettingsContext';
import { useSource } from '../../contexts/SourceContext';
import type { DashboardSource } from '../../hooks/useDashboardData';
import { useProviderFirstUnread } from '../shell/shellUnread';
import { useNodes } from '../../hooks/useServerData';
import { useTxStatus } from '../../hooks/useTxStatus';
import { useViewTranslations } from '../../hooks/useViewTranslations';
import { appBasename } from '../../init';
import type { MeshMessage } from '../../types/message';
import { STANDARD_LANGUAGES } from '../../types/translation';
import { buildResponseIndex, repliedMessageFor, tapbacksFor } from '../../components/messages/messageRowSupport';
import { computeMessagesReadOnlyState } from '../../components/messagesReadOnlyState';
import { getMessageDateSeparator, shouldShowDateSeparator } from '../../utils/datetime';
import { mentionCandidatesFromNodes } from '../../utils/mentionCandidates';
import { isTapbackMessage } from '../../utils/messageReplies';
import { getMessageSortTime } from '../../utils/messageSort';
import { parseNodeId } from '../../utils/nodeHelpers';
import { resolveUnreadAnchorId, shouldSuppressDivider } from '../../utils/unreadAnchor';
import StateView from '../patterns/StateView';
import { useUserPreferences } from '../prefs/useUserPreferences';
import { useShellDevices } from '../shell/shellDevices';
import { useIsPhone } from '../shell/useIsPhone';
import ChatProviders from './ChatProviders';
import Composer from './Composer';
import DmBanners from './DmBanners';
import DmHeader from './DmHeader';
import MessageRowD, { type RowTranslationActions } from './MessageRowD';
import type { MessageActionContext } from './messageActions';
import { useMessageActions } from './useMessageActions';
import ReadOnlyNote from './ReadOnlyNote';
import OfflineBanner from '../devices/OfflineBanner';
import { composerGate } from './composerGate';
import { useComposeDraftStore } from '../../contexts/composeDraftStore';
import TracerouteStripD from './TracerouteStripD';
import { replyIdOf } from './channelLabel';
import { useChatRuntime } from './useChatRuntime';
import { useSearchFocus } from './useSearchFocus';
import styles from './ChannelThread.module.css';
import dmStyles from './DmConversation.module.css';
import { PortNum } from '../../server/constants/meshtastic.js';
import { needsPermission } from '../patterns/permissionNeeds';

export interface DmConversationRouteProps {
  sourceId: string;
  source: DashboardSource;
  nodeId: string;
}

export default function DmConversationRoute({ sourceId, source, nodeId }: DmConversationRouteProps) {
  useSearchFocus();
  return (
    <ChatProviders sourceId={sourceId} source={source} classicTab="messages">
      <DmConversation nodeId={nodeId} deviceName={source.name} />
    </ChatProviders>
  );
}

function DmConversation({ nodeId, deviceName }: { nodeId: string; deviceName: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isPhone = useIsPhone();
  const { authStatus, hasPermission, loading: authLoading } = useAuth();
  const { sourceId, sourceType } = useSource();
  const { sources } = useShellDevices();
  const { view, actions, homoglyph, deviceConfig, pollData, pollFailed, mqttNativeEnabled, mqttNativeIdentity, mqttNativeBlocker } = useChatRuntime(-1);
  const { nodes } = useNodes();
  const { currentNodeId } = useData();
  const { setSelectedDMNode, setSelectedChannel, replyingTo, setReplyingTo, openDmWithDraft, keepComposeDraftFor } = useMessaging();
  const draftStore = useComposeDraftStore();
  // The draft as this DM started opening. The composer shows before the DM is selected, so a draft
  // at the first selection was typed while it opened, and that selection keeps it (#6365). A draft that was
  // already there belongs to the last conversation, so it is never carried over.
  const [openingDraft] = useState(() => draftStore.get());
  const firstSelection = useRef(true);
  const location = useLocation();
  // A pre-filled draft handed over in the location state (Security's "Send a DM", Task 8.5); the user still presses Send.
  const handedDraft = (location.state as { draft?: unknown } | null)?.draft;
  const { dm: pinnedFirstUnread } = useUnreadDividerAnchors();
  const { timeFormat, dateFormat } = useSettings();
  const { isDMMuted, muteDM, unmuteDM } = useNotificationMuteSettings();
  const { isTxDisabled } = useTxStatus({ baseUrl: appBasename, sourceId });
  const signedIn = authStatus?.authenticated === true;
  const { prefs } = useUserPreferences({ enabled: signedIn });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // "Message anyway" (#4153): per node, for this visit, as Classic keeps it.
  const [overrides, setOverrides] = useState<ReadonlySet<string>>(new Set());

  const sid = sourceId ?? '';
  const scope = { sourceId: sid };
  const isMqtt = sourceType === 'mqtt_bridge' || sourceType === 'mqtt_broker';
  // An MQTT source is read-only unless Classic's native send is on (#4305).
  const mqttReadOnly = isMqtt && !mqttNativeEnabled;
  const node = nodes.find((n) => n.user?.id === nodeId);
  const nodeName = useCallback(
    (id: string) => {
      const n = nodes.find((x) => x.user?.id === id);
      return n?.user?.longName || n?.user?.shortName || id;
    },
    [nodes],
  );
  const nodeShort = (id: string) => nodes.find((n) => n.user?.id === id)?.user?.shortName?.trim() || id.slice(-4);
  const name = nodeName(nodeId);
  const isMine = (m: MeshMessage) => !m.spoofSuspected && (m.from === currentNodeId || m.isLocalMessage === true);

  // Opening a DM selects it, as a click in Classic's list does; wait (latched) for the
  // first-unread read so the provider pins the "New" line, and for the poll's answer so the
  // DM's messages land with the selection: useMessagingView then marks it read once, not
  // once on selection and again as the messages load. An offline or disabled device has no
  // poll to wait for.
  const { showMqttMessages } = useUI();
  const firstUnread = useProviderFirstUnread(sourceId, showMqttMessages);
  const shellStatus = sources.find((s) => s.id === sourceId)?.status;
  const pollSettled = pollData !== undefined || pollFailed || shellStatus === 'offline' || shellStatus === 'disabled';
  const [anchorsReady, setAnchorsReady] = useState(false);
  useEffect(() => {
    if (!authLoading && (!signedIn || !firstUnread.isPending) && pollSettled) setAnchorsReady(true);
  }, [authLoading, signedIn, firstUnread.isPending, pollSettled]);
  useEffect(() => {
    if (!anchorsReady) return;
    setSelectedChannel(-1);
    if (typeof handedDraft === 'string') {
      // Today's openDmWithDraft: select and pre-fill in one batch, then drop the state so a reload does not pre-fill again.
      // Text typed while the DM was opening wins: the handed draft fills only an empty composer.
      openDmWithDraft(nodeId, draftStore.get() || handedDraft);
      void navigate(`/source/${encodeURIComponent(sourceId ?? '')}/dm/${encodeURIComponent(nodeId)}`, { replace: true, state: null });
    } else {
      // Kept whether or not there is text yet: a key typed between this selection and the provider's
      // scoping effect (the next commit) would otherwise read as a switch and be wiped.
      if (firstSelection.current && !openingDraft) keepComposeDraftFor({ dm: nodeId });
      setSelectedDMNode(nodeId);
    }
    firstSelection.current = false;
    setReplyingTo(null);
  }, [anchorsReady, nodeId, setSelectedChannel, setSelectedDMNode, setReplyingTo, handedDraft, openDmWithDraft, navigate, sourceId, draftStore, openingDraft, keepComposeDraftFor]);

  // MessagesTab's getDMMessages: text DMs to or from the node.
  const rows = useMemo(
    () =>
      view.messages
        .filter((m) => (m.from === nodeId || m.to === nodeId) && m.to !== '!ffffffff' && m.channel === -1 && m.portnum === PortNum.TEXT_MESSAGE_APP)
        .sort((a, b) => getMessageSortTime(a) - getMessageSortTime(b)),
    [view.messages, nodeId],
  );
  const responses = useMemo(() => buildResponseIndex(rows), [rows]);
  const translationIds = useMemo(() => rows.filter((m) => !!m.text).map((m) => m.id), [rows]);
  const { translationSettings, viewerLang, translatedMessages, translateMessage, dismissTranslation } = useViewTranslations(
    sourceId,
    translationIds,
  );
  const mentionOptions = useMemo(
    () => ({
      resolveNodeName: (id: string) => {
        const n = nodeName(id);
        return n !== id ? n : undefined;
      },
      selfNodeId: currentNodeId,
    }),
    [nodeName, currentNodeId],
  );
  const mentionCandidates = useMemo(() => mentionCandidatesFromNodes(nodes, currentNodeId), [nodes, currentNodeId]);

  const unreadAnchorId = useMemo(() => {
    const list = rows.map((m) => ({ id: m.id, sortTime: getMessageSortTime(m) }));
    const anchor = resolveUnreadAnchorId({
      messages: list,
      watermarkMs: pinnedFirstUnread,
      mode: 'firstUnread',
      ownMessageIds: new Set(rows.filter(isMine).map((m) => m.id)),
    });
    return shouldSuppressDivider({ anchorId: anchor, messages: list, hasMoreOlder: true }) ? null : anchor;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #6365 isMine is recreated each render; its input is currentNodeId
  }, [rows, pinnedFirstUnread, currentNodeId]);

  // Today's gates (MessagesTab): messages:write for reply, react, resend and delete; no sends on an
  // MQTT mirror; off while TX is disabled or the device is not connected (composerGate).
  const canWrite = hasPermission('messages', 'write', scope);
  // One gate (composerGate) for the composer and a row's sends.
  const gate = composerGate(t, sources.find((s) => s.id === sourceId)?.status, deviceName, isTxDisabled && !(isMqtt && mqttNativeEnabled));
  const sendReason = mqttNativeBlocker ?? gate.sendReason;
  const actionContext = useMemo<MessageActionContext>(() => {
    const writeReason = canWrite ? undefined : needsPermission(t, 'messages');
    return {
      canSend: !mqttReadOnly,
      writeReason,
      sendReason:
        writeReason ??
        sendReason,
      deleteReason: writeReason,
      canTranslate: translationSettings.canTranslate,
      translateHint: t('workspace.chat.translate_hint', {
        language: STANDARD_LANGUAGES.find((l) => l.code === viewerLang)?.name ?? viewerLang,
      }),
      sendsTapback: t('workspace.chat.sends_tapback_dm', { name }),
      sendsResend: t(isMqtt && mqttNativeEnabled ? 'workspace.chat.sends_resend_dm_mqtt' : 'workspace.chat.sends_resend_dm', { name }),
    };
  }, [t, canWrite, mqttReadOnly, sendReason, translationSettings.canTranslate, viewerLang, name, isMqtt, mqttNativeEnabled]);
  const translationActions = useMemo<RowTranslationActions>(
    () => ({ dismiss: dismissTranslation, translate: translationSettings.canTranslate ? translateMessage : undefined }),
    [dismissTranslation, translateMessage, translationSettings.canTranslate],
  );
  const messageActions = useMessageActions({
    actions,
    translate: (id, text) => void translateMessage(id, text),
    onReply: (msg) => {
      setReplyingTo(msg);
      inputRef.current?.focus();
    },
    isMine,
    sourceId: sid,
    nodes,
    phone: isPhone,
    sendsTapback: actionContext.sendsTapback,
    timeFormat,
    dateFormat,
  });
  const dropMessages = useCallback(
    () => view.setMessages((prev) => prev.filter((m) => !(m.fromNodeId === nodeId || m.toNodeId === nodeId))),
    [view, nodeId],
  );

  if (!hasPermission('messages', 'read', scope)) {
    return (
      <section className={styles.page} data-phone={isPhone || undefined}>
        <StateView kind="noPermission" title={<Trans i18nKey="messages.permission_denied" components={{ strong: <strong /> }} />} />
      </section>
    );
  }

  // Today's rule (MessagesTab): MQTT without native send hides the log; "Message anyway" lifts only the self-report.
  const { dmReadOnly, dmReadOnlyReason } = computeMessagesReadOnlyState({
    mqttReadOnly,
    isUnmessagable: node?.isUnmessagable,
    overrideUnmessageable: overrides.has(nodeId),
  });
  const showLog = !dmReadOnly;
  const localNodeNum = currentNodeId ? parseNodeId(currentNodeId) : null;
  const peerNum = node?.nodeNum ?? parseNodeId(nodeId);
  const radioDevice = sources.find((s) => s.type === 'meshtastic_tcp' && s.enabled && s.id !== sourceId);
  const hopLimit = typeof deviceConfig?.lora?.hopLimit === 'number' ? deviceConfig.lora.hopLimit : undefined;
  const messageStyle = prefs['workspace.messageStyle'] === 'bubbles' ? 'bubbles' : 'rows';
  const signalDetail = prefs['workspace.signalDetail'] === 'always' ? 'always' : 'hover';
  const openDm = (id: string) => void navigate(`/source/${encodeURIComponent(sid)}/dm/${encodeURIComponent(id)}`);

  return (
    <section className={styles.page} data-phone={isPhone || undefined}>
      <DmHeader
        sourceId={sid}
        nodeId={nodeId}
        node={node}
        name={name}
        protocol={isMqtt ? 'mqtt' : 'meshtastic'}
        isPhone={isPhone}
        signedIn={signedIn}
        muted={isDMMuted(nodeId)}
        onMute={(until) => void muteDM(nodeId, until)}
        onUnmute={() => void unmuteDM(nodeId)}
        timeFormat={timeFormat}
        dateFormat={dateFormat}
        onMessagesPurged={dropMessages}
      />
      <OfflineBanner sourceId={sid} />
      <div className={styles.split}>
        <div className={styles.column}>
          <div className={dmStyles.top} data-fill={!showLog || undefined}>
            {node && (
              <DmBanners
                sourceId={sid}
                node={node}
                sentDirectMessageCount={rows.filter(isMine).length}
                onMessageAnyway={dmReadOnlyReason === 'unmessageable' ? () => setOverrides((prev) => new Set(prev).add(nodeId)) : null}
              />
            )}
            {peerNum != null && (
              <TracerouteStripD
                sourceId={sid}
                localNodeNum={localNodeNum}
                nodeNum={peerNum}
                localName={currentNodeId ? nodeName(currentNodeId) : ''}
                nodeName={name}
                nodes={nodes}
                onOpenNode={openDm}
              />
            )}
          </div>
          {showLog && (
            <div className={styles.messages} ref={view.dmMessagesContainerRef} role="log" aria-label={name}>
              {rows.length === 0 && <p className={styles.empty}>{t('workspace.state.empty')}</p>}
              {rows.map((msg, i) => {
                if (isTapbackMessage(msg)) return null;
                const date = new Date(msg.timestamp);
                const prev = i > 0 ? new Date(rows[i - 1].timestamp) : null;
                const replied = repliedMessageFor(responses, msg);
                return (
                  <MessageRowD
                    key={msg.id}
                    message={msg}
                    style={messageStyle}
                    signalDetail={signalDetail}
                    mine={isMine(msg)}
                    senderName={nodeName(msg.from)}
                    senderShort={nodeShort(msg.from)}
                    heardVia={deviceName}
                    reactions={tapbacksFor(responses, msg)}
                    replied={replied}
                    repliedName={replied ? nodeShort(replied.from) : undefined}
                    showUnreadDivider={unreadAnchorId === msg.id}
                    dateSeparator={shouldShowDateSeparator(prev, date) ? getMessageDateSeparator(date, dateFormat) : null}
                    translation={translatedMessages[msg.id]}
                    translationActions={translationActions}
                    timeFormat={timeFormat}
                    dateFormat={dateFormat}
                    mentionOptions={mentionOptions}
                    actionContext={actionContext}
                    phone={isPhone}
                    onAction={messageActions.onAction}
                  />
                );
              })}
            </div>
          )}
          {mqttReadOnly ? (
            <ReadOnlyNote
              kind="mqtt"
              deviceName={deviceName}
              openOn={radioDevice && { name: radioDevice.name, to: `/source/${encodeURIComponent(radioDevice.id)}/dm/${encodeURIComponent(nodeId)}` }}
            />
          ) : showLog && signedIn && !canWrite ? (
            <ReadOnlyNote kind="reason" text={t('workspace.chat.no_send_permission_dm')} />
          ) : (
            showLog && canWrite && gate.show && (
              <Composer
                target={{ kind: 'dm', nodeId, name }}
                disabledReason={mqttNativeBlocker ?? gate.disabledReason}
                onSend={(text, replyTo) => void actions.sendDirectMessage(nodeId, text, replyIdOf(replyTo))}
                imageByteLimit={MESHTASTIC_MAX_TEXT_BYTES}
                // The bell goes to the radio's route, which an MQTT source has not.
                onBell={isMqtt ? undefined : (text) => void actions.sendBell({ nodeId, text })}
                sends={isMqtt && mqttNativeIdentity
                  ? t('workspace.chat.sends_mqtt_native_dm', { name: mqttNativeIdentity.longName || mqttNativeIdentity.nodeId })
                  : undefined}
                hopLimit={hopLimit}
                replyName={replyingTo ? nodeName(replyingTo.from) : undefined}
                canTranslate={translationSettings.canTranslate}
                translateLanguages={{ target: translationSettings.defaultOutgoingLanguage, source: translationSettings.defaultLanguage }}
                mentionCandidates={mentionCandidates}
                homoglyphEnabled={homoglyph}
                inputRef={inputRef}
              />
            )
          )}
        </div>
        {messageActions.panel}
      </div>
      {messageActions.sheets}
    </section>
  );
}
