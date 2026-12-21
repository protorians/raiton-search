import type {EmbeddingProvider, RerankHook, SearchHooks, SearchVaultHook, SearchComplianceHook, SearchAgentsHook } from "../types.ts"

/** Registry of optional ecosystem hooks (vault, compliance, agents, AI, reindex). */
export class SearchHookRegistry {
  private readonly entries: SearchHooks[] = []

  constructor(initial?: SearchHooks) {
    if (initial) this.entries.push(initial)
  }

  register(hooks: SearchHooks): () => void {
    this.entries.push(hooks)
    return () => {
      const index = this.entries.indexOf(hooks)
      if (index >= 0) this.entries.splice(index, 1)
    }
  }

  private latest<K extends keyof SearchHooks>(key: K): SearchHooks[K] | undefined {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const value = this.entries[index][key]
      if (value !== undefined) return value
    }
    return undefined
  }

  get vault(): SearchVaultHook | undefined {
    return this.latest("vault")
  }

  get compliance(): SearchComplianceHook | undefined {
    return this.latest("compliance")
  }

  get agents(): SearchAgentsHook | undefined {
    return this.latest("agents")
  }

  get embeddingProvider(): EmbeddingProvider | undefined {
    return this.latest("embeddingProvider")
  }

  get rerank(): RerankHook | undefined {
    return this.latest("rerank")
  }

  get beforeReindexBatch(): SearchHooks["beforeReindexBatch"] {
    return this.latest("beforeReindexBatch")
  }

  get afterQuery(): SearchHooks["afterQuery"] {
    return this.latest("afterQuery")
  }

  snapshot(): SearchHooks {
    return {
      vault: this.vault,
      compliance: this.compliance,
      agents: this.agents,
      embeddingProvider: this.embeddingProvider,
      rerank: this.rerank,
      beforeReindexBatch: this.beforeReindexBatch,
      afterQuery: this.afterQuery,
    }
  }
}
