"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { adjustInventory, listInventories, listReservations } from "@/lib/api";
import { getErrorMessage } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { formatNumber } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import { RESERVATION_STATUS_LABEL } from "@/lib/status";

const LOW_STOCK = 5;

export function InventoriesPage() {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [delta, setDelta] = useState("1");
  const queryClient = useQueryClient();
  const t = useTranslations("inventories");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.inventories({ page }),
    queryFn: () => listInventories({ page, pageSize: 10 }),
  });
  const reservations = useQuery({
    queryKey: ["reservations", selected],
    queryFn: () => listReservations(selected!),
    enabled: Boolean(selected),
  });
  const adjust = useMutation({
    mutationFn: () => adjustInventory(selected!, Number(delta)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["inventories"] });
      toast.success(t("adjusted"));
    },
    onError: (error) => toast.error(getErrorMessage(error)),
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
                  <TH>{tCommon("product")}</TH>
                  <TH>{t("available")}</TH>
                  <TH>{t("reserved")}</TH>
                  <TH>{t("total")}</TH>
                  <TH>{tCommon("updated")}</TH>
                  <TH>{tCommon("actions")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((item) => (
                  <TR key={item.id}>
                    <TD>
                      {item.productName}
                      {item.availableQuantity <= LOW_STOCK ? <span className="ms-2 text-xs text-warning">{t("lowStock")}</span> : null}
                    </TD>
                    <TD>{formatNumber(item.availableQuantity)}</TD>
                    <TD>{formatNumber(item.reservedQuantity)}</TD>
                    <TD>{formatNumber(item.availableQuantity + item.reservedQuantity)}</TD>
                    <TD>{formatDateTime(item.updatedAt)}</TD>
                    <TD><Button size="sm" variant="outline" onClick={() => setSelected(item.id)}>{tCommon("details")}</Button></TD>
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
          <CardContent className="space-y-4 pt-5">
            <div className="flex flex-wrap gap-2">
              <Input className="w-32 ltr" value={delta} onChange={(event) => setDelta(event.target.value)} />
              <Button onClick={() => adjust.mutate()} disabled={adjust.isPending}>{t("adjust")}</Button>
            </div>
            {reservations.isError ? <ErrorState error={reservations.error} /> : null}
            {reservations.data?.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH>{t("orderItem")}</TH>
                    <TH>{tCommon("quantity")}</TH>
                    <TH>{tCommon("status")}</TH>
                    <TH>{t("reservedAt")}</TH>
                  </TR>
                </THead>
                <TBody>
                  {reservations.data.map((item) => (
                    <TR key={item.id}>
                      <TD className="ltr font-mono text-xs">{item.orderItemId.slice(0, 8)}</TD>
                      <TD>{formatNumber(item.quantity)}</TD>
                      <TD><StatusBadge status={item.status} label={RESERVATION_STATUS_LABEL[item.status]} /></TD>
                      <TD>{formatDateTime(item.reservedAt)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">{t("noReservations")}</p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
