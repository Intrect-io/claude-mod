import type { Block, Body, Message, Source } from './deepseek'

export type PdfReader = (base64: string) => Promise<Block[]>

const CALL_CHARS = 200

const text = (line: string): Block => ({ type: 'text', text: line })

const isDropped = (block: Block): boolean => block.type === 'document' || block.type === 'search_result'
const isResultWithMedia = (block: Block): boolean =>
  block.type === 'tool_result' && Array.isArray(block.content) && block.content.some(part => part.type === 'image' || isDropped(part))

async function documentParts(block: Block, readPdf: PdfReader): Promise<Block[]> {
  const name = `Document${block.title ? ` "${block.title}"` : ''}${block.context ? ` (${block.context})` : ''}`
  const source: Source = typeof block.source === 'object' ? block.source : { type: 'unknown' }
  if (source.type === 'text') return [text(`[${name}]\n${source.data ?? ''}`)]
  if (source.type === 'content') return [text(`[${name}]`), ...(typeof source.content === 'string' ? [text(source.content)] : (source.content ?? []))]
  if (source.type === 'base64' && source.media_type === 'application/pdf') return [text(`[${name}]`), ...(await readPdf(source.data ?? ''))]
  return [text(`[${name}: not shown. This model cannot be sent a document of source ${source.type} ${source.media_type ?? ''}`.trimEnd() + '.]')]
}

function searchResultParts(block: Block): Block[] {
  const found = Array.isArray(block.content) ? block.content : [text(block.content ?? '')]
  return [text(`[Search result "${block.title ?? ''}" from ${typeof block.source === 'string' ? block.source : 'an unnamed source'}]`), ...found]
}

async function readableParts(block: Block, readPdf: PdfReader): Promise<Block[]> {
  if (block.type === 'document') return documentParts(block, readPdf)
  return block.type === 'search_result' ? searchResultParts(block) : [block]
}

function callsById(messages: Message[]): Map<string, string> {
  const calls = new Map<string, string>()
  for (const { content } of messages) {
    if (!Array.isArray(content)) continue
    for (const block of content) if (block.type === 'tool_use' && block.id !== undefined) calls.set(block.id, `${block.name} ${JSON.stringify(block.input)}`.slice(0, CALL_CHARS))
  }
  return calls
}

async function withReadableContent(content: Block[], calls: Map<string, string>, readPdf: PdfReader): Promise<Block[]> {
  const pictures: Block[] = []
  let count = 0
  const out: Block[] = []
  let afterResults = 0
  for (const block of content) {
    if (!isResultWithMedia(block)) out.push(...(await readableParts(block, readPdf)))
    else {
      const parts: Block[] = []
      for (const part of block.content as Block[]) {
        for (const readable of await readableParts(part, readPdf)) {
          if (readable.type !== 'image') {
            parts.push(readable)
            continue
          }
          count++
          parts.push(text(`[Picture ${count}: shown after the tool results]`))
          pictures.push(text(`[Picture ${count}, from ${calls.get(block.tool_use_id ?? '') ?? 'a tool call'}]`), readable)
        }
      }
      out.push({ ...block, content: parts })
    }
    if (block.type === 'tool_result') afterResults = out.length
  }
  return [...out.slice(0, afterResults), ...pictures, ...out.slice(afterResults)]
}

export async function withMediaReadable(body: Body, readPdf: PdfReader): Promise<Body> {
  if (!Array.isArray(body.messages)) return body
  const needs = (message: Message): message is Message & { content: Block[] } => Array.isArray(message.content) && message.content.some(block => isDropped(block) || isResultWithMedia(block))
  if (!body.messages.some(needs)) return body
  const calls = callsById(body.messages)
  const messages: Message[] = []
  for (const message of body.messages) messages.push(needs(message) ? { ...message, content: await withReadableContent(message.content, calls, readPdf) } : message)
  return { ...body, messages }
}
