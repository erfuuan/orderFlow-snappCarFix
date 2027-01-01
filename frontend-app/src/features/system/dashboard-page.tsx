"use client";

import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, RefreshCw, ShoppingCart, Wallet, X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";
import {
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ProductTypeIcon } from "@/components/shared/product-type-icon";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { getDashboard } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney, formatNumber, formatPercent } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import { ORDER_STATUS_LABEL, PRODUCT_TYPE_LABEL } from "@/lib/status";
import type { DashboardOverview, DashboardPeriod } from "@/lib/types";
import { useI18n } from "@/providers/i18n-provider";

const PIE_COLORS = ["#008A42", "#4ade80", "#bbf7d0"];
const PERIODS: DashboardPeriod[] = ["7d", "30d", "90d"];

export function DashboardPage() {
  const [period, setPeriod] = useState<DashboardPeriod>("7d");
  const t = useTranslations("dashboard");
  const stats = useQuery({
    queryKey: [...queryKeys.dashboard, period],
    queryFn: () => getDashboard({ period }),
    staleTime: 30_000,
  });

  if (stats.isLoading) return <DashboardSkeleton />;
  if (stats.isError) return <ErrorState error={stats.error} onRetry={() => void stats.refetch()} />;
  if (!stats.data) return <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />;

  return <DashboardContent data={stats.data} period={period} onPeriodChange={setPeriod} onRefresh={() => void stats.refetch()} refreshing={stats.isFetching} />;
}

