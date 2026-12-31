"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ProductTypeIcon } from "@/components/shared/product-type-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { useOrderMutations } from "@/features/orders/hooks";
import { getErrorMessage } from "@/lib/api-client";
import { listCustomers, listProducts } from "@/lib/api";
import { customerDisplayName } from "@/lib/format";
import { formatMoney, multiplyMoney, addMoney, formatNumber } from "@/lib/money";
import { PRODUCT_TYPE_LABEL } from "@/lib/status";
import { queryKeys } from "@/lib/query-keys";

type FormValues = {
  customerId: string;
  items: { productId: string; quantity: number }[];
};

const IDEMPOTENCY_STORAGE = "orderflow.pendingIdempotency";
const MAX_ORDER_ITEMS = 20;
const MAX_ITEM_QUANTITY = 99;

type PendingIdempotency = { key: string; fingerprint: string; body?: FormValues };

export function orderFingerprint(input: FormValues): string {
  return JSON.stringify({
    customerId: input.customerId,
    items: [...input.items]
      .map((item) => ({ productId: item.productId, quantity: item.quantity }))
      .toSorted((left, right) => left.productId.localeCompare(right.productId)),
  });
}

function readPending(): PendingIdempotency | null {
  const raw = sessionStorage.getItem(IDEMPOTENCY_STORAGE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingIdempotency>;
    if (typeof parsed.key === "string" && parsed.key) {
      return {
        key: parsed.key,
        fingerprint: typeof parsed.fingerprint === "string" ? parsed.fingerprint : "",
        body: parsed.body,
      };
    }
  } catch {
    return { key: raw, fingerprint: "" };
  }
  return { key: raw, fingerprint: "" };
}

export function loadOrCreateKey(fingerprint?: string, body?: FormValues): string {
  const pending = readPending();
  if (pending) {
    if (fingerprint && pending.fingerprint && pending.fingerprint !== fingerprint) {
      const next = { key: crypto.randomUUID(), fingerprint, body };
      sessionStorage.setItem(IDEMPOTENCY_STORAGE, JSON.stringify(next));
      return next.key;
    }
    sessionStorage.setItem(
      IDEMPOTENCY_STORAGE,
      JSON.stringify({
        key: pending.key,
        fingerprint: fingerprint || pending.fingerprint,
        body: body ?? pending.body,
      }),
    );
    return pending.key;
  }
  const key = crypto.randomUUID();
  sessionStorage.setItem(IDEMPOTENCY_STORAGE, JSON.stringify({ key, fingerprint: fingerprint ?? "", body }));
  return key;
}

