export type AuthTestHooks = {
  afterPasswordVerified?: () => Promise<void> | void;
  afterOtpConsumed?: () => Promise<void> | void;
  afterPasswordHashUpdate?: () => Promise<void> | void;
  afterSessionsInvalidated?: () => Promise<void> | void;
  beforePasswordHashUpdate?: () => Promise<void> | void;
};

export const authTestHooks: AuthTestHooks = {};
