import { NeixConnectAttemptClient, NeixConnectFailure } from './neix-connect-attempt';

/** A single server-configured project. Never follow redirects or automatically retry confirmation. */
export function neixRestClient(origin: string, projectKey: string, send: typeof fetch = fetch) {
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin || !projectKey.trim()) {
    throw new Error('Invalid NEIX project configuration');
  }
  return new NeixConnectAttemptClient(async ({ method, path, body, cache }) => {
    try {
      const response = await send(origin + path, {
        method, cache, redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: 'Bearer ' + projectKey,
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    } catch {
      throw new NeixConnectFailure(503, 'unavailable');
    }
  });
}
