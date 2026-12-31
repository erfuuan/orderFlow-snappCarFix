import { getAppMode, isBackendEnabled, isWorkerEnabled, Worker } from './app-mode.js';

const workers = Object.values(Worker);
const npmConfigKeys = ['all', 'backend', 'worker', ...workers.map((worker) => `worker_${worker}`)].map(
  (name) => `npm_config_${name}`,
);

describe('app mode', () => {
  const originalArgv = process.argv;
  const originalNpmConfig = Object.fromEntries(npmConfigKeys.map((key) => [key, process.env[key]]));

  const setArgs = (...args: string[]) => {
    process.argv = ['node', 'main.js', ...args];
  };

  const clearNpmConfig = () => {
    for (const key of npmConfigKeys) delete process.env[key];
  };

  beforeEach(() => {
    clearNpmConfig();
  });

  afterEach(() => {
    process.argv = originalArgv;
    clearNpmConfig();
    for (const [key, value] of Object.entries(originalNpmConfig)) {
      if (value !== undefined) process.env[key] = value;
    }
  });

  it('defaults to API plus every worker when no mode is provided', () => {
    setArgs();
    expect(getAppMode()).toEqual({ backend: true, workers });
  });

  it('enables every worker for --all', () => {
    setArgs('--all');
    expect(isBackendEnabled()).toBe(true);
    expect(workers.filter(isWorkerEnabled)).toEqual(workers);
    expect(isWorkerEnabled(Worker.PHYSICAL)).toBe(true);
    expect(isWorkerEnabled(Worker.RECOVERY)).toBe(true);
  });

  it('enables every worker without HTTP for --worker', () => {
    setArgs('--worker');
    expect(isBackendEnabled()).toBe(false);
    expect(workers.filter(isWorkerEnabled)).toEqual(workers);
  });

  it('enables only HTTP for --backend', () => {
    setArgs('--backend');
    expect(isBackendEnabled()).toBe(true);
    expect(workers.some(isWorkerEnabled)).toBe(false);
  });

  it.each(workers)('enables only the %s worker', (worker) => {
    setArgs(`--worker-${worker}`);
    expect(isBackendEnabled()).toBe(false);
    expect(workers.filter(isWorkerEnabled)).toEqual([worker]);
  });

  it('combines several worker flags', () => {
    expect(getAppMode(['--worker-outbox', '--worker-recovery', '--worker-outbox'])).toEqual({
      backend: false,
      workers: [Worker.OUTBOX, Worker.RECOVERY],
    });
  });

  it('keeps physical and recovery as standalone worker flags', () => {
    expect(getAppMode(['--worker-physical'])).toEqual({ backend: false, workers: [Worker.PHYSICAL] });
    expect(getAppMode(['--worker-recovery'])).toEqual({ backend: false, workers: [Worker.RECOVERY] });
    expect(getAppMode(['--worker-physical', '--worker-recovery'])).toEqual({
      backend: false,
      workers: [Worker.PHYSICAL, Worker.RECOVERY],
    });
  });

  it('reads --worker from npm_config_worker', () => {
    setArgs();
    process.env.npm_config_worker = 'true';
    expect(getAppMode()).toEqual({ backend: false, workers });
  });

  it('reads --backend from npm_config_backend', () => {
    setArgs();
    process.env.npm_config_backend = 'true';
    expect(getAppMode()).toEqual({ backend: true, workers: [] });
  });

  it('reads worker flags from npm_config_worker_*', () => {
    setArgs();
    process.env.npm_config_worker_outbox = 'true';
    process.env.npm_config_worker_recovery = '';
    expect(getAppMode()).toEqual({
      backend: false,
      workers: [Worker.OUTBOX, Worker.RECOVERY],
    });
  });

  it.each(['--worker-unknown', '--nope', 'backend'])('rejects unknown flag %s', (flag) => {
    expect(() => getAppMode([flag])).toThrow(/Unknown process-mode flag/);
  });

  it.each([
    ['--all', '--backend'],
    ['--all', '--worker'],
    ['--backend', '--worker'],
    ['--worker', '--worker-payment'],
    ['--all', '--worker-payment'],
    ['--backend', '--worker-outbox'],
  ])('rejects conflicting flags %s %s', (...args) => {
    expect(() => getAppMode(args)).toThrow(/Conflicting process-mode flags/);
  });
});
