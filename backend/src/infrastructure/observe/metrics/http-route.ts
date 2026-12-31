const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;
const NUMERIC_SEGMENT = /\/\d+(?=\/|$)/g;

type RouteRequest = {
  baseUrl?: string;
  route?: { path?: unknown };
  path?: string;
  url?: string;
};

/** Returns a bounded route template. Raw URLs and identifiers never become labels. */
export function normalizeHttpRoute(request: RouteRequest): string {
  const routePath = request.route?.path;
  if (typeof routePath === 'string' && routePath.length > 0) {
    const base = request.baseUrl ?? '';
    const combined = `${base}${routePath === '/' ? '' : routePath}` || '/';
    return combined.startsWith('/') ? combined : `/${combined}`;
  }

  const raw = (request.path ?? request.url ?? '').split('?')[0] ?? '';
  if (!raw) return 'unmatched';
  if (raw === '/metrics' || raw.startsWith('/metrics/')) return '/metrics';
  return raw.replace(UUID_PATTERN, ':id').replace(NUMERIC_SEGMENT, '/:id') || 'unmatched';
}

export function isMetricsPath(request: RouteRequest): boolean {
  const path = (request.path ?? request.url ?? '').split('?')[0] ?? '';
  return path === METRICS_PATH_VALUE || path.startsWith(`${METRICS_PATH_VALUE}/`);
}

const METRICS_PATH_VALUE = '/metrics';
