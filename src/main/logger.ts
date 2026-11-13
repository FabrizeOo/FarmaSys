import log from 'electron-log/main'
import { join } from 'node:path'
import { logsDir } from './paths'

let configured = false

export function setupLogger(): typeof log {
  if (configured) return log
  log.transports.file.resolvePathFn = () => join(logsDir(), 'farmasys.log')
  log.transports.file.maxSize = 5 * 1024 * 1024
  log.transports.file.level = 'info'
  log.transports.console.level = process.env.NODE_ENV === 'production' ? 'warn' : 'debug'
  log.errorHandler.startCatching({ showDialog: false })
  configured = true
  return log
}

export { log }
