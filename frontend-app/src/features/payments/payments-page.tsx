"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { listPayments } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { formatMoney, formatNumber } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import { PAYMENT_STATUS_LABEL, PAYMENT_STATUSES } from "@/lib/status";

export function PaymentsPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const t = useTranslations("payments");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.payments({ page, status }),
    queryFn: () => listPayments({ page, pageSize: 10, status }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div>
      <PageHeader title={t("title")} description={t("description")} />
      <Card className="mb-4">
        <CardContent className="pt-5">
          <NativeSelect value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">{tCommon("allStatuses")}</option>
            {PAYMENT_STATUSES.map((value) => <option key={value} value={value}>{PAYMENT_STATUS_LABEL[value]}</option>)}
          </NativeSelect>
        </CardContent>
      </Card>
      {!query.data?.items.length ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <Table>
              <THead>
                <TR>
                  <TH>{t("payment")}</TH>
                  <TH>{t("order")}</TH>
                  <TH>{tCommon("amount")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("reference")}</TH>
                  <TH>{t("attempts")}</TH>
                  <TH>{t("failureReason")}</TH>
                  <TH>{t("paidAt")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((payment) => (
                  <TR key={payment.id}>
                    <TD><TechValue>{payment.id.slice(0, 8)}</TechValue></TD>
                    <TD><Link href={`/orders/${payment.orderId}`}><TechValue>{payment.orderId.slice(0, 8)}</TechValue></Link></TD>
                    <TD>{formatMoney(payment.amount)}</TD>
                    <TD><StatusBadge status={payment.status} label={PAYMENT_STATUS_LABEL[payment.status]} /></TD>
                    <TD><TechValue>{payment.reference}</TechValue></TD>
                    <TD>{formatNumber(payment.attempts)}</TD>
                    <TD className="ltr">{payment.failureReason ?? tCommon("emptyValue")}</TD>
                    <TD>{formatDateTime(payment.paidAt)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
