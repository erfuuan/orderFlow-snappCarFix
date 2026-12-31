"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { getSubscription, listSubscriptionActivations, listSubscriptions } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { SUBSCRIPTION_STATUS_LABEL } from "@/lib/status";
import { formatNumber } from "@/lib/money";

function formatRemaining(ms: number, daysLabel: string): string {
  if (ms <= 0) return `0 ${daysLabel}`;
  const days = ms / (24 * 60 * 60 * 1000);
  return `${formatNumber(Math.round(days * 10) / 10)} ${daysLabel}`;
}

export function SubscriptionsPage() {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const t = useTranslations("subscriptions");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.subscriptions({ page }),
    queryFn: () => listSubscriptions({ page, limit: 20 }),
  });
  const detail = useQuery({
    queryKey: queryKeys.subscription(selected ?? ""),
    queryFn: () => getSubscription(selected!),
    enabled: Boolean(selected),
  });
  const activations = useQuery({
    queryKey: queryKeys.subscriptionActivations(selected ?? "", { page: 1 }),
    queryFn: () => listSubscriptionActivations(selected!, { page: 1, limit: 20 }),
    enabled: Boolean(selected),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} description={t("description")} />
      {!query.data?.items.length ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <Table>
              <THead>
                <TR>
                  <TH>{tCommon("customer")}</TH>
                  <TH>{tCommon("product")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("startsAt")}</TH>
                  <TH>{t("expiresAt")}</TH>
                  <TH>{t("remaining")}</TH>
                  <TH>{t("activationCount")}</TH>
                  <TH>{tCommon("details")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((item) => (
                  <TR key={item.id}>
                    <TD>{item.customerName}</TD>
                    <TD>{item.productName}</TD>
                    <TD><StatusBadge status={item.status} label={SUBSCRIPTION_STATUS_LABEL[item.status]} /></TD>
                    <TD>{formatDateTime(item.startsAt)}</TD>
                    <TD>{formatDateTime(item.expiresAt)}</TD>
                    <TD>{formatRemaining(item.remainingValidityMs, t("days"))}</TD>
                    <TD>{formatNumber(item.activationCount)}</TD>
                    <TD><Button size="sm" variant="outline" onClick={() => setSelected(item.id)}>{t("activations")}</Button></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
      {detail.data ? (
        <Card>
          <CardContent className="grid gap-3 pt-5 text-sm">
            <p>{detail.data.customerName} · {detail.data.productName}</p>
            <p>{t("remaining")}: {formatRemaining(detail.data.remainingValidityMs, t("days"))}</p>
            {activations.isLoading ? <PageSkeleton /> : null}
            {activations.isError ? <ErrorState error={activations.error} onRetry={() => void activations.refetch()} /> : null}
            {activations.data?.items.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH>{t("order")}</TH>
                    <TH>{t("durationDays")}</TH>
                    <TH>{t("previousExpiry")}</TH>
                    <TH>{t("newExpiry")}</TH>
                    <TH>{tCommon("created")}</TH>
                  </TR>
                </THead>
                <TBody>
                  {activations.data.items.map((activation) => (
                    <TR key={activation.id}>
                      <TD className="ltr font-mono text-xs">{activation.orderId}</TD>
                      <TD>{formatNumber(activation.durationDays)}</TD>
                      <TD>{formatDateTime(activation.previousExpiresAt)}</TD>
                      <TD>{formatDateTime(activation.newExpiresAt)}</TD>
                      <TD>{formatDateTime(activation.createdAt)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : activations.data ? (
              <EmptyState title={t("emptyActivationsTitle")} description={t("emptyActivationsDescription")} />
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
