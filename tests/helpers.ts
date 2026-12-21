import "reflect-metadata"
import {MemorySearchAdapter} from "../source/adapters/memory.ts"
import {createSearchKernel, SearchKernel, SearchRuntime} from "../source/kernel.ts"
import {
  IMPLEMENTED_CAPABILITIES,
  type EmbeddingProvider,
  type SearchAdapter,
  type SearchConfigInput,
  type SearchHooks,
  type SearchOperationContext,
} from "../source/types.ts"

export class TestClock {
  current: number

  constructor(start = Date.parse("2026-01-01T00:00:00.000Z")) {
    this.current = start
  }

  now = (): number => this.current

  advance(ms: number): number {
    this.current += ms
    return this.current
  }
}

export function config(input: SearchConfigInput = {}): SearchConfigInput {
  return {
    capabilities: [...IMPLEMENTED_CAPABILITIES],
    ...input,
  }
}

export interface KernelHarness {
  kernel: SearchKernel
  adapter: MemorySearchAdapter
  clock: TestClock
}

export async function makeKernel(
  input: SearchConfigInput = {},
  options: {
    adapter?: SearchAdapter
    clock?: TestClock
    embeddingProvider?: EmbeddingProvider
    hooks?: SearchHooks
    validateSecrets?: boolean
  } = {},
): Promise<KernelHarness> {
  SearchRuntime.reset()
  const adapter = options.adapter instanceof MemorySearchAdapter ? options.adapter : new MemorySearchAdapter()
  const clock = options.clock ?? new TestClock()
  const kernel = createSearchKernel(config(input), {
    adapter: options.adapter ?? adapter,
    now: clock.now,
    embeddingProvider: options.embeddingProvider,
    hooks: options.hooks,
    validateSecrets: options.validateSecrets ?? false,
  })
  SearchRuntime.use(kernel)
  return {kernel, adapter: adapter as MemorySearchAdapter, clock}
}

export function clean(): void {
  SearchRuntime.reset()
}

export const PRODUCT_FIELDS = [
  {name: "title", type: "text", searchable: true, weight: 2},
  {name: "description", type: "text", searchable: true},
  {name: "category", type: "keyword", filterable: true, facetable: true},
  {name: "price", type: "number", filterable: true, facetable: true},
  {name: "inStock", type: "boolean", filterable: true},
  {name: "tags", type: "keyword", searchable: true, filterable: true, facetable: true},
  {name: "secret", type: "text", searchable: true, masked: true},
] as const

export async function seedProducts(
  kernel: SearchKernel,
  ctx: SearchOperationContext = {},
): Promise<void> {
  await kernel.indexes.create({name: "products", fields: PRODUCT_FIELDS as any}, ctx)
  await kernel.documents.batch("products", [
    {
      documentId: "p1",
      fields: {
        title: "Wireless Bluetooth Headphones",
        description: "Premium wireless headphones with noise cancelling",
        category: "audio",
        price: 199.99,
        inStock: true,
        tags: ["wireless", "audio"],
        secret: "zzz-confidential",
      },
    },
    {
      documentId: "p2",
      fields: {
        title: "Wired Studio Headphones",
        description: "Professional studio headphones with cable",
        category: "audio",
        price: 89.5,
        inStock: true,
        tags: ["audio"],
        secret: "studio-confidential",
      },
    },
    {
      documentId: "p3",
      fields: {
        title: "Bluetooth Speaker",
        description: "Portable speaker with deep bass",
        category: "audio",
        price: 59,
        inStock: false,
        tags: ["wireless", "speaker"],
      },
    },
    {
      documentId: "p4",
      fields: {
        title: "Smart Watch",
        description: "Fitness smart watch with heart rate sensor",
        category: "wearables",
        price: 249,
        inStock: true,
        tags: ["watch"],
      },
    },
  ], ctx)
}
