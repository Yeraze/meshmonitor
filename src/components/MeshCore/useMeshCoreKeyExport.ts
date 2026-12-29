import { useCallback, useEffect, useState } from 'react';
import type { MeshCoreActions } from './hooks/useMeshCore';

export const MESHCORE_SECURITY_SECTION_ID = 'meshcore-config-security';

/**
 * The private key read from the radio. The page holds it, because the factory
 * reset dialog can ask for the same backup. Forgotten when the source or its
 * connection changes.
 */
export function useMeshCoreKeyExport(
  exportPrivateKey: MeshCoreActions['exportPrivateKey'],
  sourceId: string | undefined,
  connected: boolean,
) {
  const [exportedKey, setExportedKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setExportedKey(null);
    setFailed(false);
  }, [sourceId, connected]);

  const readKey = useCallback(async () => {
    setExporting(true);
    try {
      const key = await exportPrivateKey();
      setExportedKey(key);
      setFailed(key === null);
    } finally {
      setExporting(false);
    }
  }, [exportPrivateKey]);

  const forgetKey = useCallback(() => setExportedKey(null), []);
  return { exportedKey, exporting, failed, readKey, forgetKey };
}
