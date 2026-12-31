"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CreateOrderDialog } from "@/features/orders/create-order-dialog";

export default function Page() {
  const router = useRouter();
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (!open) router.push("/orders");
  }, [open, router]);

  return <CreateOrderDialog open={open} onOpenChange={setOpen} />;
}
