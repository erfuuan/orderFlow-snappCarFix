import { ConflictException } from '@nestjs/common';
import { Prisma } from '../database/generated/client.js';

export function isPrismaUniqueViolation(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export function uniqueConstraintFields(error: Prisma.PrismaClientKnownRequestError): string[] {
  const target = error.meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (typeof target === 'string') return [target];

  const metaConstraint = error.meta?.constraint;
  if (typeof metaConstraint === 'string') return [metaConstraint];

  const driver = error.meta?.driverAdapterError;
  if (driver && typeof driver === 'object' && 'cause' in driver) {
    const cause = driver.cause;
    if (cause && typeof cause === 'object' && 'constraint' in cause) {
      const driverConstraint = cause.constraint;
      if (typeof driverConstraint === 'string') return [driverConstraint];
      if (driverConstraint && typeof driverConstraint === 'object') {
        if ('fields' in driverConstraint && Array.isArray(driverConstraint.fields)) return driverConstraint.fields.map(String);
        if ('name' in driverConstraint && typeof driverConstraint.name === 'string') return [driverConstraint.name];
        if ('index' in driverConstraint && typeof driverConstraint.index === 'string') return [driverConstraint.index];
      }
    }
  }

  if (typeof error.message === 'string') return [error.message];
  return [];
}

export function uniqueConstraintMatches(error: unknown, fragments: string[]): boolean {
  if (!isPrismaUniqueViolation(error)) return false;
  const haystack = uniqueConstraintFields(error).join(' ').toLowerCase();
  return fragments.every((fragment) => haystack.includes(fragment.toLowerCase()));
}

export function conflictFromUnique(error: unknown, message: string): never {
  if (isPrismaUniqueViolation(error)) {
    throw new ConflictException(message);
  }
  throw error;
}
