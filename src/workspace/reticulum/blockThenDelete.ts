import type { TFunction } from 'i18next';
import type { UseReticulumState } from '../../components/Reticulum/hooks/useReticulum';

/**
 * Block, then delete the stored history when asked (today's two routes, in
 * today's order). Throws for the sheet: a failed block with the generic copy,
 * a block that held but a delete that failed with words that say so.
 */
export async function blockThenDelete(
  rns: Pick<UseReticulumState, 'blockDestination' | 'deleteConversation'>,
  destinationHash: string,
  deleteHistory: boolean,
  t: TFunction,
): Promise<void> {
  if (!(await rns.blockDestination(destinationHash))) throw new Error();
  if (deleteHistory && (await rns.deleteConversation(destinationHash)) === null) {
    throw new Error(t('workspace.reticulum.block_delete_failed', 'Blocked, but the stored history could not be deleted.'));
  }
}
