import { isMetricsPath, normalizeHttpRoute } from './http-route.js';

describe('normalizeHttpRoute', () => {
  it('prefers the Nest route template', () => {
    expect(
      normalizeHttpRoute({
        baseUrl: '/api/v1/orders',
        route: { path: '/:id' },
        path: '/api/v1/orders/550e8400-e29b-41d4-a716-446655440000',
      }),
    ).toBe('/api/v1/orders/:id');
  });

  it('replaces UUIDs and numeric identifiers when no route is available', () => {
    expect(normalizeHttpRoute({ path: '/api/v1/orders/550e8400-e29b-41d4-a716-446655440000' })).toBe(
      '/api/v1/orders/:id',
    );
    expect(normalizeHttpRoute({ url: '/api/v1/products/12?x=1' })).toBe('/api/v1/products/:id');
  });

  it('never keeps raw order identifiers as labels', () => {
    const route = normalizeHttpRoute({
      path: '/api/v1/orders/550e8400-e29b-41d4-a716-446655440000/items/660e8400-e29b-41d4-a716-446655440000',
    });
    expect(route).not.toContain('550e8400');
    expect(route).toContain(':id');
  });
});

describe('isMetricsPath', () => {
  it('matches the dedicated metrics path', () => {
    expect(isMetricsPath({ path: '/metrics' })).toBe(true);
    expect(isMetricsPath({ url: '/api/v1/health' })).toBe(false);
  });
});
