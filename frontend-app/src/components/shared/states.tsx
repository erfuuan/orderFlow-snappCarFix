"use client";

import { AlertCircle, Inbox } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getErrorMessage } from "@/lib/api-client";

export function PageSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-10 w-48" />
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <Skeleton className="h-80" />
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
        <Inbox className="h-8 w-8 text-muted-foreground" />
        <div>
          <p className="font-medium">{title}</p>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations("states");
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
        <AlertCircle className="h-8 w-8 text-destructive" />
        <div>
          <p className="font-medium">{t("loadFailed")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{getErrorMessage(error)}</p>
        </div>
        {onRetry ? (
          <Button variant="outline" onClick={onRetry}>
            {t("retry")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function UnavailableValue({ label }: { label: string }) {
  const t = useTranslations("common");
  return (
    <div className="rounded-xl border border-dashed border-border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="ltr mt-1 text-sm font-medium">{t("unavailable")}</p>
    </div>
  );
}
