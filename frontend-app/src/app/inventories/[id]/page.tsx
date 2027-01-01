import { Suspense } from "react";
import { PageSkeleton } from "@/components/shared/states";
import { InventoryDetailPage } from "@/features/inventories/inventory-detail-page";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <InventoryDetailContent params={params} />
    </Suspense>
  );
}

async function InventoryDetailContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InventoryDetailPage inventoryId={id} />;
}
