import { Worker } from 'node:worker_threads'
import workerPath from '../workers/heavy.worker?modulePath'
import type { JobName, WorkerJobs, WorkerRequest, WorkerResponse } from '../workers/protocol'
import { log } from '../logger'
import { AppError, type ErrorCode } from '@shared/errors'

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

/** Un único worker, creado a demanda y recreado si falla. Suficiente para una farmacia. */
class HeavyWorker {
  private worker: Worker | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()

  private ensure(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(workerPath)
    worker.on('message', (msg: WorkerResponse) => {
      const p = this.pending.get(msg.id)
      if (!p) return
      clearTimeout(p.timer)
      this.pending.delete(msg.id)
      if (msg.ok) p.resolve(msg.output)
      else p.reject(msg.code ? new AppError(msg.code as ErrorCode, msg.error) : new Error(msg.error))
    })
    worker.on('error', (err) => log.error('Worker con error', err))
    worker.on('exit', (code) => {
      if (code !== 0) log.warn(`Worker terminó con código ${code}`)
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(new Error('El proceso de fondo se reinició'))
      }
      this.pending.clear()
      this.worker = null
    })
    worker.unref()
    this.worker = worker
    return worker
  }

  run<J extends JobName>(job: J, input: WorkerJobs[J]['input'], timeoutMs = 120_000): Promise<WorkerJobs[J]['output']> {
    const worker = this.ensure()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`El trabajo "${job}" tardó demasiado`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      const req: WorkerRequest<J> = { id, job, input }
      worker.postMessage(req)
    })
  }

  async terminate(): Promise<void> {
    if (this.worker) await this.worker.terminate()
  }
}

export const heavyWorker = new HeavyWorker()
