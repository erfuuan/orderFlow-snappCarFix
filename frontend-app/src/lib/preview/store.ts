import { addMoney, multiplyMoney } from "@/lib/money";
import type {
  CreateCustomerInput,
  CreateOrderInput,
  CreateProductInput,
  Customer,
  RetryOrderResponse,
  DashboardOverview,
  DashboardOverviewParams,
  DigitalEntitlement,
  Inventory,
  InventoryReservation,
  ListParams,
  OrderDetail,
  OrderEvent,
  OrderItem,
  OrderSummary,
  Paginated,
  Payment,
  Product,
  ProductType,
  Shipment,
  Subscription,
  UpdateProductInput,
} from "@/lib/types";

type PreviewState = {
  customers: Customer[];
  products: Product[];
  inventories: Inventory[];
  reservations: InventoryReservation[];
  orders: OrderDetail[];
  payments: Payment[];
  shipments: Shipment[];
  subscriptions: Subscription[];
  entitlements: DigitalEntitlement[];
  events: OrderEvent[];
  idempotency: Record<string, string>;
};

const STORAGE_KEY = "orderflow.previewStore";

function nowIso(offsetMinutes = 0): string {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

function id(): string {
  return crypto.randomUUID();
}

function paginate<T>(items: T[], params: ListParams = {}): Paginated<T> {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 10;
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize };
}

function seed(): PreviewState {
  const customers: Customer[] = [
    { id: "11111111-1111-4111-8111-111111111111", firstName: "امیر", lastName: "حسینی", phone: "09120000001", createdAt: nowIso(-4000), updatedAt: nowIso(-4000) },
    { id: "11111111-1111-4111-8111-111111111112", firstName: "سارا", lastName: "محمدی", phone: "09120000002", createdAt: nowIso(-3900), updatedAt: nowIso(-3900) },
    { id: "11111111-1111-4111-8111-111111111113", firstName: "علی", lastName: "کریمی", phone: "09120000003", createdAt: nowIso(-3800), updatedAt: nowIso(-3800) },
    { id: "11111111-1111-4111-8111-111111111114", firstName: "مهدی", lastName: "رضایی", phone: "09120000004", createdAt: nowIso(-3700), updatedAt: nowIso(-3700) },
  ];

  const products: Product[] = [
    { id: "22222222-2222-4222-8222-222222222221", name: "گزارش سلامت خودرو", description: "فایل دیجیتال گزارش", type: "DIGITAL", price: "450000", subscriptionDurationDays: null, metadata: { format: "pdf" }, status: "ACTIVE", availableQuantity: null, createdAt: nowIso(-5000), updatedAt: nowIso(-5000) },
    { id: "22222222-2222-4222-8222-222222222222", name: "اشتراک پشتیبانی ماهانه", description: "اشتراک ۳۰ روزه", type: "SUBSCRIPTION", price: "980000", subscriptionDurationDays: 30, metadata: null, status: "ACTIVE", availableQuantity: null, createdAt: nowIso(-4900), updatedAt: nowIso(-4900) },
    { id: "22222222-2222-4222-8222-222222222223", name: "لنت ترمز جلو", description: "قطعه فیزیکی", type: "PHYSICAL", price: "1850000", subscriptionDurationDays: null, metadata: null, status: "ACTIVE", availableQuantity: 18, createdAt: nowIso(-4800), updatedAt: nowIso(-4800) },
    { id: "22222222-2222-4222-8222-222222222224", name: "فیلتر روغن", description: "قطعه فیزیکی", type: "PHYSICAL", price: "320000", subscriptionDurationDays: null, metadata: null, status: "ACTIVE", availableQuantity: 4, createdAt: nowIso(-4700), updatedAt: nowIso(-4700) },
    { id: "22222222-2222-4222-8222-222222222225", name: "کد تخفیف سرویس", description: "دسترسی دیجیتال", type: "DIGITAL", price: "150000", subscriptionDurationDays: null, metadata: { format: "code" }, status: "ACTIVE", availableQuantity: null, createdAt: nowIso(-4600), updatedAt: nowIso(-4600) },
    { id: "22222222-2222-4222-8222-222222222226", name: "اشتراک فصلی کارفیکس", description: "اشتراک ۹۰ روزه", type: "SUBSCRIPTION", price: "2490000", subscriptionDurationDays: 90, metadata: null, status: "INACTIVE", availableQuantity: null, createdAt: nowIso(-4500), updatedAt: nowIso(-4500) },
  ];

  const inventories: Inventory[] = [
    { id: "33333333-3333-4333-8333-333333333331", productId: products[2].id, productName: products[2].name, availableQuantity: 18, reservedQuantity: 2, createdAt: nowIso(-4800), updatedAt: nowIso(-20) },
    { id: "33333333-3333-4333-8333-333333333332", productId: products[3].id, productName: products[3].name, availableQuantity: 4, reservedQuantity: 0, createdAt: nowIso(-4700), updatedAt: nowIso(-15) },
  ];

  const state: PreviewState = {
    customers,
    products,
    inventories,
    reservations: [],
    orders: [],
    payments: [],
    shipments: [],
    subscriptions: [],
    entitlements: [],
    events: [],
    idempotency: {},
  };

  createCompletedOrder(state, customers[0], [products[0]], "COMPLETED", -180);
  createCompletedOrder(state, customers[1], [products[2]], "COMPLETED", -120);
  createCompletedOrder(state, customers[2], [products[1], products[3]], "PARTIALLY_FAILED", -80);
  createCompletedOrder(state, customers[3], [products[4]], "FAILED", -40);
  createProcessingOrder(state, customers[0], [products[0], products[1], products[2]]);

  return state;
}

