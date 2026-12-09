import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { AppLanguage, HealthReport, SearchHit } from '@shared/types'

type WikiWorkerOperation =
  | { type: 'searchBM25'; vaultRoot: string; query: string; limit?: number }
  | { type: 'healthCheck'; vaultRoot: string; ignoredRawDirs?: string[]; language?: AppLanguage }
  | { type: 'invalidate'; vaultRoot?: string }

export type WikiWorkerRequest = WikiWorkerOperation & { id: number }

export type WikiWorkerResponse =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string }

interface PendingRequest {
  resolve: (data: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class WikiWorkerClient {
  private worker: Worker | undefined
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private readonly workerPath: string
  private readonly timeoutMs: number

  constructor({ workerPath = path.join(__dirname, 'wiki-worker.js'), timeoutMs = 30_000 } = {}) {
    this.workerPath = workerPath
    this.timeoutMs = timeoutMs
  }

  searchBM25(vaultRoot: string, query: string, limit?: number): Promise<SearchHit[]> {
    return this.request({ type: 'searchBM25', vaultRoot, query, limit })
  }

  runHealthCheck(vaultRoot: string, ignoredRawDirs?: string[], language?: AppLanguage): Promise<HealthReport> {
    return this.request({ type: 'healthCheck', vaultRoot, ignoredRawDirs, language })
  }

  invalidateCache(vaultRoot?: string): void {
    const request: WikiWorkerRequest = { id: 0, type: 'invalidate', vaultRoot }
    this.worker?.postMessage(request)
  }

  async dispose(): Promise<void> {
    const worker = this.worker
    if (!worker) return
    this.reset(worker, new Error('Wiki worker disposed'))
    await worker.terminate()
  }

  private start(): Worker {
    const worker = new Worker(this.workerPath)
    this.worker = worker
    worker.on('message', (response: WikiWorkerResponse) => {
      const pending = this.pending.get(response.id)
      if (!pending || this.worker !== worker) return
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      if (response.ok) pending.resolve(response.data)
      else pending.reject(new Error(response.error))
    })
    worker.on('error', (error) => this.reset(worker, new Error(`Wiki worker failed: ${error.message}`)))
    worker.on('exit', (code) => this.reset(worker, new Error(`Wiki worker exited unexpectedly with code ${code}`)))
    return worker
  }

  private reset(worker: Worker, error: Error): void {
    if (this.worker !== worker) return
    this.worker = undefined
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private async request<T>(operation: WikiWorkerOperation): Promise<T> {
    const worker = this.worker ?? this.start()
    const request: WikiWorkerRequest = { ...operation, id: this.nextId++ }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reset(worker, new Error(`Wiki worker request ${operation.type} timed out after ${this.timeoutMs} ms`))
        void worker.terminate()
      }, this.timeoutMs)
      this.pending.set(request.id, { resolve, reject, timer })
      worker.postMessage(request)
    }) as Promise<T>
  }
}
