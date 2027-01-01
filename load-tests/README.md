# Load Testing

OrderFlow includes seven native k6 scenarios for performance, concurrency, and reliability testing.

## Prerequisites

- Running infrastructure, API, and workers.
- Install k6: `brew install k6`

## Scenarios

| Command | Purpose |
|---|---|
| `npm run test:load -- smoke` | Basic API validation |
| `npm run test:load -- normal` | Mixed workload with 50 VUs |
| `npm run test:load -- stress` | Stress testing up to 200 VUs |
| `npm run test:load -- spike` | Sudden traffic increase |
| `npm run test:load -- idempotency` | 100 concurrent duplicate requests |
| `npm run test:load -- inventory` | Concurrent inventory reservation |
| `npm run test:load -- e2e` | Complete order lifecycle |

## Configuration

Optional environment variables: `BASE_URL`, `PHONE`, `PASSWORD`, `VUS`, `MAX_VUS`, and `DURATION`.

Default API: `http://localhost:3000/api/v1`

## Performance Targets

- HTTP p95 < 500 ms
- HTTP p99 < 1000 ms
- Unexpected error rate < 1%
- No duplicate orders or inventory overselling

## Notes

- Tests create real data without resetting existing records.
- Run scenarios sequentially.
- Heavy workloads require temporarily increased rate limits.
- Simulated payment declines and insufficient inventory are expected business outcomes.
- Monitor results through Grafana and Prometheus.
- Benchmark results represent local measurements, not production capacity guarantees.

See the [main README](../README.md) for architecture, benchmark results, and deployment instructions.