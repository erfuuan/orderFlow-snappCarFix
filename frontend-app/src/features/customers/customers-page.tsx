"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { PageHeader } from "@/components/shared/page-header";
import { PaginationBar } from "@/components/shared/pagination";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/shared/states";
import { TechValue } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { createCustomer, listCustomers, updateCustomer } from "@/lib/api";
import { getErrorMessage } from "@/lib/api-client";
import { customerDisplayName, formatDateTime } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import type { Customer } from "@/lib/types";

export function CustomersPage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const queryClient = useQueryClient();
  const t = useTranslations("customers");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("validation");
  const query = useQuery({
    queryKey: queryKeys.customers({ page, search }),
    queryFn: () => listCustomers({ page, pageSize: 10, search }),
  });
  const schema = useMemo(
    () =>
      z.object({
        firstName: z.string().min(2, tValidation("firstNameRequired")),
        lastName: z.string().min(2, tValidation("lastNameRequired")),
        phone: z.string().optional(),
      }),
    [tValidation],
  );
  const emptyForm = { firstName: "", lastName: "", phone: "" };
  const form = useForm({ resolver: zodResolver(schema), defaultValues: emptyForm });
  const save = useMutation({
    mutationFn: async (values: { firstName: string; lastName: string; phone?: string }) => {
      const payload = { ...values, phone: values.phone?.trim() ? values.phone : undefined };
      if (editing) return updateCustomer(editing.id, payload);
      return createCustomer(payload);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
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
        actions={<Button onClick={() => { setEditing(null); form.reset(emptyForm); setOpen(true); }}>{t("create")}</Button>}
      />
      <Card className="mb-4">
        <CardContent className="pt-5">
          <Input placeholder={t("searchPlaceholder")} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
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
                  <TH>{tCommon("firstName")}</TH>
                  <TH>{tCommon("lastName")}</TH>
                  <TH>{tCommon("phone")}</TH>
                  <TH>{tCommon("created")}</TH>
                  <TH>{tCommon("actions")}</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.items.map((customer) => (
                  <TR key={customer.id}>
                    <TD><TechValue>{customer.id.slice(0, 8)}</TechValue></TD>
                    <TD>{customer.firstName}</TD>
                    <TD>{customer.lastName}</TD>
                    <TD className="ltr">{customer.phone ?? tCommon("emptyValue")}</TD>
                    <TD>{formatDateTime(customer.createdAt)}</TD>
                    <TD>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setEditing(customer);
                          form.reset({ firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone ?? "" });
                          setOpen(true);
                        }}
                      >
                        {tCommon("edit")}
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? t("edit") : t("create")}</DialogTitle></DialogHeader>
          <form className="space-y-3" onSubmit={form.handleSubmit((values) => save.mutate(values))}>
            <div className="space-y-1"><Label htmlFor="firstName">{tCommon("firstName")}</Label><Input id="firstName" {...form.register("firstName")} /></div>
            <div className="space-y-1"><Label htmlFor="lastName">{tCommon("lastName")}</Label><Input id="lastName" {...form.register("lastName")} /></div>
            <div className="space-y-1"><Label htmlFor="phone">{tCommon("phone")}</Label><Input id="phone" className="ltr" {...form.register("phone")} /></div>
            {form.formState.errors.firstName ? <p className="text-xs text-destructive">{form.formState.errors.firstName.message}</p> : null}
            {form.formState.errors.lastName ? <p className="text-xs text-destructive">{form.formState.errors.lastName.message}</p> : null}
            <Button type="submit" className="w-full" disabled={save.isPending}>{tCommon("save")}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
