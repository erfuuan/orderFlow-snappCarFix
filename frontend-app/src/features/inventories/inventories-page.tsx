"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { listInventories } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { formatNumber } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";

const LOW_STOCK = 5;

export function InventoriesPage() {
  const [page, setPage] = useState(1);
  const t = useTranslations("inventories");
  const tCommon = useTranslations("common");
  const query = useQuery({
    queryKey: queryKeys.inventories({ page }),
    queryFn: () => listInventories({ page, limit: 20 }),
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
                      <Link href={`/inventories/${item.id}`} className="hover:underline">
                        {item.productName}
                      </Link>
                      {item.availableQuantity <= LOW_STOCK ? <span className="ms-2 text-xs text-warning">{t("lowStock")}</span> : null}
                    </TD>
                    <TD>{formatNumber(item.availableQuantity)}</TD>
                    <TD>{formatNumber(item.reservedQuantity)}</TD>
                    <TD>{formatNumber(item.availableQuantity + item.reservedQuantity)}</TD>
                    <TD>{formatDateTime(item.updatedAt)}</TD>
                    <TD>
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/inventories/${item.id}`}>{tCommon("details")}</Link>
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
    </div>
  );
}
