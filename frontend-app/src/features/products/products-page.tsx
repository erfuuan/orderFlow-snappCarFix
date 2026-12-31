"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { StatusBadge, TechValue } from "@/components/shared/status-badge";
import { ProductTypeIcon } from "@/components/shared/product-type-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { createProduct, listProducts, updateProduct } from "@/lib/api";
import { getErrorMessage } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { assertMoney, formatMoney, formatNumber } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import { PRODUCT_STATUS_LABEL, PRODUCT_TYPE_LABEL } from "@/lib/status";
import type { Product } from "@/lib/types";

type FormValues = {
  name: string;
  description?: string;
  type: "DIGITAL" | "SUBSCRIPTION" | "PHYSICAL";
  price: string;
  status: "ACTIVE" | "INACTIVE";
  subscriptionDurationDays?: number;
  initialQuantity?: number;
  initialInventoryQuantity?: number;
};

export function ProductsPage() {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const queryClient = useQueryClient();
  const t = useTranslations("products");
  const tCommon = useTranslations("common");
  const tStatus = useTranslations("status");
  const tValidation = useTranslations("validation");
  const query = useQuery({
    queryKey: queryKeys.products({ page }),
    queryFn: () => listProducts({ page, pageSize: 10 }),
  });

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().min(2, tValidation("productNameRequired")),
        description: z.string().optional(),
        type: z.enum(["DIGITAL", "SUBSCRIPTION", "PHYSICAL"]),
        price: z.string().regex(/^\d+$/, tValidation("priceInteger")),
        status: z.enum(["ACTIVE", "INACTIVE"]),
        subscriptionDurationDays: z.number().int().positive().optional(),
        initialQuantity: z.number().int().min(0).optional(),
        initialInventoryQuantity: z.number().int().min(0).optional(),
      }),
    [tValidation],
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", description: "", type: "DIGITAL", price: "", status: "ACTIVE" },
  });
  const type = useWatch({ control: form.control, name: "type" });

  const save = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = {
        ...values,
        price: assertMoney(values.price),
        initialInventoryQuantity: values.type === "PHYSICAL" ? values.initialQuantity : undefined,
      };
      if (editing) return updateProduct(editing.id, payload);
      return createProduct(payload);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["inventories"] });
      toast.success(editing ? t("updated") : t("created"));
      setOpen(false);
      setEditing(null);
      form.reset();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={<Button onClick={() => { setEditing(null); form.reset(); setOpen(true); }}>{t("create")}</Button>}
      />
      {!query.data?.items.length ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <Table>
              <THead>
                <TR>
                  <TH>{tCommon("id")}</TH>
                  <TH>{tCommon("name")}</TH>
                  <TH>{tCommon("type")}</TH>
                  <TH>{t("price")}</TH>
                  <TH>{tCommon("status")}</TH>
                  <TH>{t("inventory")}</TH>
                  <TH>{t("duration")}</TH>
                  <TH>{tCommon("created")}</TH>
                  <TH>{tCommon("actions")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((product) => (
                  <TR key={product.id}>
                    <TD><TechValue>{product.id.slice(0, 8)}</TechValue></TD>
                    <TD>{product.name}</TD>
                    <TD>
                      <span className="inline-flex items-center gap-1">
                        <ProductTypeIcon type={product.type} className="h-4 w-4" />
                        {PRODUCT_TYPE_LABEL[product.type]}
                      </span>
                    </TD>
                    <TD>{formatMoney(product.price)}</TD>
                    <TD><StatusBadge status={product.status} label={PRODUCT_STATUS_LABEL[product.status]} /></TD>
                    <TD>{product.availableQuantity == null ? tCommon("emptyValue") : formatNumber(product.availableQuantity)}</TD>
                    <TD>{product.subscriptionDurationDays ? tCommon("days", { count: formatNumber(product.subscriptionDurationDays) }) : tCommon("emptyValue")}</TD>
                    <TD>{formatDateTime(product.createdAt)}</TD>
                    <TD>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => {
                          setEditing(product);
                          form.reset({
                            name: product.name,
                            description: product.description ?? "",
                            type: product.type,
                            price: product.price,
                            status: product.status,
                            subscriptionDurationDays: product.subscriptionDurationDays ?? undefined,
                            initialQuantity: product.availableQuantity ?? undefined,
                          });
                          setOpen(true);
                        }}>{tCommon("edit")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => save.mutate({
                          name: product.name,
                          description: product.description ?? "",
                          type: product.type,
                          price: product.price,
                          status: product.status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
                          subscriptionDurationDays: product.subscriptionDurationDays ?? undefined,
                        })}>
                          {product.status === "ACTIVE" ? t("deactivate") : t("activate")}
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <PaginationBar page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? t("edit") : t("create")}</DialogTitle></DialogHeader>
          <form className="space-y-3" onSubmit={form.handleSubmit((values) => save.mutate(values))}>
            <div className="space-y-1"><Label htmlFor="name">{tCommon("name")}</Label><Input id="name" {...form.register("name")} /></div>
            <div className="space-y-1"><Label htmlFor="description">{t("descriptionField")}</Label><Textarea id="description" {...form.register("description")} /></div>
            <div className="space-y-1">
              <Label htmlFor="type">{tCommon("type")}</Label>
              <NativeSelect id="type" {...form.register("type")} disabled={Boolean(editing)}>
                <option value="DIGITAL">{tStatus("productType.DIGITAL")}</option>
                <option value="SUBSCRIPTION">{tStatus("productType.SUBSCRIPTION")}</option>
                <option value="PHYSICAL">{tStatus("productType.PHYSICAL")}</option>
              </NativeSelect>
            </div>
            <div className="space-y-1"><Label htmlFor="price">{t("price")}</Label><Input id="price" className="ltr" {...form.register("price")} /></div>
            <div className="space-y-1">
              <Label htmlFor="status">{tCommon("status")}</Label>
              <NativeSelect id="status" {...form.register("status")}>
                <option value="ACTIVE">{tStatus("product.ACTIVE")}</option>
                <option value="INACTIVE">{tStatus("product.INACTIVE")}</option>
              </NativeSelect>
            </div>
            {type === "PHYSICAL" && !editing ? (
              <div className="space-y-1"><Label htmlFor="initialQuantity">{t("initialInventory")}</Label><Input id="initialQuantity" type="number" {...form.register("initialQuantity", { valueAsNumber: true })} /></div>
            ) : null}
            {type === "SUBSCRIPTION" ? (
              <div className="space-y-1"><Label htmlFor="subscriptionDurationDays">{t("durationDays")}</Label><Input id="subscriptionDurationDays" type="number" {...form.register("subscriptionDurationDays", { valueAsNumber: true })} /></div>
            ) : null}
            {Object.values(form.formState.errors)[0]?.message ? <p className="text-xs text-destructive">{Object.values(form.formState.errors)[0]?.message}</p> : null}
            <Button type="submit" className="w-full" disabled={save.isPending}>{tCommon("save")}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
