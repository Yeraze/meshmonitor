/**
 * The editable free-text node note (#3921), moved unchanged out of
 * NodeDetailsBlock (#6365) so the Workspace node page's Admin tab edits it the
 * same way. The draft is kept locally and only persisted on Save; it re-syncs
 * whenever the node (or its stored note) changes.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeviceInfo } from '../types/device';

export const MAX_NODE_NOTES_LENGTH = 2000;

export function useNodeNotesDraft(node: DeviceInfo | null, onSaveNotes?: (notes: string) => Promise<void>) {
  const { t } = useTranslation();
  const nodeNum = node?.nodeNum;
  const storedNotes = node?.notes ?? '';
  const [notesDraft, setNotesDraft] = useState<string>(storedNotes);
  // Baseline the draft is compared against for the "dirty" check. It tracks the
  // last-persisted value locally so the Save button settles immediately after a
  // successful save, even before the polled `nodes` prop catches up.
  const [notesBaseline, setNotesBaseline] = useState<string>(storedNotes);
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);

  // Whether the textarea holds an unsaved edit. Kept in a ref so the re-sync
  // effect below can read it without re-running on every keystroke. Declared
  // first so it reflects the pre-sync state when both effects run together.
  const notesDirtyRef = useRef(false);
  useEffect(() => {
    notesDirtyRef.current = notesDraft !== notesBaseline;
  }, [notesDraft, notesBaseline]);
  const notesNodeRef = useRef(nodeNum);

  // Re-sync draft/baseline whenever the selected node or its stored note changes.
  // A different node always resets the draft. For the same node, a new stored
  // value (saved from another browser, arriving on the next poll) moves the
  // baseline but leaves an unsaved edit in the textarea alone, so typing is
  // never wiped out from under the user.
  useEffect(() => {
    const sameNode = notesNodeRef.current === nodeNum;
    notesNodeRef.current = nodeNum;
    if (!(sameNode && notesDirtyRef.current)) {
      setNotesDraft(storedNotes);
    }
    setNotesBaseline(storedNotes);
    setNotesError(null);
  }, [nodeNum, storedNotes]);

  const notesDirty = notesDraft !== notesBaseline;

  const handleSaveNotes = async () => {
    if (!onSaveNotes || notesSaving || !notesDirty) return;
    setNotesSaving(true);
    setNotesError(null);
    try {
      await onSaveNotes(notesDraft);
      setNotesBaseline(notesDraft);
    } catch (err) {
      setNotesError(err instanceof Error ? err.message : t('node_details.notes_error', 'Failed to save notes'));
    } finally {
      setNotesSaving(false);
    }
  };

  return { storedNotes, notesDraft, setNotesDraft, notesSaving, notesError, notesDirty, handleSaveNotes };
}
