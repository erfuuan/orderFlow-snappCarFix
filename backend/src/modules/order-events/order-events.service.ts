import { Injectable } from '@nestjs/common';
import { OrderEventType, type Prisma } from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';

export type OrderEventAppendInput = {
  orderId: string;
  orderItemId?: string | null;
  eventType: OrderEventType;
  previousStatus?: string | null;
  newStatus?: string | null;
  metadata?: Prisma.InputJsonValue;
};

@Injectable()
export class OrderEventsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Appends an order event. Pass the active transaction so the write commits with the business change. */
  async append(input: OrderEventAppendInput, tx?: Prisma.TransactionClient) {
    const client = tx ?? this.prisma;
    return client.orderEvent.create({
      data: {
        orderId: input.orderId,
        orderItemId: input.orderItemId ?? null,
        eventType: input.eventType,
        previousStatus: input.previousStatus ?? null,
        newStatus: input.newStatus ?? null,
        metadata: input.metadata,
      },
    });
  }
}
