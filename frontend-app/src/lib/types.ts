export type ProductType = "DIGITAL" | "SUBSCRIPTION" | "PHYSICAL";
export type ProductStatus = "ACTIVE" | "INACTIVE";
export type OrderStatus =
  | "PENDING"
  | "PAYMENT_PROCESSING"
  | "PAID"
  | "PROCESSING"
  | "COMPLETED"
  | "PARTIALLY_FAILED"
  | "FAILED"
  | "CANCELLED";
export type PaymentStatus = "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "TIMEOUT" | "CANCELLED";
export type OrderItemStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "RETRY_PENDING" | "FAILED" | "CANCELLED";
export type ShipmentStatus = "PENDING" | "CREATED" | "SHIPPED" | "DELIVERED" | "FAILED" | "CANCELLED";
export type OrderEventType =
  | "ORDER_CREATED"
  | "PAYMENT_STARTED"
  | "PAYMENT_SUCCEEDED"
  | "PAYMENT_FAILED"
  | "PAYMENT_TIMEOUT"
  | "ITEM_PROCESSING_STARTED"
  | "ITEM_COMPLETED"
  | "ITEM_FAILED"
  | "INVENTORY_RESERVED"
  | "INVENTORY_RELEASED"
  | "SHIPMENT_CREATED"
  | "RETRY_SCHEDULED"
  | "ORDER_COMPLETED"
  | "ORDER_PARTIALLY_FAILED"
  | "ORDER_FAILED"
  | "ORDER_CANCELLED";
export type ReservationStatus = "RESERVED" | "CONFIRMED" | "RELEASED";
export type EntitlementStatus = "ACTIVE" | "REVOKED";
export type SubscriptionStatus = "ACTIVE" | "EXPIRED" | "CANCELLED";

export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};

