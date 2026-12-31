export enum Worker {
  PAYMENT = 'payment',
  DIGITAL = 'digital',
  SUBSCRIPTION = 'subscription',
  PHYSICAL = 'physical',
  OUTBOX = 'outbox',
  RECOVERY = 'recovery',
}

export type AppMode = {
  backend: boolean;
  workers: Worker[];
};

const ALL_WORKERS = Object.values(Worker);
const IMPLEMENTED_ALL_WORKERS: Worker[] = [
  Worker.PAYMENT,
  Worker.DIGITAL,
  Worker.SUBSCRIPTION,
  Worker.OUTBOX,
  Worker.RECOVERY,
];
const WORKER_FLAGS = new Map<string, Worker>(ALL_WORKERS.map((worker) => [`--worker-${worker}`, worker]));
const SUPPORTED_FLAGS = ['--all', '--backend', ...WORKER_FLAGS.keys()];

/** Nest CLI JSON.stringifies args after `--`; normalize quotes before matching. */
function normalizeFlag(flag: string): string {
  return flag.replace(/^['"]|['"]$/g, '');
}

/**
 * `npm run dev:backend --backend` sets `npm_config_backend` (not process.argv).
 * Present boolean flags are typically `""` or `"true"`.
 */
function hasNpmConfigFlag(name: string): boolean {
  const value = process.env[`npm_config_${name}`];
  if (value === undefined) return false;
  return value === '' || value === 'true' || value === '1';
}

function flagsFromNpmConfig(): string[] {
  const flags: string[] = [];
  if (hasNpmConfigFlag('all')) flags.push('--all');
  if (hasNpmConfigFlag('backend')) flags.push('--backend');
  for (const worker of ALL_WORKERS) {
    if (hasNpmConfigFlag(`worker_${worker}`)) flags.push(`--worker-${worker}`);
  }
  return flags;
}

function collectRuntimeFlags(): string[] {
  return [...process.argv.slice(2).map(normalizeFlag), ...flagsFromNpmConfig()];
}

/**
 * Resolves the process mode from CLI / npm flags.
 * A process-mode flag is required so watch restarts cannot silently start consumers.
 * `--all` starts the HTTP API and every implemented worker. Physical consumption stays disabled.
 * Several worker flags may be combined; `--all` and `--backend` must stand alone.
 */
export function getAppMode(args: string[] = collectRuntimeFlags()): AppMode {
  const flags = [...new Set(args.map(normalizeFlag))];

  const unknown = flags.filter((flag) => !SUPPORTED_FLAGS.includes(flag));
  if (unknown.length > 0) {
    throw new Error(`Unknown process-mode flag: ${unknown.join(', ')}. Supported: ${SUPPORTED_FLAGS.join(', ')}`);
  }

  if (flags.length === 0) {
    throw new Error(`A process-mode flag is required. Supported: ${SUPPORTED_FLAGS.join(', ')}`);
  }

  for (const exclusive of ['--all', '--backend']) {
    if (flags.includes(exclusive) && flags.length > 1) {
      throw new Error(`Conflicting process-mode flags: ${flags.join(', ')}. ${exclusive} cannot be combined.`);
    }
  }

  if (flags[0] === '--all') {
    return { backend: true, workers: [...IMPLEMENTED_ALL_WORKERS] };
  }
  if (flags[0] === '--backend') {
    return { backend: true, workers: [] };
  }
  return { backend: false, workers: flags.map((flag) => WORKER_FLAGS.get(flag)!) };
}

export function isBackendEnabled(): boolean {
  return getAppMode().backend;
}

export function isWorkerEnabled(worker: Worker): boolean {
  return getAppMode().workers.includes(worker);
}
