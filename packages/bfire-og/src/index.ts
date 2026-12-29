import { loadConfig } from './config.ts'
import { createOgRuntime, createOgServer } from './server.ts'

const config = loadConfig()
const runtime = createOgRuntime({ config })
await runtime.cache.disk.ensure().catch(() => {
  // Cache directory creation is best-effort; memory cache still works.
})

const server = createOgServer(runtime)
server.listen(config.port, config.host, () => {
  console.error(`bfire-og listening on http://${config.host}:${config.port}`)
})
