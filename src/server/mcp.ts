import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { InputError, type Store } from './store'
import type { Command } from '../lib/types'
const entry = {
  clientId: z.string(),
  date: z.iso.date(),
  description: z.string(),
  minutes: z.number().int().positive(),
  project: z.string().optional(),
  prs: z.array(z.string()).optional(),
  fields: z.record(z.string(), z.string()).optional(),
}
const requestId = z.string().min(8).max(100).describe('Unique ID for this edit. Reuse it on retries only.')
const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
export async function tools(request: Request, store: Store, write: boolean) {
  const server = new McpServer({ name: 'wavebook', version: '1.0.0' })
  server.registerTool(
    'list_clients',
    { description: 'List client IDs, names and projects.', inputSchema: {} },
    async () => result(store.read().clients.map(({ id, name, projects }) => ({ id, name, projects }))),
  )
  server.registerTool(
    'list_columns',
    { description: 'List custom work fields.', inputSchema: {} },
    async () => result(store.read().columns.filter((c) => !c.archived)),
  )
  server.registerTool(
    'list_work',
    {
      description: 'List work for one client and calendar month.',
      inputSchema: { month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), clientId: z.string() },
    },
    async (args) => {
      const entries = store
        .read()
        .entries.filter((e) => e.clientId === args.clientId && e.date.startsWith(args.month + '-'))
        .map(({ note: _note, ...work }) => work)
      return result({ entries, minutes: entries.reduce((s, e) => s + e.minutes, 0) })
    },
  )
  async function save(command: Command) {
    try {
      const { id } = await store.run(command)
      const { entries } = store.read()
      const saved = entries.find((e) => e.id === id)
      const total = saved
        ? entries
            .filter((e) => e.clientId === saved.clientId && e.date.slice(0, 7) === saved.date.slice(0, 7))
            .reduce((sum, e) => sum + e.minutes, 0)
        : undefined
      return result({ id, revision: saved?.revision, monthMinutes: total })
    } catch (error) {
      return {
        ...result({ error: error instanceof InputError ? error.message : 'Could not save work.' }),
        isError: true,
      }
    }
  }
  if (write) {
    server.registerTool(
      'log_work',
      {
        description: 'Log completed work in whole minutes, with optional HTTPS PR links and column values.',
        inputSchema: { ...entry, requestId },
      },
      async ({ requestId, ...work }) => save({ op: 'log', requestId, entry: work }),
    )
    server.registerTool(
      'update_work',
      {
        description: 'Replace a work row using its current revision. Include all existing fields to keep.',
        inputSchema: { ...entry, id: z.string(), expectedRevision: z.number().int(), requestId },
      },
      async ({ id, requestId, expectedRevision, ...work }) => {
        const previous = store.read().entries.find((e) => e.id === id)
        return save({
          op: 'update',
          id,
          requestId,
          expectedRevision,
          entry: { ...work, note: previous?.note ?? '' },
        })
      },
    )
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}
