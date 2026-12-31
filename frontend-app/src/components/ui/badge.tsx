import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", {
  variants: {
    tone: {
      success: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
      warning: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
      error: "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300",
      info: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
      neutral: "bg-muted text-muted-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({
  className,
  tone,
  ...props
}: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