function addEvent(state: PreviewState, event: Omit<OrderEvent, "id">): void {
  const record: OrderEvent = { id: id(), ...event };
  state.events.push(record);
  const order = state.orders.find((item) => item.id === event.orderId);
  if (order) order.events.push(record);
}

function toSummary(order: OrderDetail): OrderSummary {
  return {
    id: order.id,
    customerId: order.customerId,
    customerName: order.customerName,
    status: order.status,
    paymentStatus: order.paymentStatus,
    totalAmount: order.totalAmount,
    itemCount: order.itemCount,
    itemTypes: order.itemTypes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function createCompletedOrder(
  state: PreviewState,
  customer: Customer,
  products: Product[],
  status: OrderDetail["status"],
  offsetMinutes: number,
): void {
  const createdAt = nowIso(offsetMinutes);
  const orderId = id();
  const items: OrderItem[] = products.map((product, index) => {
    const failed = status !== "COMPLETED" && index === products.length - 1;
    return {
      id: id(),
      orderId,
      productId: product.id,
      productName: product.name,
      productType: product.type,
      quantity: 1,
      unitPrice: product.price,
      totalAmount: product.price,
      status: failed ? "FAILED" : "COMPLETED",
      attempts: failed ? 3 : 1,
      maxAttempts: 3,
      nextRetryAt: null,
      failureReason: failed ? (status === "FAILED" ? "PAYMENT_FAILED" : "INSUFFICIENT_INVENTORY") : null,
      completedAt: failed ? null : createdAt,
      fulfillment: {},
    };
  });
  const totalAmount = items.reduce((sum, item) => addMoney(sum, item.totalAmount), "0");
  const paymentFailed = status === "FAILED";
  const payment: Payment = {
    id: id(),
    orderId,
    amount: totalAmount,
    status: paymentFailed ? "FAILED" : "SUCCEEDED",
    reference: `PAY-${orderId.slice(0, 8)}`,
    attempts: 1,
    failureReason: paymentFailed ? "CARD_DECLINED" : null,
    paidAt: paymentFailed ? null : createdAt,
    createdAt,
    updatedAt: createdAt,
  };
  const order: OrderDetail = {
    id: orderId,
    customerId: customer.id,
    customerName: `${customer.firstName} ${customer.lastName}`,
    status,
    paymentStatus: payment.status,
    totalAmount,
    itemCount: items.length,
    itemTypes: items.map((item) => item.productType),
    createdAt,
    updatedAt: createdAt,
    failureReason: status === "COMPLETED" ? null : items.find((item) => item.failureReason)?.failureReason ?? payment.failureReason,
    completedAt: status === "COMPLETED" || status === "PARTIALLY_FAILED" ? createdAt : null,
    customer,
    payment,
    items,
    events: [],
  };
  state.orders.push(order);
  state.payments.push(payment);
  addEvent(state, { orderId, orderItemId: null, eventType: "ORDER_CREATED", previousStatus: null, newStatus: "PENDING", metadata: null, createdAt });
  addEvent(state, { orderId, orderItemId: null, eventType: paymentFailed ? "PAYMENT_FAILED" : "PAYMENT_SUCCEEDED", previousStatus: "PROCESSING", newStatus: payment.status, metadata: null, createdAt });
  for (const item of items) {
    if (item.status === "COMPLETED") {
      fulfillItem(state, order, item, createdAt);
      addEvent(state, { orderId, orderItemId: item.id, eventType: "ITEM_COMPLETED", previousStatus: "PROCESSING", newStatus: "COMPLETED", metadata: { productType: item.productType }, createdAt });
    } else if (item.status === "FAILED") {
      addEvent(state, { orderId, orderItemId: item.id, eventType: "ITEM_FAILED", previousStatus: "PROCESSING", newStatus: "FAILED", metadata: { reason: item.failureReason }, createdAt });
    }
  }
  addEvent(state, {
    orderId,
    orderItemId: null,
    eventType: status === "COMPLETED" ? "ORDER_COMPLETED" : status === "PARTIALLY_FAILED" ? "ORDER_PARTIALLY_FAILED" : "ORDER_FAILED",
    previousStatus: "PROCESSING",
    newStatus: status,
    metadata: null,
    createdAt,
  });
}

function createProcessingOrder(state: PreviewState, customer: Customer, products: Product[]): void {
  const createdAt = nowIso(0);
  const order = buildOrder(state, customer, products.map((product) => ({ productId: product.id, quantity: 1 })), createdAt);
  order.status = "PROCESSING";
  order.paymentStatus = "SUCCEEDED";
  if (order.payment) {
    order.payment.status = "SUCCEEDED";
    order.payment.paidAt = createdAt;
  }
  for (const item of order.items) {
    item.status = "PROCESSING";
    item.attempts = 1;
  }
  addEvent(state, { orderId: order.id, orderItemId: null, eventType: "PAYMENT_SUCCEEDED", previousStatus: "PROCESSING", newStatus: "SUCCEEDED", metadata: null, createdAt });
}

function fulfillItem(state: PreviewState, order: OrderDetail, item: OrderItem, at: string): void {
  if (item.productType === "DIGITAL") {
    const entitlement: DigitalEntitlement = {
      id: id(),
      customerId: order.customerId,
      customerName: order.customerName,
      productId: item.productId,
      productName: item.productName,
      orderId: order.id,
      orderItemId: item.id,
      status: "ACTIVE",
      grantedAt: at,
      revokedAt: null,
    };
    state.entitlements.push(entitlement);
    item.fulfillment = { entitlementStatus: "ACTIVE", grantedAt: at };
  }
  if (item.productType === "SUBSCRIPTION") {
    const product = state.products.find((entry) => entry.id === item.productId);
    const duration = product?.subscriptionDurationDays ?? 30;
    const expires = new Date(Date.parse(at) + duration * 86_400_000).toISOString();
    let subscription = state.subscriptions.find((entry) => entry.customerId === order.customerId && entry.productId === item.productId);
    const previous = subscription?.expiresAt ?? null;
    if (!subscription) {
      subscription = {
        id: id(),
        customerId: order.customerId,
        customerName: order.customerName,
        productId: item.productId,
        productName: item.productName,
        status: "ACTIVE",
        startsAt: at,
        expiresAt: expires,
        remainingValidityMs: duration * 86_400_000,
        activationCount: 0,
        createdAt: at,
        updatedAt: at,
        activations: [],
      };
      state.subscriptions.push(subscription);
    } else {
      subscription.expiresAt = expires;
      subscription.status = "ACTIVE";
    }
    const activation = {
      id: id(),
      subscriptionId: subscription.id,
      orderId: order.id,
      orderItemId: item.id,
      durationDays: duration,
      previousExpiresAt: previous,
      newExpiresAt: expires,
      createdAt: at,
    };
    subscription.activations = [...(subscription.activations ?? []), activation];
    subscription.activationCount = subscription.activations.length;
    subscription.remainingValidityMs = Math.max(0, Date.parse(subscription.expiresAt) - Date.now());
    subscription.updatedAt = at;
    item.fulfillment = {
      subscriptionStatus: "ACTIVE",
      activatedAt: at,
      previousExpiresAt: previous,
      newExpiresAt: expires,
    };
  }
  if (item.productType === "PHYSICAL") {
    const inventory = state.inventories.find((entry) => entry.productId === item.productId);
    if (inventory) {
      inventory.reservedQuantity += item.quantity;
      inventory.availableQuantity = Math.max(0, inventory.availableQuantity - item.quantity);
      inventory.updatedAt = at;
      const product = state.products.find((entry) => entry.id === item.productId);
      if (product) product.availableQuantity = inventory.availableQuantity;
    }
    const reservation: InventoryReservation = {
      id: id(),
      inventoryId: inventory?.id ?? id(),
      orderItemId: item.id,
      quantity: item.quantity,
      status: "CONFIRMED",
      reservedAt: at,
      confirmedAt: at,
      releasedAt: null,
    };
    state.reservations.push(reservation);
    const shipment: Shipment = {
      id: id(),
      orderId: order.id,
      orderItemId: item.id,
      productName: item.productName,
      trackingCode: `TRK-${item.id.slice(0, 8)}`,
      status: "CREATED",
      createdAt: at,
      shippedAt: null,
      deliveredAt: null,
    };
    state.shipments.push(shipment);
    item.fulfillment = {
      reservationStatus: "CONFIRMED",
      reservedQuantity: item.quantity,
      shipmentStatus: "CREATED",
      trackingCode: shipment.trackingCode,
    };
    addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "INVENTORY_RESERVED", previousStatus: null, newStatus: "RESERVED", metadata: { quantity: item.quantity }, createdAt: at });
    addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "SHIPMENT_CREATED", previousStatus: null, newStatus: "CREATED", metadata: { trackingCode: shipment.trackingCode }, createdAt: at });
  }
}

