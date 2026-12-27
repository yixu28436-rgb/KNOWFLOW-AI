/**
 * Local OpenAI-compatible stub server for integration tests. The API talks to
 * it through the real @knowflow/ai-core provider adapters (chat + embeddings),
 * so tests exercise real prompt building, JSON validation, retries, citation
 * verification and DB persistence — only the model weights are simulated.
 * Never used at runtime.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

export type StubChatRequest = {
  model?: string
  messages?: { role?: string; content?: unknown }[]
  max_tokens?: number
  temperature?: number
  response_format?: unknown
}

export type ChatReply = { status: number; content: string }

export class AiStub {
  readonly chatCalls: StubChatRequest[] = []
  readonly embedCalls: { model?: string; input: string[] }[] = []
  private chatResponder: (request: StubChatRequest) => string | ChatReply = () => '{}'
  private embedder: (text: string) => number[] = defaultEmbedder
  private server: Server | null = null
  private port = 0

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  setChatResponder(responder: (request: StubChatRequest) => string | ChatReply): void {
    this.chatResponder = responder
  }

  setEmbedder(embedder: (text: string) => number[]): void {
    this.embedder = embedder
  }

  reset(): void {
    this.chatCalls.length = 0
    this.embedCalls.length = 0
  }

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'stub failure', type: 'server_error' } }))
      })
    })
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject)
      this.server?.listen(0, '127.0.0.1', () => {
        const address = this.server?.address()
        if (address && typeof address === 'object') this.port = address.port
        resolve()
      })
    })
    return this
  }

  async close(): Promise<void> {
    if (!this.server) return
    const server = this.server
    this.server = null
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }

  private async readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer))
    return Buffer.concat(chunks).toString('utf8')
  }

  private sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const raw = await this.readBody(request)
    let body: Record<string, unknown> = {}
    if (raw.trim()) {
      try {
        body = JSON.parse(raw) as Record<string, unknown>
      } catch {
        this.sendJson(response, 400, { error: { message: 'invalid json', type: 'invalid_request_error' } })
        return
      }
    }
    const path = (request.url ?? '').split('?')[0]
    if (request.method === 'POST' && path === '/v1/chat/completions') {
      const chatRequest = body as StubChatRequest
      this.chatCalls.push(chatRequest)
      const reply = this.chatResponder(chatRequest)
      const normalized: ChatReply = typeof reply === 'string' ? { status: 200, content: reply } : reply
      if (normalized.status !== 200) {
        this.sendJson(response, normalized.status, {
          error: { message: normalized.content || 'stub error', type: 'server_error' },
        })
        return
      }
      this.sendJson(response, 200, {
        id: 'chatcmpl-stub',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: typeof body.model === 'string' ? body.model : 'stub-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: normalized.content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      })
      return
    }
    if (request.method === 'POST' && path === '/v1/embeddings') {
      const inputRaw = body.input
      const input = Array.isArray(inputRaw) ? inputRaw.map((item) => String(item)) : [String(inputRaw ?? '')]
      this.embedCalls.push({ model: typeof body.model === 'string' ? body.model : 'stub-embed', input })
      const data = input.map((text, index) => ({ object: 'embedding', embedding: this.embedder(text), index }))
      this.sendJson(response, 200, {
        object: 'list',
        data,
        model: typeof body.model === 'string' ? body.model : 'stub-embed',
        usage: { prompt_tokens: 4, total_tokens: 4 },
      })
      return
    }
    this.sendJson(response, 404, { error: { message: 'not found', type: 'invalid_request_error' } })
  }
}

/**
 * Deterministic 4-dim test embeddings: texts cluster by topic keywords
 * (finance/ETF, quantum, xyzzy) so semantic search and RAG thresholds are
 * exercised with real pgvector cosine math.
 */
export function defaultEmbedder(text: string): number[] {
  const lower = text.toLowerCase()
  if (lower.includes('xyzzy')) return [0, 0, 1, 0]
  if (lower.includes('quantum') || lower.includes('qubit')) return [0, 1, 0, 0]
  if (
    lower.includes('etf') ||
    lower.includes('diversification') ||
    lower.includes('asset allocation') ||
    lower.includes('long-term returns') ||
    lower.includes('finance')
  ) {
    return [1, 0, 0, 0]
  }
  return [0.25, 0.25, 0.25, 0.25]
}
