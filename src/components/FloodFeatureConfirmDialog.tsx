/**
 * Confirm shown before a flood-heavy automation is turned on: MeshCore
 * Auto-Pathfinding and Meshtastic Auto Traceroute. One shared dialog for both
 * protocols. It only gates the checkbox; the setting is saved as usual.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { TypedConfirmDialog } from './common/TypedConfirmDialog';

interface FloodFeatureConfirmDialogProps {
  isOpen: boolean;
  /** The feature's display name, e.g. "Auto-Pathfinding". */
  featureName: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const FloodFeatureConfirmDialog: React.FC<FloodFeatureConfirmDialogProps> = ({
  isOpen,
  featureName,
  onConfirm,
  onCancel,
}) => {
  const { t } = useTranslation();
  return (
    <TypedConfirmDialog
      isOpen={isOpen}
      title={t('automation.flood_confirm.title', 'Enable {{feature}}?', { feature: featureName })}
      confirmLabel={t('automation.flood_confirm.confirm', 'Enable anyway')}
      danger
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        <strong>
          {t('automation.flood_confirm.impact',
            '{{feature}} causes a significant amount of flood traffic on the mesh.',
            { feature: featureName })}
        </strong>
      </p>
      <p>
        {t('automation.flood_confirm.body',
          'Every repeater that hears a flood sends it again, so this traffic uses airtime across the whole mesh. It can degrade the mesh for everyone: it slows other messages, drains the batteries of solar-powered repeaters, and can get your node treated as a source of spam.')}
      </p>
      <p>
        {t('automation.flood_confirm.question',
          'Turn it on only if you need it and accept that impact. Do you want to enable {{feature}}?',
          { feature: featureName })}
      </p>
    </TypedConfirmDialog>
  );
};

export default FloodFeatureConfirmDialog;
