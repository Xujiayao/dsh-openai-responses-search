import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const streams = new AsyncLocalStorage()
const marker = 'openaiResponsesSearchActivity'
const limit = 40

function text(value, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
  } catch {
    // Providers can omit URLs or return a non-web source label.
  }
  return undefined
}

function addSource(sources, entry) {
  const url = webUrl(entry?.url)
  if (!url) return
  const title = text(entry.title, 300)
  if (sources.has(url) && !title) return
  if (sources.has(url) || sources.size < limit) sources.set(url, title ? { url, title } : { url })
}

function readableStatus(status) {
  if (status === 'completed' || status === 'failed') return status
  if (status === 'incomplete' || status === 'cancelled' || status === 'stopped') return 'stopped'
  return 'running'
}

export function observeSearches(publish) {
  const activity = randomUUID()
  const calls = new Map()
  const order = new Map()
  const identities = new Map()
  const citations = new Map()

  function update(id, index, status, action) {
    const wireId = text(id, 200)
    const validIndex = Number.isSafeInteger(index) && index >= 0 && index < 10000
    const remembered = validIndex ? order.get(index) : undefined
    const positional = !wireId || remembered?.startsWith('output:') ? remembered : undefined
    const key = (identities.get(wireId) ?? positional ?? wireId) || (validIndex ? `output:${index}` : '')
    if (!key || (!calls.has(key) && calls.size >= limit)) return
    if (validIndex) order.set(index, key)
    if (wireId && !identities.has(wireId) && identities.size < limit) identities.set(wireId, key)
    const previous = calls.get(key)
    const next = { id: key, action: previous?.action ?? 'search', status: readableStatus(status) }
    // Item events can add details after a status event has already ended the call.
    if (next.status === 'running' && previous?.status && previous.status !== 'running') next.status = previous.status
    const queries = Array.isArray(action?.queries) ? action.queries.slice(0, 8).map(value => text(value)).filter(Boolean) : []
    const query = text(action?.query ?? action?.pattern)
    if (query) queries.unshift(query)
    if (queries.length) next.queries = [...new Set(queries)].slice(0, 8)
    else if (previous?.queries) next.queries = previous.queries
    if (['search', 'open_page', 'find_in_page'].includes(action?.type)) next.action = action.type
    const target = webUrl(action?.url) ?? previous?.target
    if (target) next.target = target
    const sources = new Map((previous?.sources ?? []).map(entry => [entry.url, entry]))
    for (const entry of Array.isArray(action?.sources) ? action.sources.slice(0, limit) : []) addSource(sources, entry)
    if (sources.size) next.sources = [...sources.values()]
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      calls.set(key, next)
      publish({ activity, call: next })
    }
  }

  function inspectItem(item, outputIndex, defaultStatus) {
    if (item?.type === 'web_search_call') {
      update(item.id, outputIndex, item.status ?? defaultStatus, item.action)
    } else if (item?.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!Array.isArray(part?.annotations)) continue
        for (const annotation of part.annotations.slice(0, limit)) {
          if (annotation?.type === 'url_citation') addSource(citations, annotation)
        }
      }
    }
  }

  return {
    event(event) {
      const type = event?.type
      if (typeof type !== 'string') return
      if (type.startsWith('response.web_search_call.')) {
        update(event.item_id, event.output_index, type.slice('response.web_search_call.'.length), event.action)
      } else if (type === 'response.output_item.added' || type === 'response.output_item.done') {
        inspectItem(event.item, event.output_index, type === 'response.output_item.done' ? 'completed' : undefined)
      } else if (type === 'response.output_text.annotation.added' && event.annotation?.type === 'url_citation') {
        addSource(citations, event.annotation)
      } else if (['response.completed', 'response.incomplete', 'response.failed'].includes(type)) {
        const output = event.response?.output
        const status = type === 'response.completed' ? 'completed' : 'incomplete'
        if (Array.isArray(output)) output.forEach((item, index) => inspectItem(item, index, status))
      }
    },
    settle() {
      for (const [id, call] of calls) {
        if (call.status === 'running') update(id, undefined, 'incomplete')
      }
      // Citations can supply titles for known URLs or add URLs that a relay
      // did not return in action.sources. Keep the real search rows as anchors.
      let latest = [...calls.values()].at(-1)
      if (!latest || !citations.size) return
      const remaining = new Map(citations)
      for (const call of calls.values()) {
        const matched = (call.sources ?? []).map(source => {
          const citation = citations.get(source.url)
          remaining.delete(source.url)
          return citation?.title ? citation : source
        })
        if (matched.length) update(call.id, undefined, call.status, { sources: matched })
      }
      latest = calls.get(latest.id)
      if (remaining.size) update(latest.id, undefined, latest.status, { sources: [...remaining.values()] })
    },
  }
}

export function currentSearchObserver() {
  return streams.getStore()?.observe
}

export function searchActivityChunk(chunk) {
  return chunk?.type === 'block-start' ? chunk[marker] : undefined
}

// The existing raw record carries lossless JSON through the live feed and
// session log. Keep that presentation metadata out of model message assembly.
export function installSearchAssemblyHook(prototype) {
  const push = prototype.push
  function pushWithSearch(chunk) {
    if (searchActivityChunk(chunk) === undefined) return push.call(this, chunk)
  }
  prototype.push = pushWithSearch
  return () => {
    if (prototype.push === pushWithSearch) prototype.push = push
  }
}

export async function* streamSearchActivity(next) {
  let notify
  let result
  let failure
  let failed = false
  let closed = false
  let consumed = false
  const queue = []
  const emit = (activity) => {
    if (closed) return
    queue.push({ type: 'block-start', blockType: 'text', index: 0, [marker]: activity })
    notify?.()
  }
  const observe = observeSearches(emit)
  const owner = { observe }
  const iterator = streams.run(owner, () => next()[Symbol.asyncIterator]())
  function advance() {
    result = undefined
    void streams.run(owner, async () => {
      try {
        result = await iterator.next()
      } catch (error) {
        failed = true
        failure = error
      }
      notify?.()
    })
  }

  try {
    advance()
    while (true) {
      if (!queue.length && !result && !failed) await new Promise(resolve => { notify = resolve })
      notify = undefined
      while (queue.length) yield queue.shift()
      if (failed) throw failure
      if (!result) continue
      if (result.done) {
        consumed = true
        return
      }
      const chunk = result.value
      if (chunk.type === 'finish') {
        observe.settle()
        while (queue.length) yield queue.shift()
      }
      yield chunk
      advance()
    }
  } finally {
    closed = true
    if (!consumed) await iterator.return?.()
  }
}