export function CreateOrderDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const mutations = useOrderMutations();
  const t = useTranslations("orders");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("validation");
  const customers = useQuery({ queryKey: queryKeys.customers({ pageSize: 100 }), queryFn: () => listCustomers({ pageSize: 100 }), enabled: open });
  const products = useQuery({ queryKey: queryKeys.products({ pageSize: 100 }), queryFn: () => listProducts({ pageSize: 100 }), enabled: open });
  const visibleKey = useSyncExternalStore(
    () => () => undefined,
    () => (open ? loadOrCreateKey() : ""),
    () => "",
  );

  const schema = useMemo(
    () =>
      z
        .object({
          customerId: z.string().uuid(tValidation("customerRequired")),
          items: z
            .array(
              z.object({
                productId: z.string().uuid(tValidation("productRequired")),
                quantity: z.number().int().min(1, tValidation("quantityMin")).max(MAX_ITEM_QUANTITY, tValidation("quantityMax")),
              }),
            )
            .min(1, tValidation("itemRequired"))
            .max(MAX_ORDER_ITEMS, tValidation("itemMax")),
        })
        .superRefine((values, context) => {
          const seen = new Set<string>();
          values.items.forEach((item, index) => {
            if (seen.has(item.productId)) {
              context.addIssue({ code: "custom", path: ["items", index, "productId"], message: tValidation("duplicateProduct") });
            }
            seen.add(item.productId);
            const product = products.data?.items.find((entry) => entry.id === item.productId);
            if ((product?.type === "DIGITAL" || product?.type === "SUBSCRIPTION") && item.quantity !== 1) {
              context.addIssue({ code: "custom", path: ["items", index, "quantity"], message: tValidation("quantitySingle") });
            }
          });
        }),
    [products.data?.items, tValidation],
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { customerId: "", items: [{ productId: "", quantity: 1 }] },
  });
  const items = useFieldArray({ control: form.control, name: "items" });
  const watchedItems = useWatch({ control: form.control, name: "items" });

  useEffect(() => {
    if (!open) return;
    const pending = readPending();
    if (pending?.body?.customerId && pending.body.items?.length) {
      form.reset(pending.body);
    }
  }, [form, open]);

  useEffect(() => {
    (watchedItems ?? []).forEach((item, index) => {
      const product = products.data?.items.find((entry) => entry.id === item.productId);
      if ((product?.type === "DIGITAL" || product?.type === "SUBSCRIPTION") && item.quantity !== 1) {
        form.setValue(`items.${index}.quantity`, 1);
      }
    });
  }, [form, products.data?.items, watchedItems]);

  const estimatedTotal = useMemo(() => {
    return (watchedItems ?? []).reduce((sum, item) => {
      const product = products.data?.items.find((entry) => entry.id === item.productId);
      if (!product) return sum;
      return addMoney(sum, multiplyMoney(product.price, item.quantity || 0));
    }, "0");
  }, [products.data?.items, watchedItems]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) loadOrCreateKey();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={form.handleSubmit(async (values) => {
            const key = loadOrCreateKey(orderFingerprint(values), values);
            try {
              const order = await mutations.create.mutateAsync({ input: values, idempotencyKey: key });
              sessionStorage.removeItem(IDEMPOTENCY_STORAGE);
              toast.success(t("created"));
              onOpenChange(false);
              form.reset();
              router.push(`/orders/${order.id}`);
            } catch (error) {
              toast.error(getErrorMessage(error));
            }
          })}
        >
          <div className="space-y-2">
            <Label htmlFor="customerId">{tCommon("customer")}</Label>
            <NativeSelect id="customerId" {...form.register("customerId")}>
              <option value="">{t("selectCustomer")}</option>
              {customers.data?.items.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customerDisplayName(customer)}
                </option>
              ))}
            </NativeSelect>
            {form.formState.errors.customerId ? <p className="text-xs text-destructive">{form.formState.errors.customerId.message}</p> : null}
          </div>

          <div className="space-y-3">
            {items.fields.map((field, index) => {
              const product = products.data?.items.find((entry) => entry.id === watchedItems?.[index]?.productId);
              return (
                <div key={field.id} className="rounded-xl border border-border p-3">
                  <div className="grid gap-3 md:grid-cols-[1fr_100px_auto]">
                    <NativeSelect {...form.register(`items.${index}.productId`)}>
                      <option value="">{t("selectProduct")}</option>
                      {products.data?.items
                        .filter((entry) => entry.status === "ACTIVE")
                        .map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name}
                          </option>
                        ))}
                    </NativeSelect>
                    <Input
                      type="number"
                      min={1}
                      max={product?.type === "DIGITAL" || product?.type === "SUBSCRIPTION" ? 1 : MAX_ITEM_QUANTITY}
                      disabled={product?.type === "DIGITAL" || product?.type === "SUBSCRIPTION"}
                      {...form.register(`items.${index}.quantity`, { valueAsNumber: true })}
                    />
                    <Button type="button" variant="ghost" size="icon" onClick={() => items.remove(index)} aria-label={t("removeItem")}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  {product ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <ProductTypeIcon type={product.type} className="h-3.5 w-3.5" />
                        {PRODUCT_TYPE_LABEL[product.type]}
                      </span>
                      <span>{formatMoney(product.price)}</span>
                      {product.availableQuantity != null ? <span>{t("inventory", { count: formatNumber(product.availableQuantity) })}</span> : null}
                    </div>
                  ) : null}
                  {form.formState.errors.items?.[index]?.productId ? (
                    <p className="mt-2 text-xs text-destructive">{form.formState.errors.items[index]?.productId?.message}</p>
                  ) : null}
                  {form.formState.errors.items?.[index]?.quantity ? (
                    <p className="mt-2 text-xs text-destructive">{form.formState.errors.items[index]?.quantity?.message}</p>
                  ) : null}
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              disabled={items.fields.length >= MAX_ORDER_ITEMS}
              onClick={() => items.append({ productId: "", quantity: 1 })}
            >
              <Plus className="h-4 w-4" />
              {t("addItem")}
            </Button>
            {form.formState.errors.items?.root?.message || form.formState.errors.items?.message ? (
              <p className="text-xs text-destructive">{form.formState.errors.items.root?.message ?? form.formState.errors.items.message}</p>
            ) : null}
          </div>

          <div className="flex items-center justify-between rounded-xl bg-muted px-4 py-3 text-sm">
            <span>{t("estimate")}</span>
            <strong>{formatMoney(estimatedTotal)}</strong>
          </div>
          <p className="ltr text-xs text-muted-foreground">Idempotency-Key: {visibleKey || tCommon("emptyValue")}</p>
          <Button type="submit" className="w-full" disabled={mutations.create.isPending}>
            {t("submit")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
