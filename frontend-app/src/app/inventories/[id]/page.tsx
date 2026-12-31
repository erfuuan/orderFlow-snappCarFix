import { InventoryDetailPage } from "@/features/inventories/inventory-detail-page";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InventoryDetailPage inventoryId={id} />;
}
