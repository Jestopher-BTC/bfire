import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createBfireMcpServer, TOOL_NAMES } from '../src/server'
import { testRuntime } from './helpers'

describe('MCP server registration', () => {
  it('registers the v1 tool surface and docs aliases', async () => {
    const runtime = testRuntime()
    const server = createBfireMcpServer(runtime)
    const client = new Client({ name: 'bfire-mcp-test', version: '0.0.1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const listed = await client.listTools()
    const names = listed.tools.map((tool) => tool.name).sort()
    expect(names).toEqual([...TOOL_NAMES].sort())
    const policy = await client.callTool({ name: 'bfire_get_policy', arguments: {} })
    const text = Array.isArray(policy.content) ? policy.content[0] : undefined
    expect(text && 'text' in text ? text.text : '').toMatch(/bfire@ambosspay.com/)
    await client.close()
    await server.close()
  })
})
