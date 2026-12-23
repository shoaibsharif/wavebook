import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { InputError, type Store } from './store'
import type { Command } from '../lib/types'
const entry = {
  clientId: z.string().nullable(),
  projectId: z.string().nullable().optional(),
  serviceId: z.string().nullable().optional(),
  date: z.iso.date(),
  note: z.string().optional(),
  minutes: z.int().nonnegative().nullable(),
  billable: z.boolean().optional(),
}
const requestId = z.string().min(8).max(100).describe('Unique ID for this edit. Reuse it on retries only.')
const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
export async function tools(request: Request, store: Store, write: boolean) {
  const server = new McpServer({ name: 'wavebook', version: '1.0.0' })
  server.registerTool(
    'list_clients',
    { description: 'List client IDs, names and projects.', inputSchema: {} },
    async () => {
      const { clients, projects, services } = store.read()
      return result({
        clients: clients.map(({ id, name }) => ({ id, name })),
        projects: projects.map(({ id, name, clientId }) => ({ id, name, clientId })),
        services: services.map(({ id, name }) => ({ id, name })),
      })
    },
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
        .map(({ note: _note, invoiceId: _invoiceId, ...work }) => work)
      return result({ entries, minutes: entries.reduce((s, e) => s + (e.minutes ?? 0), 0) })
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
            .reduce((sum, e) => sum + (e.minutes ?? 0), 0)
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
        description: 'Log time in whole minutes or leave minutes blank.',
        inputSchema: { ...entry, requestId },
      },
      async ({ requestId, ...work }) => save({ op: 'logTime', requestId, entry: work }),
    )
    server.registerTool(
      'update_work',
      {
        description: 'Update an unbilled time entry using its current revision.',
        inputSchema: { ...entry, id: z.string(), expectedRevision: z.number().int(), requestId },
      },
      async ({ id, requestId, expectedRevision, ...work }) =>
        save({ op: 'updateTime', id, requestId, expectedRevision, entry: work }),
    )
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}
