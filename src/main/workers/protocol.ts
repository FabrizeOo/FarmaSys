/** Mensajes entre el proceso main y el worker de tareas pesadas. */
export interface WorkerJobs {
  ping: { input: { sentAt: number }; output: { sentAt: number } }
  'db.quickCheck': { input: { dbFile: string }; output: { ok: boolean; detail: string } }
}

export type JobName = keyof WorkerJobs

export interface WorkerRequest<J extends JobName = JobName> {
  id: number
  job: J
  input: WorkerJobs[J]['input']
}

export type WorkerResponse =
  | { id: number; ok: true; output: unknown }
  | { id: number; ok: false; error: string }
