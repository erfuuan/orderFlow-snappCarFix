export function elapsedSeconds(started: number): number {
  return Math.max(0, (Date.now() - started) / 1000);
}