function buildOrder(state: PreviewState, customer: Customer, items: CreateOrderInput["items"], createdAt: string): OrderDetail {
  const orderId = id();
  const orderItems: OrderItem[] = items.map((entry) => {
    const product = state.products.find((item) => item.id === entry.productId);
    if (!product) throw new Error("Product not found");
    return {
      id: id(),
      orderId,
      productId: product.id,
      productName: product.name,
      productType: product.type,
      quantity: entry.quantity,
      unitPrice: product.price,
      totalAmount: multiplyMoney(product.price, entry.quantity),
      status: "PENDING",
      attempts: 0,
      maxAttempts: 3,
      nextRetryAt: null,
      failureReason: null,
      completedAt: null,
      fulfillment: {},
    };
  });
  const totalAmount = orderItems.reduce((sum, item) => addMoney(sum, item.totalAmount), "0");
  const payment: Payment = {
    id: id(),
    orderId,
    amount: totalAmount,
    status: "PENDING",
    reference: `PAY-${orderId.slice(0, 8)}`,
    attempts: 0,
    failureReason: null,
    paidAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  const order: OrderDetail = {
    id: orderId,
    customerId: customer.id,
    customerName: `${customer.firstName} ${customer.lastName}`,
    status: "PENDING",
    paymentStatus: "PENDING",
    totalAmount,
    itemCount: orderItems.length,
    itemTypes: orderItems.map((item) => item.productType),
    createdAt,
    updatedAt: createdAt,
    failureReason: null,
    completedAt: null,
    customer,
    payment,
    items: orderItems,
    events: [],
  };
  state.orders.unshift(order);
  state.payments.unshift(payment);
  addEvent(state, { orderId, orderItemId: null, eventType: "ORDER_CREATED", previousStatus: null, newStatus: "PENDING", metadata: { preview: true }, createdAt });
  return order;
}

function loadState(): PreviewState {
  if (typeof window === "undefined") return seed();
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const initial = seed();
    saveState(initial);
    return initial;
  }
  try {
    return JSON.parse(raw) as PreviewState;
  } catch {
    const initial = seed();
    saveState(initial);
    return initial;
  }
}

