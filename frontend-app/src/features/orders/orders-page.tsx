"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { CreateOrderDialog, loadOrCreateKey } from "@/features/orders/create-order-dialog";
import { DemoScenarios } from "@/features/orders/demo-scenarios";
import { useOrders } from "@/features/orders/hooks";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney, formatNumber } from "@/lib/money";
import { ORDER_STATUS_LABEL, ORDER_STATUSES, PAYMENT_STATUS_LABEL } from "@/lib/status";

export function OrdersPage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState(false);
  const t = useTranslations("orders");
  const tCommon = useTranslations("common");
  const query = useOrders({ page, pageSize: 10, search, status, from, to });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" onClick={() => void query.refetch()}>
              <RefreshCw className="h-4 w-4" />
              {t("refresh")}
            </Button>
            <Button onClick={() => { loadOrCreateKey(); setOpen(true); }}>
              <Plus className="h-4 w-4" />
              {t("create")}
            </Button>
          </>
        }
      />
      <DemoScenarios />
      <Card className="mb-4">
        <CardContent className="grid gap-3 pt-5 md:grid-cols-4">
          <Input placeholder={t("searchPlaceholder")} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
          <NativeSelect value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">{tCommon("allStatuses")}</option>
            {ORDER_STATUSES.map((value) => (
              <option key={value} value={value}>{ORDER_STATUS_LABEL[value]}</option>
            ))}
          </NativeSelect>
          <Input type="date" aria-label={tCommon("fromDate")} value={from} onChange={(event) => setFrom(event.target.value)} />
          <Input type="date" aria-label={tCommon("toDate")} value={to} onChange={(event) => setTo(event.target.value)} />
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
                  <TH>{tCommon("id")}</TH>
                  <TH>{tCommon("customer")}</TH>
                  <TH>{tCommon("amount")}</TH>
                  <TH>{t("payment")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("items")}</TH>
                  <TH>{t("createdAt")}</TH>
                  <TH>{tCommon("actions")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((order) => (
                  <TR key={order.id}>
                    <TD><TechValue>{order.id.slice(0, 8)}</TechValue></TD>
                    <TD>{order.customerName}</TD>
                    <TD>{formatMoney(order.totalAmount)}</TD>
                    <TD>{order.paymentStatus ? <StatusBadge status={order.paymentStatus} label={PAYMENT_STATUS_LABEL[order.paymentStatus]} /> : tCommon("emptyValue")}</TD>
                    <TD><StatusBadge status={order.status} label={ORDER_STATUS_LABEL[order.status]} /></TD>
                    <TD>{formatNumber(order.itemCount)}</TD>
                    <TD>{formatDateTime(order.createdAt)}</TD>
                    <TD>
                      <Button asChild variant="outline" size="sm">
                        <Link href={`/orders/${order.id}`}>{tCommon("details")}</Link>
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
      <CreateOrderDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
