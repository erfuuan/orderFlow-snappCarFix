import { apiRequest, apiRequestAllowing, toQuery } from "@/lib/api-client";
import { customerDisplayName } from "@/lib/format";
import { previewApi } from "@/lib/preview/store";
import { readPreviewMode } from "@/lib/preview-mode";
import type {
  ApiPaginated,
  AppInfo,
  CreateCustomerInput,
  CreateOrderInput,
  CreateProductInput,
  Customer,
  DashboardOverview,
  DashboardOverviewParams,
  DigitalEntitlement,
  HealthReport,
  Inventory,
  InventoryDetail,
  ListParams,
  OrderDetail,
  OrderEvent,
  OrderItem,
  OrderSummary,
  SubscriptionActivation,
  Paginated,
  Payment,
  Product,
  ProductType,
  RetryOrderResponse,
  Shipment,
  Subscription,
  SystemSnapshot,
  UpdateCustomerInput,
  UpdateProductInput,
} from "@/lib/types";

function preview(): boolean {
  return readPreviewMode();
}

function toPaginated<T>(payload: ApiPaginated<T> | Paginated<T>): Paginated<T> {
  if ("data" in payload && "meta" in payload) {
    return {
      items: payload.data,
      total: payload.meta.total,
      page: payload.meta.page,
      pageSize: payload.meta.limit,
    };
  }
  return payload;
}

function listQuery(params: ListParams = {}): string {
  return toQuery({
    page: params.page,
    limit: params.limit ?? params.pageSize,
    search: params.search,
    status: params.status,
    type: params.type,
    customerId: params.customerId,
    paymentStatus: params.paymentStatus,
    productType: params.productType,
    productId: params.productId,
    orderId: params.orderId,
    orderItemId: params.orderItemId,
    trackingCode: params.trackingCode,
    from: params.from,
    to: params.to,
  });
}

type OrderListApiItem = {
  id: string;
  customer: { id: string; firstName: string; lastName: string };
  status: OrderSummary["status"];
  paymentStatus: OrderSummary["paymentStatus"];
  totalAmount: string;
  itemCount: number;
  productTypes: ProductType[];
  createdAt: string;
};

type OrderDetailApi = {
  id: string;
  customerId: string;
  status: OrderDetail["status"];
  totalAmount: string;
  failureReason: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  customer: Customer;
  payment: Payment | null;
  items: Array<{
    id: string;
    productId: string;
    productType: ProductType;
    quantity: number;
    unitPrice: string;
    totalAmount: string;
    subscriptionDurationDays: number | null;
    status: OrderItem["status"];
    attempts: number;
    maxAttempts: number;
    nextRetryAt: string | null;
    failureReason: string | null;
    completedAt: string | null;
    product: { id: string; name: string };
    inventoryReservation: { status: NonNullable<OrderItem["fulfillment"]["reservationStatus"]>; quantity: number } | null;
    shipment: { status: NonNullable<OrderItem["fulfillment"]["shipmentStatus"]>; trackingCode: string | null } | null;
    digitalEntitlement: { status: NonNullable<OrderItem["fulfillment"]["entitlementStatus"]>; grantedAt: string } | null;
    subscriptionActivation: {
      durationDays: number;
      previousExpiresAt: string | null;
      newExpiresAt: string;
      subscriptionStatus: OrderItem["fulfillment"]["subscriptionStatus"];
      createdAt: string;
    } | null;
  }>;
  events: OrderEvent[];
};

function mapOrderSummary(order: OrderListApiItem): OrderSummary {
  return {
    id: order.id,
    customerId: order.customer.id,
    customerName: customerDisplayName(order.customer),
    status: order.status,
    paymentStatus: order.paymentStatus,
    totalAmount: order.totalAmount,
    itemCount: order.itemCount,
    itemTypes: order.productTypes,
    createdAt: order.createdAt,
    updatedAt: order.createdAt,
  };
}

