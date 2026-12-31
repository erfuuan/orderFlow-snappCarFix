"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { listEntitlements } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { ENTITLEMENT_STATUS_LABEL } from "@/lib/status";

export function EntitlementsPage() {
  const [page, setPage] = useState(1);
  const t = useTranslations("entitlements");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.entitlements({ page }),
    queryFn: () => listEntitlements({ page, limit: 20 }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div>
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
                  <TH>{t("order")}</TH>
                  <TH>{t("orderItem")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("granted")}</TH>
                  <TH>{t("revoked")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((item) => (
                  <TR key={item.id}>
                    <TD>{item.customerName}</TD>
                    <TD>{item.productName}</TD>
                    <TD><TechValue>{item.orderId.slice(0, 8)}</TechValue></TD>
                    <TD><TechValue>{item.orderItemId.slice(0, 8)}</TechValue></TD>
                    <TD><StatusBadge status={item.status} label={ENTITLEMENT_STATUS_LABEL[item.status]} /></TD>
                    <TD>{formatDateTime(item.grantedAt)}</TD>
                    <TD>{formatDateTime(item.revokedAt)}</TD>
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
