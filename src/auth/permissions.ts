import type { Role } from '../types';

export const PERMISSIONS = [
  'research.stock',
  'research.fx',
  'research.fund',
  'research.crypto',
  'analysis.technical',
  'analysis.scenario',
  'analysis.simulation',
  'admin.users',
  'admin.audit',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const DEFAULT_TRUSTED_PERMISSIONS: readonly Permission[] = [
  'research.stock',
  'research.fx',
  'research.fund',
  'research.crypto',
  'analysis.technical',
];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export function hasPermission(
  role: Role,
  granted: readonly Permission[],
  permission: Permission,
): boolean {
  if (role === 'owner') return true; // owner holds every permission
  return granted.includes(permission);
}
