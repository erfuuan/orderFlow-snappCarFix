import { BadRequestException } from '@nestjs/common';

/** Whole Iranian Toman amounts stored as PostgreSQL BIGINT. */
export const MONEY_UNIT = 'TOMAN';
export const MONEY_UNIT_LABEL = 'Iranian Toman (تومان)';
export const BIGINT_MAX = 9223372036854775807n;
export const MONEY_PATTERN = /^(0|[1-9]\d*)$/;

export function parseMoney(value: string, field = 'amount'): bigint {
  if (!MONEY_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must be a non-negative integer string in ${MONEY_UNIT}`);
  }
  const amount = BigInt(value);
  if (amount > BIGINT_MAX) {
    throw new BadRequestException(`${field} exceeds the PostgreSQL BIGINT range`);
  }
  return amount;
}

export function multiplyMoney(unitPrice: bigint, quantity: number, field = 'line total'): bigint {
  const total = unitPrice * BigInt(quantity);
  if (total > BIGINT_MAX) {
    throw new BadRequestException(`${field} exceeds the PostgreSQL BIGINT range`);
  }
  return total;
}

export function addMoney(left: bigint, right: bigint, field = 'order total'): bigint {
  const total = left + right;
  if (total > BIGINT_MAX) {
    throw new BadRequestException(`${field} exceeds the PostgreSQL BIGINT range`);
  }
  return total;
}

export function serializeMoney(value: bigint): string {
  return value.toString();
}
