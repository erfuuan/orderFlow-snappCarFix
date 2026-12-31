"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, PageSkeleton, UnavailableValue } from "@/components/shared/states";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { API_CHECKLIST } from "@/lib/api-checklist";
import { getSystemSnapshot } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { formatNumber } from "@/lib/money";

const WORKER_KEYS = {
  "Payment worker": "paymentWorker",
  "Digital worker": "digitalWorker",
  "Subscription worker": "subscriptionWorker",
  "Physical worker": "physicalWorker",
  "Outbox worker": "outboxWorker",
  "Recovery worker": "recoveryWorker",
} as const;

const METRIC_KEYS = {
  "Pending order items": "pendingItems",
  "Processing order items": "processingItems",
  "Retry-pending items": "retryPendingItems",
  "Failed items": "failedItems",
  "Pending outbox events": "pendingOutbox",
  "Failed outbox events": "failedOutbox",
  "RabbitMQ queue depth": "queueDepth",
  "Dead-letter queue depth": "deadLetterDepth",
} as const;

export function SystemPage() {
  const t = useTranslations("system");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.system,
    queryFn: getSystemSnapshot,
    refetchInterval: 10_000,
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data;

  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <HealthCard title={t("backendApi")} status={data?.live?.status === "ok" ? "up" : "down"} />
        <HealthCard title={t("postgres")} status={data?.ready?.checks.postgres ?? data?.api?.checks.postgres} />
        <HealthCard title={t("redis")} status={data?.ready?.checks.redis ?? data?.api?.checks.redis} />
        <HealthCard title={t("rabbitmq")} status={data?.ready?.checks.rabbitmq ?? data?.api?.checks.rabbitmq} />
      </div>
      <Card>
        <CardHeader><CardTitle>{t("workers")}</CardTitle></CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data?.workers.map((worker) => (
            <UnavailableValue
              key={worker.name}
              label={WORKER_KEYS[worker.name as keyof typeof WORKER_KEYS] ? t(WORKER_KEYS[worker.name as keyof typeof WORKER_KEYS]) : worker.name}
            />
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t("metrics")}</CardTitle></CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {data?.metrics.map((metric) => (
            <UnavailableValue
              key={metric.label}
              label={METRIC_KEYS[metric.label as keyof typeof METRIC_KEYS] ? t(METRIC_KEYS[metric.label as keyof typeof METRIC_KEYS]) : metric.label}
            />
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t("serviceInfo")}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>{t("name")}: <span className="ltr">{data?.app?.name ?? tCommon("unavailable")}</span></p>
          <p>{t("version")}: <span className="ltr">{data?.app?.version ?? tCommon("unavailable")}</span></p>
          <p>
            {t("mode", {
              backend: data?.app?.mode.backend ? t("enabled") : t("disabled"),
              workers: data?.app?.mode.workers.length ? data.app.mode.workers.join(", ") : t("none"),
            })}
          </p>
          <p>
            {t("uptime", {
              value:
                data?.api?.uptimeSeconds != null
                  ? `${formatNumber(data.api.uptimeSeconds)} ${tCommon("seconds")}`
                  : tCommon("unavailable"),
            })}
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t("checklist")}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {API_CHECKLIST.map((item) => (
            <div key={`${item.method}-${item.path}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2">
              <span className="ltr font-mono text-xs">{item.method} {item.path}</span>
              <span>{t(`checklistPurpose.${item.purposeKey}`)}</span>
              <span className={item.exists ? "text-success" : "text-warning"}>{item.exists ? t("available") : t("notImplemented")}</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function HealthCard({ title, status }: { title: string; status?: string }) {
  const t = useTranslations("system");
  const tCommon = useTranslations("common");
  const up = status === "up" || status === "ok";
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-sm text-muted-foreground">{title}</p>
        <p className={`mt-2 text-lg font-semibold ${up ? "text-success" : "text-destructive"}`}>
          {status ? (up ? t("healthy") : t("down")) : tCommon("unavailable")}
        </p>
      </CardContent>
    </Card>
  );
}
