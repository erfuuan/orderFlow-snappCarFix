"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ProductTypeIcon } from "@/components/shared/product-type-icon";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { getInventory, restockInventory } from "@/lib/api";
import { ApiError, getErrorMessage } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { formatNumber } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import { PRODUCT_TYPE_LABEL, RESERVATION_STATUS_LABEL } from "@/lib/status";

const LOW_STOCK = 5;

export function InventoryDetailPage({ inventoryId }: { inventoryId: string }) {
  const [quantity, setQuantity] = useState("1");
  const queryClient = useQueryClient();
  const t = useTranslations("inventories");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.inventory(inventoryId),
    queryFn: () => getInventory(inventoryId),
  });
  const restock = useMutation({
    mutationFn: () => restockInventory(inventoryId, Number(quantity)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["inventories"] });
      toast.success(t("restocked"));
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    if (query.error instanceof ApiError && query.error.status === 404) {
      return <EmptyState title={t("notFoundTitle")} description={t("notFoundDescription")} />;
    }
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) return <EmptyState title={t("notFoundTitle")} description={t("notFoundDescription")} />;

  const inventory = query.data;
  const total = inventory.availableQuantity + inventory.reservedQuantity;
  const productType = inventory.product?.type ?? "PHYSICAL";
  const productName = inventory.product?.name ?? inventory.productName;
  const restockQuantity = Number(quantity);
  const canRestock = Number.isInteger(restockQuantity) && restockQuantity >= 1;

  const submitRestock = () => {
    if (!canRestock) {
      toast.error(t("invalidRestockQuantity"));
      return;
    }
    restock.mutate();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">{t("detailTitle")}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <ProductTypeIcon type={productType} className="h-4 w-4" />
            <span>{productName}</span>
            {inventory.availableQuantity <= LOW_STOCK ? <span className="text-xs text-warning">{t("lowStock")}</span> : null}
          </p>
          <p className="ltr mt-1 font-mono text-xs text-muted-foreground">{inventory.id}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/inventories">{t("backToList")}</Link>
          </Button>
          <Button variant="outline" onClick={() => void queryClient.invalidateQueries({ queryKey: queryKeys.inventory(inventoryId) })}>
            <RefreshCw className="h-4 w-4" />
            {tCommon("refresh")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>{t("summary")}</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <Row label={t("inventoryId")} value={<TechValue>{inventory.id}</TechValue>} />
            <Row label={tCommon("product")} value={productName} />
            <Row label={t("productId")} value={<TechValue>{inventory.productId}</TechValue>} />
            <Row label={tCommon("type")} value={PRODUCT_TYPE_LABEL[productType]} />
            <Row label={t("available")} value={formatNumber(inventory.availableQuantity)} />
            <Row label={t("reserved")} value={formatNumber(inventory.reservedQuantity)} />
            <Row label={t("total")} value={formatNumber(total)} />
            <Row label={tCommon("created")} value={formatDateTime(inventory.createdAt)} />
            <Row label={tCommon("updated")} value={formatDateTime(inventory.updatedAt)} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{t("restock")}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("description")}</p>
            <div className="space-y-2">
              <Label htmlFor="restock-quantity">{t("quantityToRestock")}</Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="restock-quantity"
                  className="w-32 ltr"
                  inputMode="numeric"
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                />
                <Button onClick={submitRestock} disabled={restock.isPending}>{t("restock")}</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("reservations")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("reservationsHint")}</p>
        </CardHeader>
        <CardContent>
          {inventory.reservations.length ? (
            <Table>
              <THead>
                <TR>
                  <TH>{t("orderItem")}</TH>
                  <TH>{tCommon("quantity")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("reservedAt")}</TH>
                  <TH>{t("confirmedAt")}</TH>
                  <TH>{t("releasedAt")}</TH>
                </TR>
              </THead>
              <TBody>
                {inventory.reservations.map((item) => (
                  <TR key={item.id}>
                    <TD><TechValue>{item.orderItemId}</TechValue></TD>
                    <TD>{formatNumber(item.quantity)}</TD>
                    <TD><StatusBadge status={item.status} label={RESERVATION_STATUS_LABEL[item.status]} /></TD>
                    <TD>{formatDateTime(item.reservedAt)}</TD>
                    <TD>{formatDateTime(item.confirmedAt)}</TD>
                    <TD>{formatDateTime(item.releasedAt)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">{t("noReservations")}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-end">{value}</span>
    </div>
  );
}
