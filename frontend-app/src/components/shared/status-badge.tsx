import { Badge } from "@/components/ui/badge";
import { statusTone } from "@/lib/status";

export function StatusBadge({ status, label }: { status: string; label: string }) {
  return <Badge tone={statusTone(status)}>{label}</Badge>;
}

export function TechValue({ children }: { children: string }) {
  return <span className="ltr font-mono text-xs">{children}</span>;
}
