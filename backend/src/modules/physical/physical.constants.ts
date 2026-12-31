export const INSUFFICIENT_INVENTORY_REASON = 'INSUFFICIENT_INVENTORY';

/** Test-only failure injection. Production leaves every hook unset. */
export const physicalFulfillmentTestHooks: {
  afterInventoryDecrement?: () => void | Promise<void>;
  afterReservationCreate?: () => void | Promise<void>;
  afterShipmentCreate?: () => void | Promise<void>;
  beforeProcessedMessage?: () => void | Promise<void>;
  beforeCommit?: () => void | Promise<void>;
} = {};
