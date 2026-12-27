import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { writeDefaultPolicyFile } from './policy'
import { createRuntime } from './runtime'
import { createBfireMcpServer } from './server'
import { stateDirectory } from './store'

async function main() {
  writeDefaultPolicyFile()
  stateDirectory()
  const runtime = createRuntime()
  const server = createBfireMcpServer(runtime)
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error('bfire-mcp running on stdio')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