export type ApiPaginated<T> = {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export type ListParams = {
  page?: number;
  pageSize?: number;
  limit?: number;
  search?: string;
  status?: string;
  type?: string;
  customerId?: string;
  paymentStatus?: string;
  productType?: string;
  productId?: string;
  orderId?: string;
  orderItemId?: string;
  trackingCode?: string;
  from?: string;
  to?: string;
};

export type DashboardPeriod = "7d" | "30d" | "90d";

export type DashboardOverviewParams = {
  period?: DashboardPeriod;
  from?: string;
  to?: string;
};

export type Customer = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateCustomerInput = {
  firstName: string;
  lastName: string;
  phone?: string;
};

export type UpdateCustomerInput = {
  firstName?: string;
  lastName?: string;
  phone?: string | null;
};

export type Product = {
  id: string;
  name: string;
  description: string | null;
  type: ProductType;
  price: string;
  subscriptionDurationDays: number | null;
  metadata: Record<string, unknown> | null;
  status: ProductStatus;
  availableQuantity: number | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateProductInput = {
  name: string;
  description?: string;
  type: ProductType;
  price: string;
  status: ProductStatus;
  subscriptionDurationDays?: number;
  initialInventoryQuantity?: number;
  initialQuantity?: number;
  metadata?: Record<string, unknown>;
};

export type UpdateProductInput = Partial<CreateProductInput>;

export type Inventory = {
  id: string;
  productId: string;
  productName: string;
  availableQuantity: number;
  reservedQuantity: number;
  createdAt?: string;
  updatedAt: string;
};

export type InventoryProduct = {
  id: string;
  name: string;
  type: ProductType;
};

export type InventoryReservation = {
  id: string;
  inventoryId: string;
  orderItemId: string;
  quantity: number;
  status: ReservationStatus;
  reservedAt: string;
  confirmedAt: string | null;
  releasedAt: string | null;
};

export type InventoryDetail = Inventory & {
  createdAt: string;
  product: InventoryProduct;
  reservations: InventoryReservation[];
};

export type Payment = {
  id: string;
  orderId: string;
  amount: string;
  status: PaymentStatus;
  reference: string;
  attempts: number;
  reconciliationAttempts?: number;
  failureReason: string | null;
  paidAt: string | null;
  nextRetryAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Shipment = {
  id: string;
  orderId: string;
  orderItemId: string;
  productName: string;
  trackingCode: string | null;
  status: ShipmentStatus;
  createdAt: string;
  shippedAt: string | null;
  deliveredAt: string | null;
};

export type SubscriptionActivation = {
  id: string;
  subscriptionId: string;
  orderId: string;
  orderItemId: string;
  durationDays: number;
  previousExpiresAt: string | null;
  newExpiresAt: string;
  createdAt: string;
};

export type Subscription = {
  id: string;
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  status: SubscriptionStatus;
  startsAt: string;
  expiresAt: string;
  remainingValidityMs: number;
  activationCount: number;
  createdAt: string;
  updatedAt: string;
  customer?: { id: string; firstName: string; lastName: string };
  product?: { id: string; name: string; type: ProductType };
  activations?: SubscriptionActivation[];
};

export type DigitalEntitlement = {
  id: string;
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  orderId: string;
  orderItemId: string;
  status: EntitlementStatus;
  grantedAt: string;
  revokedAt: string | null;
};

export type OrderEvent = {
  id: string;
  orderId: string;
  orderItemId: string | null;
  eventType: OrderEventType;
  previousStatus: string | null;
  newStatus: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
};

export type OrderItemFulfillment = {
  entitlementStatus?: EntitlementStatus | null;
  grantedAt?: string | null;
  subscriptionStatus?: SubscriptionStatus | null;
  activatedAt?: string | null;
  previousExpiresAt?: string | null;
  newExpiresAt?: string | null;
  reservationStatus?: ReservationStatus | null;
  reservedQuantity?: number | null;
  shipmentStatus?: ShipmentStatus | null;
  trackingCode?: string | null;
};

export type OrderItem = {
  id: string;
  orderId: string;
  productId: string;
  productName: string;
  productType: ProductType;
  quantity: number;
  unitPrice: string;
  totalAmount: string;
  subscriptionDurationDays?: number | null;
  status: OrderItemStatus;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  failureReason: string | null;
  completedAt: string | null;
  fulfillment: OrderItemFulfillment;
};

export type OrderSummary = {
  id: string;
  customerId: string;
  customerName: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus | null;
  totalAmount: string;
  itemCount: number;
  itemTypes: ProductType[];
  createdAt: string;
  updatedAt: string;
};

export type OrderDetail = OrderSummary & {
  failureReason: string | null;
  completedAt: string | null;
  customer: Customer | null;
  payment: Payment | null;
  items: OrderItem[];
  events: OrderEvent[];
};

export type CreateOrderItemInput = {
  productId: string;
  quantity: number;
};

export type CreateOrderInput = {
  customerId: string;
  items: CreateOrderItemInput[];
};

export type RetryOrderResponse = {
  orderId: string;
  status: OrderStatus;
  scheduledCount: number;
  scheduledItemIds: string[];
  skippedItems: { itemId: string; reason: string }[];
};

export type DashboardMetric<T extends string | number = number> = {
  value: T;
  previousValue: T;
  changePercentage: number | null;
};

export type DashboardOverview = {
  period: { from: string; to: string; timezone: string };
  summary: {
    totalRevenue: DashboardMetric<string>;
    totalOrders: DashboardMetric<number>;
    completedOrders: DashboardMetric<number>;
    failedOrders: DashboardMetric<number>;
  };
  orderTrend: { date: string; total: number; completed: number; failed: number }[];
  itemTypeDistribution: {
    totalItems: number;
    items: { type: ProductType; count: number; percentage: number }[];
  };
  fulfillmentStats: {
    type: ProductType;
    total: number;
    completed: number;
    failed: number;
    pending: number;
    processing: number;
    retryPending: number;
    cancelled: number;
    completionRate: number;
  }[];
  recentOrders: {
    id: string;
    customer: { id: string; firstName: string; lastName: string };
    productTypes: ProductType[];
    itemCount: number;
    totalAmount: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus | null;
    createdAt: string;
  }[];
  generatedAt: string;
};

export type HealthReport = {
  status: "ok" | "error";
  checks: {
    postgres: "up" | "down";
    redis: "up" | "down";
    rabbitmq: "up" | "down";
  };
  uptimeSeconds?: number;
  timestamp?: string;
};

export type AppInfo = {
  name: string;
  version: string;
  mode: { backend: boolean; workers: string[] };
};

export type MetricValue = {
  label: string;
  value: string;
  available: boolean;
};

export type SystemSnapshot = {
  api: HealthReport | null;
  live: { status: string } | null;
  ready: HealthReport | null;
  app: AppInfo | null;
  metrics: MetricValue[];
  workers: { name: string; status: string; available: boolean }[];
};

export const TERMINAL_ORDER_STATUSES: OrderStatus[] = ["COMPLETED", "PARTIALLY_FAILED", "FAILED", "CANCELLED"];

export function isActiveOrder(status: OrderStatus): boolean {
  return !TERMINAL_ORDER_STATUSES.includes(status);
}