function mapOrderDetail(order: OrderDetailApi): OrderDetail {
  const items: OrderItem[] = order.items.map((item) => ({
    id: item.id,
    orderId: order.id,
    productId: item.productId,
    productName: item.product.name,
    productType: item.productType,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    totalAmount: item.totalAmount,
    subscriptionDurationDays: item.subscriptionDurationDays,
    status: item.status,
    attempts: item.attempts,
    maxAttempts: item.maxAttempts,
    nextRetryAt: item.nextRetryAt,
    failureReason: item.failureReason,
    completedAt: item.completedAt,
    fulfillment: {
      entitlementStatus: item.digitalEntitlement?.status ?? null,
      grantedAt: item.digitalEntitlement?.grantedAt ?? null,
      subscriptionStatus: item.subscriptionActivation?.subscriptionStatus ?? null,
      activatedAt: item.subscriptionActivation?.createdAt ?? null,
      previousExpiresAt: item.subscriptionActivation?.previousExpiresAt ?? null,
      newExpiresAt: item.subscriptionActivation?.newExpiresAt ?? null,
      reservationStatus: item.inventoryReservation?.status ?? null,
      reservedQuantity: item.inventoryReservation?.quantity ?? null,
      shipmentStatus: item.shipment?.status ?? null,
      trackingCode: item.shipment?.trackingCode ?? null,
    },
  }));

  return {
    id: order.id,
    customerId: order.customerId,
    customerName: customerDisplayName(order.customer),
    status: order.status,
    paymentStatus: order.payment?.status ?? null,
    totalAmount: order.totalAmount,
    itemCount: items.length,
    itemTypes: [...new Set(items.map((item) => item.productType))],
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    failureReason: order.failureReason,
    completedAt: order.completedAt,
    customer: order.customer,
    payment: order.payment,
    items,
    events: order.events,
  };
}

async function getAppInfo(): Promise<AppInfo> {
  return apiRequest<AppInfo>("/");
}

async function getHealth(): Promise<HealthReport> {
  return apiRequestAllowing<HealthReport>("/health", [503]);
}

async function getHealthReady(): Promise<HealthReport> {
  return apiRequestAllowing<HealthReport>("/health/ready", [503]);
}

async function getHealthLive(): Promise<{ status: string }> {
  return apiRequest<{ status: string }>("/health/live");
}

export async function listCustomers(params: ListParams = {}): Promise<Paginated<Customer>> {
  return toPaginated(await apiRequest<ApiPaginated<Customer>>(`/customers${listQuery(params)}`));
}

export async function createCustomer(input: CreateCustomerInput): Promise<Customer> {
  return apiRequest("/customers", { method: "POST", body: JSON.stringify(input) });
}

export async function updateCustomer(id: string, input: UpdateCustomerInput): Promise<Customer> {
  return apiRequest(`/customers/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export async function listProducts(params: ListParams = {}): Promise<Paginated<Product>> {
  return toPaginated(await apiRequest<ApiPaginated<Product>>(`/products${listQuery(params)}`));
}

export async function createProduct(input: CreateProductInput): Promise<Product> {
  const { initialQuantity, type, ...rest } = input;
  return apiRequest("/products", {
    method: "POST",
    body: JSON.stringify({
      ...rest,
      type,
      initialInventoryQuantity: type === "PHYSICAL" ? (input.initialInventoryQuantity ?? initialQuantity) : undefined,
      subscriptionDurationDays: type === "SUBSCRIPTION" ? input.subscriptionDurationDays : undefined,
    }),
  });
}

export async function updateProduct(id: string, input: UpdateProductInput): Promise<Product> {
  return apiRequest(`/products/${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      name: input.name,
      description: input.description,
      price: input.price,
      status: input.status,
      subscriptionDurationDays: input.subscriptionDurationDays,
      metadata: input.metadata,
    }),
  });
}

export async function listInventories(params: ListParams = {}): Promise<Paginated<Inventory>> {
  if (preview()) return previewApi.listInventories(params);
  return toPaginated(await apiRequest<ApiPaginated<Inventory>>(`/inventories${listQuery(params)}`));
}

export async function getInventory(id: string): Promise<InventoryDetail> {
  if (preview()) return previewApi.getInventory(id);
  return apiRequest(`/inventories/${id}`);
}

export async function restockInventory(inventoryId: string, quantity: number): Promise<Inventory> {
  if (preview()) return previewApi.adjustInventory(inventoryId, quantity);
  return apiRequest(`/inventories/${inventoryId}/restock`, { method: "POST", body: JSON.stringify({ quantity }) });
}

export async function listOrders(params: ListParams = {}): Promise<Paginated<OrderSummary>> {
  const page = toPaginated(await apiRequest<ApiPaginated<OrderListApiItem>>(`/orders${listQuery(params)}`));
  return { ...page, items: page.items.map(mapOrderSummary) };
}

export async function getOrder(id: string): Promise<OrderDetail> {
  return mapOrderDetail(await apiRequest<OrderDetailApi>(`/orders/${id}`));
}

export async function createOrder(input: CreateOrderInput, idempotencyKey: string): Promise<{ id: string }> {
  return apiRequest("/orders", {
    method: "POST",
    body: JSON.stringify(input),
    idempotencyKey,
  });
}