function DashboardContent({
  data,
  period,
  onPeriodChange,
  onRefresh,
  refreshing,
}: {
  data: DashboardOverview;
  period: DashboardPeriod;
  onPeriodChange: (period: DashboardPeriod) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const t = useTranslations("dashboard");
  const tCommon = useTranslations("common");
  const { locale } = useI18n();
  const trend = useMemo(
    () =>
      data.orderTrend.map((point) => ({
        ...point,
        label: formatDate(`${point.date}T00:00:00+03:30`, locale),
      })),
    [data.orderTrend, locale],
  );
  const pieData = data.itemTypeDistribution.items.map((item) => ({
    ...item,
    name: PRODUCT_TYPE_LABEL[item.type],
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t("lastUpdated", { time: formatDateTime(data.generatedAt) })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label={t("periodAria")}
            className="w-auto min-w-40"
            value={period}
            onChange={(event) => onPeriodChange(event.target.value as DashboardPeriod)}
          >
            {PERIODS.map((value) => (
              <option key={value} value={value}>
                {t(`period${value}`)}
              </option>
            ))}
          </NativeSelect>
          <Button variant="outline" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            {t("refresh")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={t("totalRevenue")}
          value={formatMoney(data.summary.totalRevenue.value)}
          change={data.summary.totalRevenue.changePercentage}
          icon={<Wallet className="h-5 w-5" />}
        />
        <KpiCard
          label={t("failedOrders")}
          value={formatNumber(data.summary.failedOrders.value)}
          change={data.summary.failedOrders.changePercentage}
          icon={<X className="h-5 w-5" />}
          invert
          tone="danger"
        />
        <KpiCard
          label={t("completedOrders")}
          value={formatNumber(data.summary.completedOrders.value)}
          change={data.summary.completedOrders.changePercentage}
          icon={<CheckCircle2 className="h-5 w-5" />}
        />
        <KpiCard
          label={t("totalOrders")}
          value={formatNumber(data.summary.totalOrders.value)}
          change={data.summary.totalOrders.changePercentage}
          icon={<ShoppingCart className="h-5 w-5" />}
        />
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t("itemsByType")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-[180px_1fr] md:items-center">
            <div className="relative mx-auto h-48 w-48" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="count"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={82}
                    paddingAngle={2}
                  >
                    {pieData.map((entry, index) => (
                      <Cell key={entry.type} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => formatNumber(Number(value))} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <p className="text-xl font-bold">{formatNumber(data.itemTypeDistribution.totalItems)}</p>
                <p className="text-xs text-muted-foreground">{t("items")}</p>
              </div>
            </div>
            <div className="space-y-3">
              {data.itemTypeDistribution.items.map((item, index) => (
                <div key={item.type} className="flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: PIE_COLORS[index] }} />
                    {PRODUCT_TYPE_LABEL[item.type]}
                  </span>
                  <span>
                    {formatNumber(item.count)} · {formatPercent(item.percentage, 2)}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("ordersTrend")}</CardTitle>
          </CardHeader>
          <CardContent className="h-72" dir="ltr">
            {trend.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trend}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="label" />
                  <YAxis allowDecimals={false} tickFormatter={(value) => formatNumber(value)} />
                  <Tooltip formatter={(value) => formatNumber(Number(value))} />
                  <Line type="monotone" dataKey="total" stroke="#008A42" strokeWidth={2} dot={false} name={t("all")} />
                  <Line type="monotone" dataKey="completed" stroke="#86efac" strokeWidth={2} dot={false} name={t("completed")} />
                  <Line type="monotone" dataKey="failed" stroke="#DC2626" strokeWidth={2} dot={false} name={t("failed")} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <EmptyState title={t("noTrendTitle")} description={t("noTrendDescription")} />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t("fulfillmentStatus")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {data.fulfillmentStats.map((item) => (
              <div key={item.type}>
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-2">
                    <ProductTypeIcon type={item.type} className="h-4 w-4" />
                    {PRODUCT_TYPE_LABEL[item.type]}
                  </span>
                  <span>
                    {formatPercent(item.completionRate, 2)} · {t("itemCount", { count: formatNumber(item.total) })}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-muted">
                  <div className="h-2 rounded-full bg-primary" style={{ width: `${Math.min(item.completionRate, 100)}%` }} />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{t("latestOrders")}</CardTitle>
            <Link href="/orders" className="text-sm text-primary">
              {t("viewAll")}
            </Link>
          </CardHeader>
          <CardContent>
            {data.recentOrders.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH>{tCommon("id")}</TH>
                    <TH>{tCommon("customer")}</TH>
                    <TH>{t("itemTypes")}</TH>
                    <TH>{tCommon("amount")}</TH>
                    <TH>{tCommon("status")}</TH>
                    <TH>{t("createdAt")}</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.recentOrders.map((order) => (
                    <TR key={order.id}>
                      <TD>
                        <Link href={`/orders/${order.id}`}>
                          <TechValue>{order.id.slice(0, 8)}</TechValue>
                        </Link>
                      </TD>
                      <TD>{`${order.customer.firstName} ${order.customer.lastName}`}</TD>
                      <TD>
                        <div className="flex gap-1">
                          {order.productTypes.map((type) => (
                            <ProductTypeIcon key={`${order.id}-${type}`} type={type} className="h-4 w-4" />
                          ))}
                        </div>
                      </TD>
                      <TD>{formatMoney(order.totalAmount)}</TD>
                      <TD>
                        <StatusBadge status={order.status} label={ORDER_STATUS_LABEL[order.status]} />
                      </TD>
                      <TD>{formatDateTime(order.createdAt)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState title={t("ordersEmptyTitle")} description={t("ordersEmptyDescription")} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  change,
  icon,
  invert = false,
  tone = "success",
}: {
  label: string;
  value: string;
  change: number | null;
  icon: ReactNode;
  invert?: boolean;
  tone?: "success" | "danger";
}) {
  const positive = change != null && change > 0;
  const negative = change != null && change < 0;
  const good = invert ? negative : positive;
  const bad = invert ? positive : negative;
  const changeLabel = change == null ? "—" : `${change > 0 ? "↑" : change < 0 ? "↓" : ""} ${formatPercent(Math.abs(change), 2)}`;

  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3 pt-5">
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-2 text-2xl font-bold">{value}</p>
          <p className={`mt-2 text-sm ${good ? "text-success" : bad ? "text-destructive" : "text-muted-foreground"}`}>{changeLabel}</p>
        </div>
        <div className={`rounded-2xl p-3 ${tone === "danger" ? "bg-red-50 text-destructive" : "bg-primary-light text-primary"}`}>{icon}</div>
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Skeleton className="h-10 w-40" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}
