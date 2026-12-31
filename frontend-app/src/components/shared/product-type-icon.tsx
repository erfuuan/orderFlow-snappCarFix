import { CalendarClock, MonitorSmartphone, Package } from "lucide-react";
import type { ProductType } from "@/lib/types";

export function ProductTypeIcon({ type, className }: { type: ProductType; className?: string }) {
  if (type === "DIGITAL") return <MonitorSmartphone className={className} aria-hidden />;
  if (type === "SUBSCRIPTION") return <CalendarClock className={className} aria-hidden />;
  return <Package className={className} aria-hidden />;
}
