"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { getShipment, listShipments } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { SHIPMENT_STATUS_LABEL } from "@/lib/status";

export function ShipmentsPage() {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const t = useTranslations("shipments");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.shipments({ page }),
    queryFn: () => listShipments({ page, limit: 20 }),
  });
  const detail = useQuery({
    queryKey: queryKeys.shipment(selected ?? ""),
    queryFn: () => getShipment(selected!),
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
                  <TH>{t("shipment")}</TH>
                  <TH>{t("order")}</TH>
                  <TH>{t("item")}</TH>
                  <TH>{t("trackingCode")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{tCommon("created")}</TH>
                  <TH>{t("shipped")}</TH>
                  <TH>{t("delivered")}</TH>
                  <TH>{tCommon("details")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((shipment) => (
                  <TR key={shipment.id}>
                    <TD><TechValue>{shipment.id.slice(0, 8)}</TechValue></TD>
                    <TD><Link href={`/orders/${shipment.orderId}`}><TechValue>{shipment.orderId.slice(0, 8)}</TechValue></Link></TD>
                    <TD>{shipment.productName}</TD>
                    <TD className="ltr">{shipment.trackingCode ?? tCommon("emptyValue")}</TD>
                    <TD><StatusBadge status={shipment.status} label={SHIPMENT_STATUS_LABEL[shipment.status]} /></TD>
                    <TD>{formatDateTime(shipment.createdAt)}</TD>
                    <TD>{formatDateTime(shipment.shippedAt)}</TD>
                    <TD>{formatDateTime(shipment.deliveredAt)}</TD>
                    <TD><Button size="sm" variant="outline" onClick={() => setSelected(shipment.id)}>{tCommon("details")}</Button></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
      {selected ? (
        <Card>
          <CardContent className="grid gap-2 pt-5 text-sm">
            {detail.isLoading ? <PageSkeleton /> : null}
            {detail.isError ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} /> : null}
            {detail.data ? (
              <>
                <p>{t("shipment")}: <TechValue>{detail.data.id}</TechValue></p>
                <p>{t("order")}: <Link href={`/orders/${detail.data.orderId}`}><TechValue>{detail.data.orderId}</TechValue></Link></p>
                <p>{t("item")}: {detail.data.productName}</p>
                <p>{t("trackingCode")}: <span className="ltr">{detail.data.trackingCode ?? tCommon("emptyValue")}</span></p>
                <p>{tCommon("status")}: <StatusBadge status={detail.data.status} label={SHIPMENT_STATUS_LABEL[detail.data.status]} /></p>
                <p>{tCommon("created")}: {formatDateTime(detail.data.createdAt)}</p>
              </>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
