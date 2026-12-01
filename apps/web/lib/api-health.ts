export type Check = 'ok' | 'unavailable';

export interface ApiHealth {
  api: Check;
  db: Check;
}

/**
 * Asks the api for its liveness (`/healthz`) and readiness (`/readyz`). Never throws: any network
 * error or non-2xx status is reported as `unavailable`.
 */
export async function getApiHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiHealth> {
  const check = async (path: string): Promise<Check> => {
    try {
      const res = await fetchImpl(new URL(path, baseUrl), {
        cache: 'no-store',
        signal: AbortSignal.timeout(2000),
      });
      return res.ok ? 'ok' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  };
  const [api, db] = await Promise.all([check('/healthz'), check('/readyz')]);
  return { api, db };
}
