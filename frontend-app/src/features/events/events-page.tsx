"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { JsonViewer } from "@/components/shared/json-viewer";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { listEvents } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { EVENT_TYPE_LABEL, EVENT_TYPES } from "@/lib/status";

export function EventsPage() {
  const [page, setPage] = useState(1);
  const [orderId, setOrderId] = useState("");
  const [eventType, setEventType] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const t = useTranslations("events");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.events({ page, orderId, eventType }),
    queryFn: () => listEvents({ page, pageSize: 10, orderId, eventType }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div>
      <PageHeader title={t("title")} description={t("description")} />
      <Card className="mb-4">
        <CardContent className="grid gap-3 pt-5 md:grid-cols-2">
          <Input className="ltr" placeholder={t("orderIdPlaceholder")} value={orderId} onChange={(event) => { setOrderId(event.target.value); setPage(1); }} />
          <NativeSelect value={eventType} onChange={(event) => { setEventType(event.target.value); setPage(1); }}>
            <option value="">{t("allEvents")}</option>
            {EVENT_TYPES.map((value) => <option key={value} value={value}>{EVENT_TYPE_LABEL[value]}</option>)}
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
                  <TH>{tCommon("type")}</TH>
                  <TH>{t("order")}</TH>
                  <TH>{t("item")}</TH>
                  <TH>{t("previousStatus")}</TH>
                  <TH>{t("newStatus")}</TH>
                  <TH>{t("time")}</TH>
                  <TH></TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((event) => (
                  <TR key={event.id}>
                    <TD>
                      <div>{EVENT_TYPE_LABEL[event.eventType]}</div>
                      <TechValue>{event.eventType}</TechValue>
                    </TD>
                    <TD><TechValue>{event.orderId.slice(0, 8)}</TechValue></TD>
                    <TD>{event.orderItemId ? <TechValue>{event.orderItemId.slice(0, 8)}</TechValue> : tCommon("emptyValue")}</TD>
                    <TD className="ltr">{event.previousStatus ?? tCommon("emptyValue")}</TD>
                    <TD className="ltr">{event.newStatus ?? tCommon("emptyValue")}</TD>
                    <TD>{formatDateTime(event.createdAt)}</TD>
                    <TD>
                      <Button size="sm" variant="outline" onClick={() => setExpanded(expanded === event.id ? null : event.id)}>
                        {t("metadata")}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            {expanded ? <div className="mt-4"><JsonViewer value={query.data.items.find((item) => item.id === expanded)?.metadata} /></div> : null}
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
