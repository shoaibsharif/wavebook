export type Client = { id: string; name: string; rateCents: number; currency: string; projects: string[] }
export type Column = { id: string; label: string; type: 'text' | 'number' | 'url'; archived: boolean }
export type WorkInput = {
  clientId: string
  date: string
  description: string
  minutes: number
  project?: string
  prs?: string[]
  fields?: Record<string, string>
  note?: string
}
export type Entry = Required<WorkInput> & { id: string; revision: number }
export type Report = {
  client: string
  month: string
  version: number
  publishedAt: string
  columns: { id: string; label: string; type: 'text' | 'number' | 'url' | 'prs' | 'hours' }[]
  rows: (string | string[])[][]
  minutes?: number
  prCount?: number
}
export type Publication = {
  id: string
  clientId: string
  billingMinutes: number
  report: Report
  changed: boolean
  active: boolean
}
export type Invoice = {
  id: string
  publicationId: string
  client: string
  month: string
  version: number
  currency: string
  rateCents: number
  minutes: number
  amountCents: number
  status: 'draft' | 'issued'
  number?: string
  issuedAt?: string
  showHours: boolean
  business: string
  details: string
}
export type Workspace = {
  clients: Client[]
  entries: Entry[]
  columns: Column[]
  publications: Publication[]
  invoices: Invoice[]
  revision: number
}
export type Action =
  | { op: 'addClient'; name: string; rateCents: number; currency: string; projects: string[] }
  | { op: 'editClient'; id: string; name: string; rateCents: number; currency: string; projects: string[] }
  | { op: 'log'; entry: WorkInput }
  | { op: 'update'; id: string; expectedRevision: number; entry: WorkInput }
  | { op: 'remove'; id: string; expectedRevision: number }
  | { op: 'addColumn'; label: string; type: Column['type'] }
  | { op: 'editColumn'; id: string; label: string; archived: boolean; position: number }
  | {
      op: 'saveVersion' | 'publish'
      clientId: string
      month: string
      columnIds: string[]
      expectedRevision: number
    }
  | { op: 'link' | 'revoke'; id: string }
  | {
      op: 'draft'
      publicationId: string
      rateCents: number
      showHours: boolean
      business: string
      details: string
      acceptChanges: boolean
    }
  | { op: 'discard' | 'issue'; id: string }
export type Outcome = { id: string; token?: string }
export type Command = Action & { requestId: string }
export type Run = (action: Action) => Promise<Outcome>
