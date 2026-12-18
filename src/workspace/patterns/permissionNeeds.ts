/**
 * A permission in words ("Write access to Channel 0 (Primary)", "Needs write
 * access to Nodes & map"), named as the Users page names the permission an
 * admin grants, instead of the raw id ("channel_0:write").
 */
import type { TFunction } from 'i18next';
import type { ResourceType } from '../../types/permission';
import { resourceLabel } from '../overview/users/resourceLabels';

export type PermissionAction = 'read' | 'write';

/** "Write access to Nodes & map". */
export function permissionName(t: TFunction, resource: ResourceType, action: PermissionAction = 'write'): string {
  const key = action === 'read' ? 'workspace.permission.read_access' : 'workspace.permission.write_access';
  return t(key, { resource: resourceLabel(t, resource) });
}

/** "Needs write access to Nodes & map": why an item this viewer lacks is off. */
export function needsPermission(t: TFunction, resource: ResourceType, action: PermissionAction = 'write'): string {
  const key = action === 'read' ? 'workspace.permission.needs_read' : 'workspace.permission.needs_write';
  return t(key, { resource: resourceLabel(t, resource) });
}
