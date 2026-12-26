import type { Action } from './list';

// Human membership and scoped agent connections share labels, not identity.
export type ListRole = 'owner' | 'editor' | 'reader';
export type AgentRole = Exclude<ListRole, 'owner'>;
export const isListRole = (value: unknown): value is ListRole => value === 'owner' || value === 'editor' || value === 'reader';
export const isAgentRole = (value: unknown): value is AgentRole => value === 'editor' || value === 'reader';
export const canManageList = (role: ListRole) => role === 'owner';
export const canShareList = (role: ListRole) => role === 'owner' || role === 'editor';
export const canExportListRole = canShareList;
export const canEditItems = (role: ListRole) => role === 'owner' || role === 'editor';
export function canDispatch(role: ListRole, _action: Action) { return canEditItems(role); }
