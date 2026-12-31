export const MANUAL_RETRY_TRIGGER = 'MANUAL';

export const INTEGRITY_FAILURE_REASONS = new Set([
  'INVALID_RELATIONSHIP',
  'INVALID_PRODUCT_TYPE',
  'INVALID_QUANTITY',
  'INVALID_DURATION',
  'INVENTORY_NOT_FOUND',
  'PAYMENT_NOT_SUCCESSFUL',
  'INCONSISTENT_ENTITLEMENT',
  'INCONSISTENT_ACTIVATION',
  'INCONSISTENT_PHYSICAL_FULFILLMENT',
  'INCONSISTENT_RESERVATION',
  'INCONSISTENT_SHIPMENT',
  'INCONSISTENT_INVENTORY',
  'Order item does not belong to the order',
  'Order item is not DIGITAL',
  'Order item is not SUBSCRIPTION',
  'Order item is not PHYSICAL',
  'DIGITAL items must have quantity 1',
  'SUBSCRIPTION items must have quantity 1',
  'Physical quantity must be positive',
  'Purchased subscription duration snapshot is missing or invalid',
  'Inventory row was not found for the purchased product',
  'Order payment is not successful',
  'Order was not found',
  'Existing digital entitlement does not match the purchased item',
]);

export type OrderRetryTestHooks = {
  afterItemUpdate?: () => Promise<void> | void;
  afterOrderUpdate?: () => Promise<void> | void;
  afterRetryEvent?: () => Promise<void> | void;
  afterOutboxInsert?: () => Promise<void> | void;
};

export const orderRetryTestHooks: OrderRetryTestHooks = {};

export function nextManualRetryMaxAttempts(
  currentAttempts: number,
  currentMaxAttempts: number,
  additionalAttempts: number,
  maxTotalAttempts: number,
): number | null {
  if (currentAttempts >= maxTotalAttempts) return null;
  const raised = Math.max(currentMaxAttempts, currentAttempts + additionalAttempts);
  const capped = currentMaxAttempts > maxTotalAttempts ? raised : Math.min(raised, maxTotalAttempts);
  const next = Math.max(capped, currentMaxAttempts);
  if (next <= currentAttempts) return null;
  return next;
}

export function isIntegrityFailureReason(reason: string | null): boolean {
  if (!reason) return false;
  if (INTEGRITY_FAILURE_REASONS.has(reason)) return true;
  return reason.startsWith('INCONSISTENT_') || reason.startsWith('INVALID_');
}
