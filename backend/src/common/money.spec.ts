import { BadRequestException } from '@nestjs/common';
import { addMoney, multiplyMoney, parseMoney, serializeMoney } from './money.js';

describe('money', () => {
  it('parses and serializes integer strings without using Number', () => {
    expect(serializeMoney(parseMoney('9007199254740993'))).toBe('9007199254740993');
  });

  it('rejects negative and non-integer values', () => {
    expect(() => parseMoney('-1')).toThrow(BadRequestException);
    expect(() => parseMoney('12.5')).toThrow(BadRequestException);
  });

  it('rejects values outside the PostgreSQL BIGINT range', () => {
    expect(() => parseMoney('9223372036854775808')).toThrow(BadRequestException);
  });

  it('detects overflow when adding line totals', () => {
    expect(() => addMoney(9223372036854775807n, 1n)).toThrow(BadRequestException);
    expect(() => multiplyMoney(9223372036854775807n, 2)).toThrow(BadRequestException);
  });
});
