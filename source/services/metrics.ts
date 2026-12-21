import type {IndexMetrics} from "../types.ts"
import type {SearchKernel} from "../kernel.ts"

/** Per-index query metrics. Recording is skipped when observability.metrics is off. */
export class MetricsService {
  private readonly stats = new Map<string, IndexMetrics>()

  constructor(private readonly kernel: SearchKernel) {}

  private enabled(): boolean {
    return this.kernel.config.observability.metrics
  }

  private entry(index: string): IndexMetrics {
    let current = this.stats.get(index)
    if (!current) {
      current = {
        index,
        queries: 0,
        failures: 0,
        totalLatencyMs: 0,
        averageLatencyMs: 0,
        maxLatencyMs: 0,
        lastLatencyMs: 0,
        lastResultCount: 0,
      }
      this.stats.set(index, current)
    }
    return current
  }

  recordQuery(index: string, latencyMs: number, resultCount: number): void {
    if (!this.enabled()) return
    const entry = this.entry(index)
    const safeLatency = Number.isFinite(latencyMs) && latencyMs > 0 ? latencyMs : 0
    entry.queries++
    entry.totalLatencyMs += safeLatency
    entry.averageLatencyMs = entry.totalLatencyMs / entry.queries
    entry.maxLatencyMs = Math.max(entry.maxLatencyMs, safeLatency)
    entry.lastLatencyMs = safeLatency
    entry.lastResultCount = resultCount
  }

  recordFailure(index: string): void {
    if (!this.enabled()) return
    this.entry(index).failures++
  }

  snapshot(index?: string): IndexMetrics[] {
    const values = [...this.stats.values()].map(entry => ({...entry}))
    if (index) return values.filter(entry => entry.index === index).sort((a, b) => a.index.localeCompare(b.index))
    return values.sort((a, b) => a.index.localeCompare(b.index))
  }

  forIndex(index: string): IndexMetrics | null {
    const existing = this.stats.get(index)
    return existing ? {...existing} : null
  }
}
