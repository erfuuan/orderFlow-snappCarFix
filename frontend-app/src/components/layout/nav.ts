import {
  Activity,
  CreditCard,
  FileKey,
  HeartPulse,
  LayoutDashboard,
  Package,
  Repeat,
  ShoppingCart,
  Truck,
  Users,
  Warehouse,
} from "lucide-react";

export const NAV_ITEMS = [
  { href: "/", key: "dashboard", icon: LayoutDashboard },
  { href: "/orders", key: "orders", icon: ShoppingCart },
  { href: "/products", key: "products", icon: Package },
  { href: "/customers", key: "customers", icon: Users },
  { href: "/inventories", key: "inventories", icon: Warehouse },
  { href: "/payments", key: "payments", icon: CreditCard },
  { href: "/shipments", key: "shipments", icon: Truck },
  { href: "/subscriptions", key: "subscriptions", icon: Repeat },
  { href: "/digital-entitlements", key: "digitalEntitlements", icon: FileKey },
  { href: "/events", key: "events", icon: Activity },
  { href: "/system", key: "system", icon: HeartPulse },
] as const;
