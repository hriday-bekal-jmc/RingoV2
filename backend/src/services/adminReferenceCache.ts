import { invalidateCachePattern } from './cache';
import { emitAll } from '../routes/sseRoutes';

export const ADMIN_REF_CACHE_TTL_SEC = 10 * 60;
export const ADMIN_REF_CACHE_PREFIX = 'admin:ref';

export function adminRefCacheKey(name: string): string {
  return `${ADMIN_REF_CACHE_PREFIX}:${name}:v1`;
}

/**
 * Clear the server-side cache for these reference groups AND tell every open client.
 *
 * The push lives HERE, not at the ~20 call sites, because the bug being fixed was precisely
 * that some mutations pushed and others silently did not: role permissions emitted an event
 * whose handler refreshed only the current user's effective permissions, while users,
 * departments, roles, notification templates and allowance rates emitted nothing at all. The
 * acting admin saw their own change (their mutation invalidates locally); every other admin
 * kept a stale page until the 5-minute reference staleTime expired. That is what "the admin
 * page is laggy" was.
 *
 * Clearing the Redis cache alone only makes the NEXT request cheap — it cannot tell a browser
 * that already has the data to ask again. Emitting from the same function means any future
 * admin endpoint gets the live refresh for free, and cannot forget it.
 *
 * `scopes` carries only group names, never business data, and the client maps each to its
 * query keys. Broadcast because this data is shared (a renamed department must reach
 * everyone); clients without those keys no-op.
 */
export async function invalidateAdminReferenceCache(...names: string[]): Promise<void> {
  const targets = names.length > 0 ? names : ['*'];
  await Promise.all(
    targets.map((name) => invalidateCachePattern(`${ADMIN_REF_CACHE_PREFIX}:${name}*`)),
  );
  emitAll('ADMIN_REF_UPDATED', { scopes: targets });
}