function saveState(state: PreviewState): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function withState<T>(mutator: (state: PreviewState) => T): T {
  const state = loadState();
  tick(state);
  const result = mutator(state);
  saveState(state);
  return result;
}

function tick(state: PreviewState): void {
  const current = Date.now();
  for (const order of state.orders) {
    if (["COMPLETED", "PARTIALLY_FAILED", "FAILED", "CANCELLED"].includes(order.status)) continue;
    const age = current - Date.parse(order.createdAt);
    const stamp = new Date().toISOString();
    if (order.status === "PENDING" && age > 800) {
      order.status = "PAYMENT_PROCESSING";
      order.paymentStatus = "PROCESSING";
      if (order.payment) {
        order.payment.status = "PROCESSING";
        order.payment.attempts = 1;
        order.payment.updatedAt = stamp;
      }
      order.updatedAt = stamp;
      addEvent(state, { orderId: order.id, orderItemId: null, eventType: "PAYMENT_STARTED", previousStatus: "PENDING", newStatus: "PROCESSING", metadata: { preview: true }, createdAt: stamp });
    }
    if (order.status === "PAYMENT_PROCESSING" && age > 1800) {
      const failPayment = order.customer?.phone?.includes("00000000");
      const timeoutPayment = order.customer?.phone?.includes("00000001");
      if (failPayment || timeoutPayment) {
        order.status = "FAILED";
        order.paymentStatus = timeoutPayment ? "TIMEOUT" : "FAILED";
        order.failureReason = timeoutPayment ? "PAYMENT_TIMEOUT" : "PAYMENT_FAILED";
        if (order.payment) {
          order.payment.status = timeoutPayment ? "TIMEOUT" : "FAILED";
          order.payment.failureReason = order.failureReason;
          order.payment.updatedAt = stamp;
        }
        for (const item of order.items) item.status = "CANCELLED";
        order.updatedAt = stamp;
        addEvent(state, {
          orderId: order.id,
          orderItemId: null,
          eventType: timeoutPayment ? "PAYMENT_TIMEOUT" : "PAYMENT_FAILED",
          previousStatus: "PROCESSING",
          newStatus: order.paymentStatus,
          metadata: { preview: true },
          createdAt: stamp,
        });
        addEvent(state, { orderId: order.id, orderItemId: null, eventType: "ORDER_FAILED", previousStatus: "PAYMENT_PROCESSING", newStatus: "FAILED", metadata: { preview: true }, createdAt: stamp });
        continue;
      }
      order.status = "PROCESSING";
      order.paymentStatus = "SUCCEEDED";
      if (order.payment) {
        order.payment.status = "SUCCEEDED";
        order.payment.paidAt = stamp;
        order.payment.updatedAt = stamp;
      }
      order.updatedAt = stamp;
      addEvent(state, { orderId: order.id, orderItemId: null, eventType: "PAYMENT_SUCCEEDED", previousStatus: "PROCESSING", newStatus: "SUCCEEDED", metadata: { preview: true }, createdAt: stamp });
    }
    if (order.status === "PROCESSING") {
      for (const item of order.items) {
        if (item.status === "PENDING" && age > 2400) {
          item.status = "PROCESSING";
          item.attempts += 1;
          addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "ITEM_PROCESSING_STARTED", previousStatus: "PENDING", newStatus: "PROCESSING", metadata: { productType: item.productType, preview: true }, createdAt: stamp });
        }
        if (item.status === "RETRY_PENDING" && item.nextRetryAt && Date.parse(item.nextRetryAt) <= current) {
          item.status = "PROCESSING";
          item.attempts += 1;
          item.nextRetryAt = null;
          addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "ITEM_PROCESSING_STARTED", previousStatus: "RETRY_PENDING", newStatus: "PROCESSING", metadata: { preview: true }, createdAt: stamp });
        }
        if (item.status === "PROCESSING" && age > 3600 + item.attempts * 400) {
          const inventory = state.inventories.find((entry) => entry.productId === item.productId);
          const insufficient = item.productType === "PHYSICAL" && inventory != null && inventory.availableQuantity < item.quantity;
          if (insufficient) {
            if (item.attempts < item.maxAttempts) {
              item.status = "RETRY_PENDING";
              item.nextRetryAt = new Date(current + 4000).toISOString();
              item.failureReason = "INSUFFICIENT_INVENTORY";
              addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "RETRY_SCHEDULED", previousStatus: "PROCESSING", newStatus: "RETRY_PENDING", metadata: { preview: true }, createdAt: stamp });
            } else {
              item.status = "FAILED";
              item.failureReason = "INSUFFICIENT_INVENTORY";
              addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "ITEM_FAILED", previousStatus: "PROCESSING", newStatus: "FAILED", metadata: { preview: true }, createdAt: stamp });
            }
          } else {
            item.status = "COMPLETED";
            item.completedAt = stamp;
            item.failureReason = null;
            fulfillItem(state, order, item, stamp);
            addEvent(state, { orderId: order.id, orderItemId: item.id, eventType: "ITEM_COMPLETED", previousStatus: "PROCESSING", newStatus: "COMPLETED", metadata: { productType: item.productType, preview: true }, createdAt: stamp });
          }
        }
      }
      const pending = order.items.some((item) => ["PENDING", "PROCESSING", "RETRY_PENDING"].includes(item.status));
      if (!pending) {
        const failed = order.items.filter((item) => item.status === "FAILED").length;
        const completed = order.items.filter((item) => item.status === "COMPLETED").length;
        order.status = failed === 0 ? "COMPLETED" : completed === 0 ? "FAILED" : "PARTIALLY_FAILED";
        order.completedAt = stamp;
        order.updatedAt = stamp;
        order.failureReason = failed > 0 ? order.items.find((item) => item.failureReason)?.failureReason ?? "ITEM_FAILED" : null;
        addEvent(state, {
          orderId: order.id,
          orderItemId: null,
          eventType: order.status === "COMPLETED" ? "ORDER_COMPLETED" : order.status === "PARTIALLY_FAILED" ? "ORDER_PARTIALLY_FAILED" : "ORDER_FAILED",
          previousStatus: "PROCESSING",
          newStatus: order.status,
          metadata: { preview: true },
          createdAt: stamp,
        });
      }
    }
  }
}

