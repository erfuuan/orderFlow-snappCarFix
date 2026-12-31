import { tStatic } from "@/i18n/translate";
import type {
  EntitlementStatus,
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  ProductStatus,
  ProductType,
  ReservationStatus,
  ShipmentStatus,
  SubscriptionStatus,
} from "@/lib/types";

function liveLabels<T extends string>(prefix: string, values: readonly T[]): Record<T, string> {
  const labels = {} as Record<T, string>;
  for (const value of values) {
    Object.defineProperty(labels, value, {
      enumerable: true,
      get: () => tStatic(`${prefix}.${value}`),
    });
  }
  return labels;
}

export const ORDER_STATUSES: OrderStatus[] = [
  "PENDING",
  "PAYMENT_PROCESSING",
  "PAID",
  "PROCESSING",
  "COMPLETED",
  "PARTIALLY_FAILED",
  "FAILED",
  "CANCELLED",
];

export const PAYMENT_STATUSES: PaymentStatus[] = ["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "TIMEOUT", "CANCELLED"];

export const ITEM_STATUSES: OrderItemStatus[] = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "RETRY_PENDING",
  "FAILED",
  "CANCELLED",
];

export const PRODUCT_TYPES: ProductType[] = ["DIGITAL", "SUBSCRIPTION", "PHYSICAL"];

export const PRODUCT_STATUSES: ProductStatus[] = ["ACTIVE", "INACTIVE"];

export const SHIPMENT_STATUSES: ShipmentStatus[] = [
  "PENDING",
  "CREATED",
  "SHIPPED",
  "DELIVERED",
  "FAILED",
  "CANCELLED",
];

export const EVENT_TYPES: OrderEventType[] = [
  "ORDER_CREATED",
  "PAYMENT_STARTED",
  "PAYMENT_SUCCEEDED",
  "PAYMENT_FAILED",
  "PAYMENT_TIMEOUT",
  "ITEM_PROCESSING_STARTED",
  "ITEM_COMPLETED",
  "ITEM_FAILED",
  "INVENTORY_RESERVED",
  "INVENTORY_RELEASED",
  "SHIPMENT_CREATED",
  "RETRY_SCHEDULED",
  "ORDER_COMPLETED",
  "ORDER_PARTIALLY_FAILED",
  "ORDER_FAILED",
  "ORDER_CANCELLED",
];

export const RESERVATION_STATUSES: ReservationStatus[] = ["RESERVED", "CONFIRMED", "RELEASED"];

export const ENTITLEMENT_STATUSES: EntitlementStatus[] = ["ACTIVE", "REVOKED"];

export const SUBSCRIPTION_STATUSES: SubscriptionStatus[] = ["ACTIVE", "EXPIRED", "CANCELLED"];

export const ORDER_STATUS_LABEL = liveLabels("status.order", ORDER_STATUSES);
export const PAYMENT_STATUS_LABEL = liveLabels("status.payment", PAYMENT_STATUSES);
export const ITEM_STATUS_LABEL = liveLabels("status.item", ITEM_STATUSES);
export const PRODUCT_TYPE_LABEL = liveLabels("status.productType", PRODUCT_TYPES);
export const PRODUCT_STATUS_LABEL = liveLabels("status.product", PRODUCT_STATUSES);
export const SHIPMENT_STATUS_LABEL = liveLabels("status.shipment", SHIPMENT_STATUSES);
export const EVENT_TYPE_LABEL = liveLabels("status.event", EVENT_TYPES);
export const RESERVATION_STATUS_LABEL = liveLabels("status.reservation", RESERVATION_STATUSES);
export const ENTITLEMENT_STATUS_LABEL = liveLabels("status.entitlement", ENTITLEMENT_STATUSES);
export const SUBSCRIPTION_STATUS_LABEL = liveLabels("status.subscription", SUBSCRIPTION_STATUSES);

export function statusTone(
  status: string,
): "success" | "warning" | "error" | "info" | "neutral" {
  if (["COMPLETED", "SUCCEEDED", "ACTIVE", "DELIVERED", "CONFIRMED", "SHIPPED", "CREATED"].includes(status)) {
    return "success";
  }
  if (["FAILED", "CANCELLED", "REVOKED", "INACTIVE"].includes(status)) {
    return "error";
  }
  if (["PARTIALLY_FAILED", "RETRY_PENDING", "PENDING", "EXPIRED", "TIMEOUT"].includes(status)) {
    return "warning";
  }
  if (["PROCESSING", "PAYMENT_PROCESSING", "PAID", "RESERVED"].includes(status)) {
    return "info";
  }
  return "neutral";
}
