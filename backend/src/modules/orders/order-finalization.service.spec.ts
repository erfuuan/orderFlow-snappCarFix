import { OrderStatus } from '../../database/generated/client.js';
import { OrderFinalizationService } from './order-finalization.service.js';
import type { OrderEventsService } from '../order-events/order-events.service.js';

describe('OrderFinalizationService', () => {
  const service = new OrderFinalizationService({} as OrderEventsService);
  const counts = (overrides: Partial<Record<string, number>> = {}) => ({
    ...service.emptyCounts(),
    ...overrides,
  });

  it('keeps a paid order with only pending items in PAID', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PAID, counts({ PENDING: 2 }))).toBe(OrderStatus.PAID);
  });

  it('moves to PROCESSING when any item is active or waiting', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PAID, counts({ PROCESSING: 1, PENDING: 1 }))).toBe(
      OrderStatus.PROCESSING,
    );
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ RETRY_PENDING: 1, COMPLETED: 1 }))).toBe(
      OrderStatus.PROCESSING,
    );
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ PENDING: 2 }))).toBe(OrderStatus.PROCESSING);
  });

  it('does not regress PROCESSING to PAID', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ PENDING: 1 }))).toBe(OrderStatus.PROCESSING);
  });

  it('completes only when every item is completed', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ COMPLETED: 2 }))).toBe(OrderStatus.COMPLETED);
  });

  it('marks mixed terminal outcomes as partially failed', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ COMPLETED: 1, FAILED: 1 }))).toBe(
      OrderStatus.PARTIALLY_FAILED,
    );
  });

  it('marks all failed items as failed and treats cancelled items as unsuccessful', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ FAILED: 2 }))).toBe(OrderStatus.FAILED);
    expect(service.derivePaidOrderStatus(OrderStatus.PROCESSING, counts({ COMPLETED: 1, CANCELLED: 1 }))).toBe(
      OrderStatus.PARTIALLY_FAILED,
    );
  });

  it('rejects empty orders', () => {
    expect(service.derivePaidOrderStatus(OrderStatus.PAID, counts())).toBeNull();
  });
});
