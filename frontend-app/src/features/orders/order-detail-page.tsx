"use client";

import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ProductTypeIcon } from "@/components/shared/product-type-icon";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { JsonViewer } from "@/components/shared/json-viewer";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useOrder, useOrderMutations } from "@/features/orders/hooks";
import { getErrorMessage } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { formatMoney, formatNumber } from "@/lib/money";
import {
  ENTITLEMENT_STATUS_LABEL,
  EVENT_TYPE_LABEL,
  ITEM_STATUS_LABEL,
  ORDER_STATUS_LABEL,
  PAYMENT_STATUS_LABEL,
  PRODUCT_TYPE_LABEL,
  RESERVATION_STATUS_LABEL,
  SHIPMENT_STATUS_LABEL,
  SUBSCRIPTION_STATUS_LABEL,
} from "@/lib/status";
import { isActiveOrder } from "@/lib/types";

type RetryTarget = { kind: "order" } | { kind: "item"; itemId: string };

export function OrderDetailPage({ orderId }: { orderId: string }) {
  const query = useOrder(orderId);
  const mutations = useOrderMutations(orderId);
  const queryClient = useQueryClient();
  const t = useTranslations("orderDetail");
  const tCommon = useTranslations("common");
  const [retryTarget, setRetryTarget] = useState<RetryTarget | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <EmptyState title={t("notFoundTitle")} description={t("notFoundDescription")} />;

  const order = query.data;
  const paymentSucceeded = order.payment?.status === "SUCCEEDED";
  const hasFailedItems = order.items.some((item) => item.status === "FAILED");
  const canRetry =
    paymentSucceeded &&
    hasFailedItems &&
    order.status !== "CANCELLED" &&
    order.status !== "COMPLETED";
  const canCancel =
    order.status === "PENDING" &&
    order.payment?.status === "PENDING" &&
    (order.payment?.attempts ?? 0) === 0 &&
    order.items.every((item) => item.status === "PENDING");
  const retryPending = mutations.retry.isPending || mutations.retryItem.isPending;
  const cancelPending = mutations.cancel.isPending;

  const run = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(getErrorMessage(error) || t("retryNotEligible"));
    }
  };

  const confirmRetry = async () => {
    if (!retryTarget) return;
    const target = retryTarget;
    setRetryTarget(null);
    if (target.kind === "order") {
      await run(() => mutations.retry.mutateAsync(order.id), t("retryStarted"));
      return;
    }
    await run(() => mutations.retryItem.mutateAsync({ id: order.id, itemId: target.itemId }), t("itemRetryStarted"));
  };

  const confirmCancel = async () => {
    try {
      await mutations.cancel.mutateAsync(order.id);
      setCancelOpen(false);
      toast.success(t("cancelled"));
    } catch (error) {
      toast.error(getErrorMessage(error) || t("cancelNotEligible"));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">{t("title")}</h2>
          <p className="ltr mt-1 font-mono text-xs text-muted-foreground">{order.id}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void queryClient.invalidateQueries({ queryKey: ["orders", orderId] })}>
            <RefreshCw className="h-4 w-4" />
            {t("refreshStatus")}
          </Button>
          <Button variant="outline" disabled={!canRetry || retryPending} onClick={() => setRetryTarget({ kind: "order" })}>
            {t("retryOrder")}
          </Button>
          <Button variant="destructive" disabled={!canCancel || cancelPending} onClick={() => setCancelOpen(true)}>
            {cancelPending ? t("cancelling") : t("cancelOrder")}
          </Button>
        </div>
      </div>

      {order.payment?.status === "TIMEOUT" ? (
        <p className="text-sm text-muted-foreground">{t("paymentVerifying")}</p>
      ) : order.status === "PAID" ? (
        <p className="text-sm text-muted-foreground">{t("fulfillmentPending")}</p>
      ) : isActiveOrder(order.status) ? (
        <p className="text-sm text-muted-foreground">{t("processingHint")}</p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>{t("summary")}</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <Row label={tCommon("customer")} value={order.customerName} />
            <Row label={tCommon("status")} value={<StatusBadge status={order.status} label={ORDER_STATUS_LABEL[order.status]} />} />
            <Row label={t("totalAmount")} value={formatMoney(order.totalAmount)} />
            <Row label={tCommon("created")} value={formatDateTime(order.createdAt)} />
            <Row label={tCommon("updated")} value={formatDateTime(order.updatedAt)} />
            <Row label={t("completed")} value={formatDateTime(order.completedAt)} />
            <Row label={t("failureReason")} value={failureLabel(order.failureReason, t, tCommon("emptyValue"))} ltr />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{t("paymentInfo")}</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {order.payment ? (
              <>
                <Row label={t("paymentId")} value={<TechValue>{order.payment.id}</TechValue>} />
                <Row label={tCommon("amount")} value={formatMoney(order.payment.amount)} />
                <Row label={tCommon("status")} value={<StatusBadge status={order.payment.status} label={PAYMENT_STATUS_LABEL[order.payment.status]} />} />
                <Row label={t("reference")} value={<TechValue>{order.payment.reference}</TechValue>} />
                <Row label={t("attempts")} value={formatNumber(order.payment.attempts)} />
                <Row label={t("failureReason")} value={order.payment.failureReason ?? tCommon("emptyValue")} ltr />
                <Row label={t("paidAt")} value={formatDateTime(order.payment.paidAt)} />
              </>
            ) : (
              <p className="text-muted-foreground">{t("noPayment")}</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4">
        {order.items.map((item) => {
          const itemCanRetry = canRetry && item.status === "FAILED";
          return (
            <Card key={item.id}>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="flex items-center gap-2">
                  <ProductTypeIcon type={item.productType} className="h-4 w-4" />
                  {item.productName}
                </CardTitle>
                <StatusBadge status={item.status} label={ITEM_STATUS_LABEL[item.status]} />
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-2 text-sm">
                  <Row label={tCommon("type")} value={PRODUCT_TYPE_LABEL[item.productType]} />
                  <Row label={tCommon("quantity")} value={formatNumber(item.quantity)} />
                  <Row label={t("unitPrice")} value={formatMoney(item.unitPrice)} />
                  <Row label={tCommon("amount")} value={formatMoney(item.totalAmount)} />
                  <Row label={t("attemptCount")} value={`${formatNumber(item.attempts)} / ${formatNumber(item.maxAttempts)}`} />
                  <Row label={t("nextRetry")} value={formatDateTime(item.nextRetryAt)} />
                  <Row label={t("failureReason")} value={failureLabel(item.failureReason, t, tCommon("emptyValue"))} ltr />
                  <Row label={t("completed")} value={formatDateTime(item.completedAt)} />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!itemCanRetry || retryPending}
                    onClick={() => setRetryTarget({ kind: "item", itemId: item.id })}
                  >
                    {t("retryItem")}
                  </Button>
                </div>
                <div className="grid gap-2 text-sm">
                  {item.productType === "DIGITAL" ? (
                    <>
                      <Row label={t("entitlementStatus")} value={item.fulfillment.entitlementStatus ? ENTITLEMENT_STATUS_LABEL[item.fulfillment.entitlementStatus] : tCommon("emptyValue")} />
                      <Row label={t("grantedAt")} value={formatDateTime(item.fulfillment.grantedAt)} />
                    </>
                  ) : null}
                  {item.productType === "SUBSCRIPTION" ? (
                    <>
                      <Row label={t("purchasedDuration")} value={item.subscriptionDurationDays != null ? formatNumber(item.subscriptionDurationDays) : tCommon("emptyValue")} />
                      <Row label={t("subscriptionStatus")} value={item.fulfillment.subscriptionStatus ? SUBSCRIPTION_STATUS_LABEL[item.fulfillment.subscriptionStatus] : tCommon("emptyValue")} />
                      <Row label={t("activatedAt")} value={formatDateTime(item.fulfillment.activatedAt)} />
                      <Row label={t("previousExpiry")} value={formatDateTime(item.fulfillment.previousExpiresAt)} />
                      <Row label={t("newExpiry")} value={formatDateTime(item.fulfillment.newExpiresAt)} />
                    </>
                  ) : null}
                  {item.productType === "PHYSICAL" ? (
                    <>
                      <Row label={t("reservation")} value={item.fulfillment.reservationStatus ? RESERVATION_STATUS_LABEL[item.fulfillment.reservationStatus] : tCommon("emptyValue")} />
                      <Row label={t("reservedQuantity")} value={item.fulfillment.reservedQuantity != null ? formatNumber(item.fulfillment.reservedQuantity) : tCommon("emptyValue")} />
                      <Row label={t("shipmentStatus")} value={item.fulfillment.shipmentStatus ? SHIPMENT_STATUS_LABEL[item.fulfillment.shipmentStatus] : tCommon("emptyValue")} />
                      <Row label={t("trackingCode")} value={item.fulfillment.trackingCode ?? tCommon("emptyValue")} ltr />
                    </>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("timeline")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("timelineHint")}</p>
          {order.events.length === 0 ? (
            <EmptyState title={t("noEventsTitle")} description={t("noEventsDescription")} />
          ) : (
            <ol className="space-y-3">
              {order.events.map((event) => (
                <li key={event.id} className="rounded-xl border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">{eventLabel(event.eventType, event.metadata, t)}</p>
                      <p className="ltr font-mono text-xs text-muted-foreground">{event.eventType}</p>
                    </div>
                    <span className="text-xs text-muted-foreground">{formatDateTime(event.createdAt)}</span>
                  </div>
                  <div className="mt-2 grid gap-1 text-xs text-muted-foreground">
                    {event.orderItemId ? <p className="ltr">{t("itemPrefix", { id: event.orderItemId })}</p> : <p>{t("orderLevel")}</p>}
                    <p className="ltr">{event.previousStatus ?? tCommon("emptyValue")} → {event.newStatus ?? tCommon("emptyValue")}</p>
                  </div>
                  {event.metadata ? <div className="mt-2"><JsonViewer value={event.metadata} /></div> : null}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <Dialog open={cancelOpen} onOpenChange={(open) => { if (!open && !cancelPending) setCancelOpen(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("cancelConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("cancelConfirmDescription")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCancelOpen(false)} disabled={cancelPending}>
              {t("cancelDismiss")}
            </Button>
            <Button variant="destructive" onClick={() => void confirmCancel()} disabled={cancelPending}>
              {cancelPending ? t("cancelling") : t("cancelConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={retryTarget !== null} onOpenChange={(open) => { if (!open) setRetryTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("retryConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {retryTarget?.kind === "item" ? t("retryConfirmItem") : t("retryConfirmOrder")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRetryTarget(null)} disabled={retryPending}>
              {t("retryCancel")}
            </Button>
            <Button onClick={() => void confirmRetry()} disabled={retryPending}>
              {t("retryConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Row({ label, value, ltr }: { label: string; value: ReactNode; ltr?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={ltr ? "ltr text-end" : "text-end"}>{value}</span>
    </div>
  );
}

function failureLabel(
  reason: string | null,
  t: ReturnType<typeof useTranslations>,
  empty: string,
) {
  if (!reason) return empty;
  if (reason === "INSUFFICIENT_INVENTORY") return t("insufficientInventory");
  return reason;
}

function eventLabel(
  eventType: keyof typeof EVENT_TYPE_LABEL,
  metadata: Record<string, unknown> | null,
  t: ReturnType<typeof useTranslations>,
) {
  if (eventType !== "RETRY_SCHEDULED") return EVENT_TYPE_LABEL[eventType];
  return metadata?.trigger === "MANUAL" ? t("manualRetry") : t("automaticRetry");
}
