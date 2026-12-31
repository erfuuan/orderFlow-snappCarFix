export type ApiChecklistItem = {
  method: string;
  path: string;
  purposeKey:
    | "appInfo"
    | "health"
    | "live"
    | "ready"
    | "listCustomers"
    | "createCustomer"
    | "updateCustomer"
    | "listProducts"
    | "createProduct"
    | "updateProduct"
    | "listInventories"
    | "getInventory"
    | "restockInventory"
    | "listOrders"
    | "createOrder"
    | "getOrder"
    | "retryOrder"
    | "retryItem"
    | "cancelOrder"
    | "listPayments"
    | "listShipments"
    | "getShipment"
    | "listSubscriptions"
    | "listDigital"
    | "listEvents"
    | "dashboard"
    | "metrics";
  exists: boolean;
};

export const API_CHECKLIST: ApiChecklistItem[] = [
  { method: "GET", path: "/api/v1", purposeKey: "appInfo", exists: true },
  { method: "GET", path: "/api/v1/health", purposeKey: "health", exists: true },
  { method: "GET", path: "/api/v1/health/live", purposeKey: "live", exists: true },
  { method: "GET", path: "/api/v1/health/ready", purposeKey: "ready", exists: true },
  { method: "GET", path: "/api/v1/customers", purposeKey: "listCustomers", exists: true },
  { method: "POST", path: "/api/v1/customers", purposeKey: "createCustomer", exists: true },
  { method: "PATCH", path: "/api/v1/customers/:id", purposeKey: "updateCustomer", exists: true },
  { method: "GET", path: "/api/v1/products", purposeKey: "listProducts", exists: true },
  { method: "POST", path: "/api/v1/products", purposeKey: "createProduct", exists: true },
  { method: "PATCH", path: "/api/v1/products/:id", purposeKey: "updateProduct", exists: true },
  { method: "GET", path: "/api/v1/inventories", purposeKey: "listInventories", exists: true },
  { method: "GET", path: "/api/v1/inventories/:id", purposeKey: "getInventory", exists: true },
  { method: "POST", path: "/api/v1/inventories/:id/restock", purposeKey: "restockInventory", exists: true },
  { method: "GET", path: "/api/v1/orders", purposeKey: "listOrders", exists: true },
  { method: "POST", path: "/api/v1/orders", purposeKey: "createOrder", exists: true },
  { method: "GET", path: "/api/v1/orders/:id", purposeKey: "getOrder", exists: true },
  { method: "POST", path: "/api/v1/orders/:id/retry", purposeKey: "retryOrder", exists: true },
  { method: "POST", path: "/api/v1/orders/:id/items/:itemId/retry", purposeKey: "retryItem", exists: true },
  { method: "POST", path: "/api/v1/orders/:id/cancel", purposeKey: "cancelOrder", exists: true },
  { method: "GET", path: "/api/v1/payments", purposeKey: "listPayments", exists: true },
  { method: "GET", path: "/api/v1/shipments", purposeKey: "listShipments", exists: true },
  { method: "GET", path: "/api/v1/shipments/:id", purposeKey: "getShipment", exists: true },
  { method: "GET", path: "/api/v1/subscriptions", purposeKey: "listSubscriptions", exists: true },
  { method: "GET", path: "/api/v1/digital-entitlements", purposeKey: "listDigital", exists: true },
  { method: "GET", path: "/api/v1/order-events", purposeKey: "listEvents", exists: false },
  { method: "GET", path: "/api/v1/dashboard/overview", purposeKey: "dashboard", exists: true },
  { method: "GET", path: "/api/v1/metrics", purposeKey: "metrics", exists: false },
];
