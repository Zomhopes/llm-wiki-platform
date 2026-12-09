import { parentPort } from 'node:worker_threads'
import { invalidateVaultBm25Cache, runWikiHealthCheck, searchVaultBM25 } from '../services/wiki-engine'
import type { WikiWorkerRequest, WikiWorkerResponse } from '../services/wiki-worker-client'

function handleRequest(request: WikiWorkerRequest): unknown {
  switch (request.type) {
    case 'searchBM25':
      return searchVaultBM25(request.vaultRoot, request.query, request.limit)
    case 'healthCheck':
      return runWikiHealthCheck(request.vaultRoot, request.ignoredRawDirs, request.language)
    case 'invalidate':
      invalidateVaultBm25Cache(request.vaultRoot)
      return true
  }
}

const port = parentPort
port?.on('message', (request: WikiWorkerRequest) => {
  let response: WikiWorkerResponse
  try {
    response = { id: request.id, ok: true, data: handleRequest(request) }
  } catch (error) {
    response = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  port.postMessage(response)
})
