"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  cancelOrder,
  createOrder,
  getOrder,
  listOrders,
  retryOrder,
  retryOrderItem,
} from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import type { CreateOrderInput, ListParams } from "@/lib/types";

export function useOrders(params: ListParams) {
  return useQuery({
    queryKey: queryKeys.orders(params),
    queryFn: () => listOrders(params),
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: queryKeys.order(id),
    queryFn: () => getOrder(id),
    refetchInterval: (query) => {
      const order = query.state.data;
      if (!order) return false;
      if (order.status === "FAILED" || order.status === "CANCELLED" || order.status === "COMPLETED" || order.status === "PARTIALLY_FAILED") {
        return false;
      }
      if (order.payment?.status === "TIMEOUT" && !order.payment.nextRetryAt) return 8000;
      if (
        order.status === "PENDING" ||
        order.status === "PAYMENT_PROCESSING" ||
        order.status === "PAID" ||
        order.status === "PROCESSING"
      ) {
        return 1500;
      }
      if (order.payment?.status === "PENDING" || order.payment?.status === "PROCESSING" || order.payment?.status === "TIMEOUT") {
        return 1500;
      }
      return false;
    },
  });
}

export function useOrderMutations(orderId?: string) {
  const queryClient = useQueryClient();
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["orders"] });
    await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    await queryClient.invalidateQueries({ queryKey: ["payments"] });
    await queryClient.invalidateQueries({ queryKey: ["order-events"] });
    if (orderId) await queryClient.invalidateQueries({ queryKey: queryKeys.order(orderId) });
  };

  return {
    create: useMutation({
      mutationFn: ({ input, idempotencyKey }: { input: CreateOrderInput; idempotencyKey: string }) =>
        createOrder(input, idempotencyKey),
      onSuccess: invalidate,
    }),
    retry: useMutation({
      mutationFn: (id: string) => retryOrder(id),
      onSuccess: invalidate,
    }),
    retryItem: useMutation({
      mutationFn: ({ id, itemId }: { id: string; itemId: string }) => retryOrderItem(id, itemId),
      onSuccess: invalidate,
    }),
    cancel: useMutation({
      mutationFn: (id: string) => cancelOrder(id),
      onSuccess: invalidate,
    }),
  };
}
