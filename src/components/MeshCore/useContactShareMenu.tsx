/**
 * The composer's + menu entries Share contact / Share my contact info and
 * the contact picker they open (#6370), shared by Classic's message stream
 * and the Workspace channel composer. Picking only inserts a token at the
 * caret; nothing is sent until the user presses Send.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';
import type { ComposeInsertMenuItem } from '../composeInsertMenuTypes';
import { MeshCoreShareContactPicker } from './MeshCoreShareContactPicker';
import { selfContactToken } from './meshcoreContactShare';

export interface ContactShareOptions {
  /** Unset: no menu entries and no picker. `selfNode` is this source's own node, for the self token. */
  contactShare?: {
    selfNode: { publicKey?: string | null; name?: string | null } | null;
  };
  contacts: readonly MeshCoreContact[];
  selfPublicKey?: string | null;
}

export function useContactShareMenu({ contactShare, contacts, selfPublicKey }: ContactShareOptions): {
  insertMenuItems: ComposeInsertMenuItem[] | undefined;
  picker: ReactNode;
} {
  const { t } = useTranslation();
  // The composer hands over its insert function when the menu entry is
  // picked; the picker calls it with the token.
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const shareInsertRef = useRef<((text: string) => void) | null>(null);

  const selfShareToken = contactShare ? selfContactToken(contactShare.selfNode) : null;
  const insertMenuItems = useMemo<ComposeInsertMenuItem[] | undefined>(() => {
    if (!contactShare) return undefined;
    return [
      {
        id: 'share-contact',
        label: t('meshcore.contact_token.share_contact', 'Share contact'),
        icon: 'identity',
        onSelect: (insert) => {
          shareInsertRef.current = insert;
          setSharePickerOpen(true);
        },
      },
      {
        id: 'share-self',
        label: t('meshcore.contact_token.share_self', 'Share my contact info'),
        icon: 'companion',
        disabled: !selfShareToken,
        disabledReason: t(
          'meshcore.contact_token.share_self_unavailable',
          'Needs this radio\'s public key and name. Connect the Companion first.',
        ),
        onSelect: (insert) => {
          if (selfShareToken) insert(selfShareToken);
        },
      },
    ];
  }, [contactShare, selfShareToken, t]);

  const picker = contactShare ? (
    <MeshCoreShareContactPicker
      isOpen={sharePickerOpen}
      contacts={contacts}
      selfPublicKey={contactShare.selfNode?.publicKey ?? selfPublicKey}
      onPick={(token) => {
        shareInsertRef.current?.(token);
        shareInsertRef.current = null;
        setSharePickerOpen(false);
      }}
      onClose={() => {
        shareInsertRef.current = null;
        setSharePickerOpen(false);
      }}
    />
  ) : null;

  return { insertMenuItems, picker };
}
