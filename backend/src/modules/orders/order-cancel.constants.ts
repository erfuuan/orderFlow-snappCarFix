export type OrderCancelTestHooks = {
  afterOrderLock?: () => Promise<void> | void;
  afterPaymentLock?: () => Promise<void> | void;
  afterItemLock?: () => Promise<void> | void;
  afterStatusUpdate?: () => Promise<void> | void;
  afterCancelEvent?: () => Promise<void> | void;
};

export const orderCancelTestHooks: OrderCancelTestHooks = {};
