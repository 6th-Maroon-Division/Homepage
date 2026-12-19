import { apiRequest } from '@/lib/api/client';

// The server deduplicates on requestKey. Keep the key across a lost response
// and a same-tab reload without putting mission text in browser storage.
const pending = new Map<string, string>();

export async function queueDiscordAction(endpoint: string, action: object) {
  const bytes = new TextEncoder().encode(JSON.stringify([endpoint, action]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const slot = 'discord:pending:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  let requestKey = pending.get(slot);
  try {
    requestKey ??= sessionStorage.getItem(slot) ?? undefined;
    requestKey ??= crypto.randomUUID();
    sessionStorage.setItem(slot, requestKey);
  } catch {
    // When storage is disabled, retries still work until the page is unloaded.
    requestKey ??= crypto.randomUUID();
  }
  pending.set(slot, requestKey);
  const { data } = await apiRequest<{ id: number }>(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...action, requestKey }),
  });
  if (!Number.isInteger(data?.id)) throw new Error('Queue confirmation missing. Retry the same action to check its status.');
  if (pending.get(slot) === requestKey) pending.delete(slot);
  try {
    if (sessionStorage.getItem(slot) === requestKey) sessionStorage.removeItem(slot);
  } catch { /* Storage is optional. */ }
  return data;
}