export async function retryOrder(id: string): Promise<RetryOrderResponse> {
  if (preview()) return previewApi.retryOrder(id);
  return apiRequest(`/orders/${id}/retry`, { method: "POST" });
}

export async function retryOrderItem(orderId: string, itemId: string): Promise<RetryOrderResponse> {
  if (preview()) return previewApi.retryItem(orderId, itemId);
  return apiRequest(`/orders/${orderId}/items/${itemId}/retry`, { method: "POST" });
}

export async function cancelOrder(id: string): Promise<OrderDetail> {
  if (preview()) return previewApi.cancelOrder(id);
  return mapOrderDetail(await apiRequest<OrderDetailApi>(`/orders/${id}/cancel`, { method: "POST" }));
}

export async function listPayments(params: ListParams = {}): Promise<Paginated<Payment>> {
  if (preview()) return previewApi.listPayments(params);
  return toPaginated(await apiRequest<ApiPaginated<Payment>>(`/payments${listQuery(params)}`));
}

export async function listShipments(params: ListParams = {}): Promise<Paginated<Shipment>> {
  if (preview()) return previewApi.listShipments(params);
  return toPaginated(await apiRequest<ApiPaginated<Shipment>>(`/shipments${listQuery(params)}`));
}

export async function getShipment(id: string): Promise<Shipment> {
  if (preview()) {
    const shipments = await previewApi.listShipments({ page: 1, pageSize: 100 });
    const shipment = shipments.items.find((item) => item.id === id);
    if (!shipment) throw new Error("Shipment not found");
    return shipment;
  }
  return apiRequest(`/shipments/${id}`);
}

export async function listSubscriptions(params: ListParams = {}): Promise<Paginated<Subscription>> {
  if (preview()) return previewApi.listSubscriptions(params);
  return toPaginated(await apiRequest<ApiPaginated<Subscription>>(`/subscriptions${listQuery(params)}`));
}

export async function getSubscription(id: string): Promise<Subscription> {
  if (preview()) return previewApi.getSubscription(id);
  return apiRequest(`/subscriptions/${id}`);
}

export async function listSubscriptionActivations(id: string, params: ListParams = {}): Promise<Paginated<SubscriptionActivation>> {
  if (preview()) {
    const subscription = await previewApi.getSubscription(id);
    const activations = subscription.activations ?? [];
    return {
      items: activations,
      total: activations.length,
      page: params.page ?? 1,
      pageSize: params.limit ?? params.pageSize ?? 20,
    };
  }
  return toPaginated(
    await apiRequest<ApiPaginated<SubscriptionActivation>>(`/subscriptions/${id}/activations${listQuery(params)}`),
  );
}

export async function listEntitlements(params: ListParams = {}): Promise<Paginated<DigitalEntitlement>> {
  if (preview()) return previewApi.listEntitlements(params);
  return toPaginated(await apiRequest<ApiPaginated<DigitalEntitlement>>(`/digital-entitlements${listQuery(params)}`));
}

export async function listEvents(params: ListParams & { orderId?: string; eventType?: string } = {}): Promise<Paginated<OrderEvent>> {
  if (preview()) return previewApi.listEvents(params);
  return apiRequest(`/order-events${toQuery(params)}`);
}

export async function getDashboard(params: DashboardOverviewParams = {}): Promise<DashboardOverview> {
  if (preview()) return previewApi.dashboard(params);
  return apiRequest(`/dashboard/overview${toQuery(params)}`);
}

function unavailable(label: string) {
  return { label, value: "Unavailable", available: false };
}

export async function getSystemSnapshot(): Promise<SystemSnapshot> {
  const [api, live, ready, app] = await Promise.allSettled([getHealth(), getHealthLive(), getHealthReady(), getAppInfo()]);
  const workers = [
    "Payment worker",
    "Digital worker",
    "Subscription worker",
    "Physical worker",
    "Outbox worker",
    "Recovery worker",
  ].map((name) => ({ name, status: "Unavailable", available: false }));

  return {
    api: api.status === "fulfilled" ? api.value : null,
    live: live.status === "fulfilled" ? live.value : null,
    ready: ready.status === "fulfilled" ? ready.value : null,
    app: app.status === "fulfilled" ? app.value : null,
    workers,
    metrics: [
      unavailable("Pending order items"),
      unavailable("Processing order items"),
      unavailable("Retry-pending items"),
      unavailable("Failed items"),
      unavailable("Pending outbox events"),
      unavailable("Failed outbox events"),
      unavailable("RabbitMQ queue depth"),
      unavailable("Dead-letter queue depth"),
    ],
  };
}