function matchesSearch(value: string, search?: string): boolean {
  if (!search) return true;
  return value.toLowerCase().includes(search.toLowerCase());
}

function inRange(iso: string, from?: string, to?: string): boolean {
  const time = Date.parse(iso);
  if (from && time < Date.parse(from)) return false;
  if (to && time > Date.parse(`${to}T23:59:59.999Z`)) return false;
  return true;
}

export const previewApi = {
  reset() {
    saveState(seed());
  },
  listCustomers(params: ListParams = {}) {
    return withState((state) =>
      paginate(
        state.customers.filter((customer) => matchesSearch(`${customer.firstName} ${customer.lastName} ${customer.phone ?? ""}`, params.search)),
        params,
      ),
    );
  },
  createCustomer(input: CreateCustomerInput) {
    return withState((state) => {
      const customer: Customer = {
        id: id(),
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone ?? null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      state.customers.unshift(customer);
      return customer;
    });
  },
  listProducts(params: ListParams = {}) {
    return withState((state) =>
      paginate(
        state.products.filter((product) => {
          if (params.status && product.status !== params.status) return false;
          return matchesSearch(`${product.name} ${product.type}`, params.search);
        }),
        params,
      ),
    );
  },
  createProduct(input: CreateProductInput) {
    return withState((state) => {
      const product: Product = {
        id: id(),
        name: input.name,
        description: input.description ?? null,
        type: input.type,
        price: input.price,
        subscriptionDurationDays: input.type === "SUBSCRIPTION" ? input.subscriptionDurationDays ?? 30 : null,
        metadata: input.metadata ?? null,
        status: input.status,
        availableQuantity: input.type === "PHYSICAL" ? input.initialQuantity ?? 0 : null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      state.products.unshift(product);
      if (product.type === "PHYSICAL") {
        state.inventories.unshift({
          id: id(),
          productId: product.id,
          productName: product.name,
          availableQuantity: product.availableQuantity ?? 0,
          reservedQuantity: 0,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        });
      }
      return product;
    });
  },
  updateProduct(productId: string, input: UpdateProductInput) {
    return withState((state) => {
      const product = state.products.find((entry) => entry.id === productId);
      if (!product) throw new Error("Product not found");
      Object.assign(product, {
        name: input.name ?? product.name,
        description: input.description ?? product.description,
        price: input.price ?? product.price,
        status: input.status ?? product.status,
        subscriptionDurationDays: input.subscriptionDurationDays ?? product.subscriptionDurationDays,
        updatedAt: nowIso(),
      });
      return product;
    });
  },
  listInventories(params: ListParams = {}) {
    return withState((state) => paginate(state.inventories.filter((item) => matchesSearch(item.productName, params.search)), params));
  },
  getInventory(id: string) {
    return withState((state) => {
      const inventory = state.inventories.find((entry) => entry.id === id);
      if (!inventory) throw new Error("Inventory not found");
      const product = state.products.find((entry) => entry.id === inventory.productId);
      return {
        ...inventory,
        createdAt: inventory.createdAt ?? inventory.updatedAt,
        product: {
          id: inventory.productId,
          name: product?.name ?? inventory.productName,
          type: product?.type ?? "PHYSICAL",
        },
        reservations: state.reservations.filter((item) => item.inventoryId === id),
      };
    });
  },
  listReservations(inventoryId: string) {
    return withState((state) => state.reservations.filter((item) => item.inventoryId === inventoryId));
  },
  adjustInventory(inventoryId: string, delta: number) {
    return withState((state) => {
      const inventory = state.inventories.find((entry) => entry.id === inventoryId);
      if (!inventory) throw new Error("Inventory not found");
      inventory.availableQuantity = Math.max(0, inventory.availableQuantity + delta);
      inventory.updatedAt = nowIso();
      const product = state.products.find((entry) => entry.id === inventory.productId);
      if (product) product.availableQuantity = inventory.availableQuantity;
      return inventory;
    });
  },
  listOrders(params: ListParams = {}) {
    return withState((state) => {
      const items = state.orders
        .filter((order) => {
          if (params.status && order.status !== params.status) return false;
          if (!inRange(order.createdAt, params.from, params.to)) return false;
          return matchesSearch(`${order.id} ${order.customerName}`, params.search);
        })
        .map(toSummary);
      return paginate(items, params);
    });
  },
  getOrder(orderId: string) {
    return withState((state) => {
      const order = state.orders.find((entry) => entry.id === orderId);
      if (!order) throw new Error("Order not found");
      order.events = state.events.filter((event) => event.orderId === orderId).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      return structuredClone(order);
    });
  },
  createOrder(input: CreateOrderInput & { customerId: string }, idempotencyKey: string) {
    return withState((state) => {
      const mapKey = `${input.customerId}:${idempotencyKey}`;
      const existingId = state.idempotency[mapKey];
      if (existingId) {
        const existing = state.orders.find((order) => order.id === existingId);
        if (existing) return structuredClone(existing);
      }
      const customer = state.customers.find((entry) => entry.id === input.customerId);
      if (!customer) throw new Error("Customer not found");
      if (input.items.length === 0) throw new Error("At least one item is required");
      const order = buildOrder(state, customer, input.items, nowIso());
      state.idempotency[mapKey] = order.id;
      return structuredClone(order);
    });
  },
  retryOrder(orderId: string): RetryOrderResponse {
    return withState((state) => {
      const order = state.orders.find((entry) => entry.id === orderId);
      if (!order) throw new Error("Order not found");
      if (order.payment?.status !== "SUCCEEDED") throw new Error("This order cannot be retried");
      if (["CANCELLED", "COMPLETED"].includes(order.status)) throw new Error("This order cannot be retried");
      const scheduledItemIds: string[] = [];
      for (const item of order.items) {
        if (item.status !== "FAILED") continue;
        item.status = "PENDING";
        item.maxAttempts = Math.min(Math.max(item.maxAttempts, item.attempts + 3), 12);
        item.nextRetryAt = null;
        item.failureReason = null;
        item.completedAt = null;
        scheduledItemIds.push(item.id);
        addEvent(state, {
          orderId: order.id,
          orderItemId: item.id,
          eventType: "RETRY_SCHEDULED",
          previousStatus: "FAILED",
          newStatus: "PENDING",
          metadata: { trigger: "MANUAL", preview: true, attempts: item.attempts, newMaxAttempts: item.maxAttempts },
          createdAt: nowIso(),
        });
      }
      if (scheduledItemIds.length === 0) throw new Error("No eligible failed items exist");
      order.status = "PROCESSING";
      order.failureReason = null;
      order.completedAt = null;
      order.updatedAt = nowIso();
      return {
        orderId: order.id,
        status: order.status,
        scheduledCount: scheduledItemIds.length,
        scheduledItemIds,
        skippedItems: [],
      };
    });
  },
  retryItem(orderId: string, itemId: string): RetryOrderResponse {
    return withState((state) => {
      const order = state.orders.find((entry) => entry.id === orderId);
      const item = order?.items.find((entry) => entry.id === itemId);
      if (!order || !item) throw new Error("Item not found");
      if (item.status !== "FAILED" || order.payment?.status !== "SUCCEEDED") throw new Error("This item cannot be retried");
      item.status = "PENDING";
      item.maxAttempts = Math.min(Math.max(item.maxAttempts, item.attempts + 3), 12);
      item.nextRetryAt = null;
      item.failureReason = null;
      item.completedAt = null;
      order.status = "PROCESSING";
      order.completedAt = null;
      order.failureReason = null;
      order.updatedAt = nowIso();
      addEvent(state, {
        orderId: order.id,
        orderItemId: item.id,
        eventType: "RETRY_SCHEDULED",
        previousStatus: "FAILED",
        newStatus: "PENDING",
        metadata: { trigger: "MANUAL", preview: true, attempts: item.attempts, newMaxAttempts: item.maxAttempts },
        createdAt: nowIso(),
      });
      return {
        orderId: order.id,
        status: order.status,
        scheduledCount: 1,
        scheduledItemIds: [item.id],
        skippedItems: [],
      };
    });
  },
  cancelOrder(orderId: string) {
    return withState((state) => {
      const order = state.orders.find((entry) => entry.id === orderId);
      if (!order) throw new Error("Order not found");
      if (order.status === "CANCELLED") return structuredClone(order);
      if (order.status !== "PENDING" || order.paymentStatus !== "PENDING" || (order.payment && order.payment.attempts !== 0)) {
        throw new Error("This order cannot be cancelled");
      }
      order.status = "CANCELLED";
      order.paymentStatus = "CANCELLED";
      order.updatedAt = nowIso();
      if (order.payment) order.payment.status = "CANCELLED";
      for (const item of order.items) item.status = "CANCELLED";
      addEvent(state, { orderId, orderItemId: null, eventType: "ORDER_CANCELLED", previousStatus: "PENDING", newStatus: "CANCELLED", metadata: { preview: true }, createdAt: nowIso() });
      return structuredClone(order);
    });
  },
  listPayments(params: ListParams = {}) {
    return withState((state) => paginate(state.payments.filter((item) => !params.status || item.status === params.status), params));
  },
  listShipments(params: ListParams = {}) {
    return withState((state) =>
      paginate(
        state.shipments.filter(
          (item) =>
            (!params.status || item.status === params.status) &&
            (!params.orderId || item.orderId === params.orderId) &&
            (!params.orderItemId || item.orderItemId === params.orderItemId) &&
            (!params.trackingCode || item.trackingCode === params.trackingCode),
        ),
        params,
      ),
    );
  },
  listSubscriptions(params: ListParams = {}) {
    return withState((state) => paginate(state.subscriptions.filter((item) => matchesSearch(`${item.customerName} ${item.productName}`, params.search)), params));
  },
  getSubscription(idValue: string) {
    return withState((state) => {
      const subscription = state.subscriptions.find((entry) => entry.id === idValue);
      if (!subscription) throw new Error("Subscription not found");
      return subscription;
    });
  },
  listEntitlements(params: ListParams = {}) {
    return withState((state) => paginate(state.entitlements.filter((item) => !params.status || item.status === params.status), params));
  },
  listEvents(params: ListParams & { orderId?: string; eventType?: string } = {}) {
    return withState((state) => {
      const items = state.events
        .filter((event) => {
          if (params.orderId && event.orderId !== params.orderId) return false;
          if (params.eventType && event.eventType !== params.eventType) return false;
          return true;
        })
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return paginate(items, params);
    });
  },
  dashboard(params: DashboardOverviewParams = {}): DashboardOverview {
    return withState((state) => {
      const days = params.period === "30d" ? 30 : params.period === "90d" ? 90 : 7;
      const to = params.to ? new Date(`${params.to}T00:00:00+03:30`) : startOfTehranDay(new Date(), 1);
      const from = params.from ? new Date(`${params.from}T00:00:00+03:30`) : startOfTehranDay(new Date(), -(days - 1));
      const duration = to.getTime() - from.getTime();
      const previousFrom = new Date(from.getTime() - duration);
      const inCurrent = (iso: string) => {
        const time = Date.parse(iso);
        return time >= from.getTime() && time < to.getTime();
      };
      const inPrevious = (iso: string) => {
        const time = Date.parse(iso);
        return time >= previousFrom.getTime() && time < from.getTime();
      };
      const currentOrders = state.orders.filter((order) => inCurrent(order.createdAt));
      const previousOrders = state.orders.filter((order) => inPrevious(order.createdAt));
      const revenue = (orders: typeof currentOrders) =>
        orders
          .map((order) => order.payment)
          .filter((payment): payment is Payment => payment?.status === "SUCCEEDED" && payment.paidAt != null && inCurrent(payment.paidAt))
          .reduce((sum, payment) => addMoney(sum, payment.amount), "0");
      const previousRevenue = previousOrders
        .map((order) => order.payment)
        .filter((payment): payment is Payment => payment?.status === "SUCCEEDED" && payment.paidAt != null && inPrevious(payment.paidAt))
        .reduce((sum, payment) => addMoney(sum, payment.amount), "0");
      const change = (current: number, previous: number) => {
        if (current === 0 && previous === 0) return 0;
        if (previous === 0) return current > 0 ? null : 0;
        return Math.round(((current - previous) / previous) * 10000) / 100;
      };
      const types: ProductType[] = ["DIGITAL", "SUBSCRIPTION", "PHYSICAL"];
      const items = currentOrders.flatMap((order) => order.items);
      const trend: DashboardOverview["orderTrend"] = [];
      for (let cursor = new Date(from); cursor < to; cursor = new Date(cursor.getTime() + 86_400_000)) {
        const date = cursor.toISOString().slice(0, 10);
        const dayOrders = currentOrders.filter((order) => order.createdAt.slice(0, 10) === date);
        trend.push({
          date,
          total: dayOrders.length,
          completed: dayOrders.filter((order) => order.status === "COMPLETED").length,
          failed: dayOrders.filter((order) => order.status === "FAILED").length,
        });
      }
      const currentRevenue = revenue(currentOrders);
      return {
        period: { from: from.toISOString(), to: to.toISOString(), timezone: "Asia/Tehran" },
        summary: {
          totalRevenue: {
            value: currentRevenue,
            previousValue: previousRevenue,
            changePercentage: change(Number(currentRevenue), Number(previousRevenue)),
          },
          totalOrders: {
            value: currentOrders.length,
            previousValue: previousOrders.length,
            changePercentage: change(currentOrders.length, previousOrders.length),
          },
          completedOrders: {
            value: currentOrders.filter((order) => order.status === "COMPLETED").length,
            previousValue: previousOrders.filter((order) => order.status === "COMPLETED").length,
            changePercentage: change(
              currentOrders.filter((order) => order.status === "COMPLETED").length,
              previousOrders.filter((order) => order.status === "COMPLETED").length,
            ),
          },
          failedOrders: {
            value: currentOrders.filter((order) => order.status === "FAILED").length,
            previousValue: previousOrders.filter((order) => order.status === "FAILED").length,
            changePercentage: change(
              currentOrders.filter((order) => order.status === "FAILED").length,
              previousOrders.filter((order) => order.status === "FAILED").length,
            ),
          },
        },
        orderTrend: trend,
        itemTypeDistribution: {
          totalItems: items.length,
          items: types.map((type) => {
            const count = items.filter((item) => item.productType === type).length;
            return { type, count, percentage: items.length === 0 ? 0 : Math.round((count / items.length) * 10000) / 100 };
          }),
        },
        fulfillmentStats: types.map((type) => {
          const typed = items.filter((item) => item.productType === type);
          const completed = typed.filter((item) => item.status === "COMPLETED").length;
          return {
            type,
            total: typed.length,
            completed,
            failed: typed.filter((item) => item.status === "FAILED").length,
            pending: typed.filter((item) => item.status === "PENDING").length,
            processing: typed.filter((item) => item.status === "PROCESSING").length,
            retryPending: typed.filter((item) => item.status === "RETRY_PENDING").length,
            cancelled: typed.filter((item) => item.status === "CANCELLED").length,
            completionRate: typed.length === 0 ? 0 : Math.round((completed / typed.length) * 10000) / 100,
          };
        }),
        recentOrders: [...currentOrders]
          .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id))
          .slice(0, 10)
          .map((order) => ({
            id: order.id,
            customer: {
              id: order.customerId,
              firstName: order.customerName.split(" ")[0] ?? order.customerName,
              lastName: order.customerName.split(" ").slice(1).join(" ") || order.customerName,
            },
            productTypes: order.itemTypes,
            itemCount: order.itemCount,
            totalAmount: order.totalAmount,
            status: order.status,
            paymentStatus: order.paymentStatus,
            createdAt: order.createdAt,
          })),
        generatedAt: new Date().toISOString(),
      };
    });
  },
};

function startOfTehranDay(now: Date, dayOffset: number): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const base = new Date(`${ymd}T00:00:00+03:30`);
  return new Date(base.getTime() + dayOffset * 86_400_000);
}
