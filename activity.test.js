import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  currentSearchObserver, installSearchAssemblyHook, observeSearches, searchActivityChunk, streamSearchActivity,
} from './activity.js'
import { installPayloadHook } from './responses.js'

function status(id, state, outputIndex = 0) {
  return { type: `response.web_search_call.${state}`, item_id: id, output_index: outputIndex }
}

function done(id, action, state = 'completed', outputIndex = 0) {
  return { type: 'response.output_item.done', output_index: outputIndex, item: {
    type: 'web_search_call', id, status: state, action,
  } }
}

function callsAfter(events) {
  const calls = new Map()
  const observer = observeSearches(({ call }) => calls.set(call.id, call))
  for (const event of events) observer.event(event)
  observer.settle()
  return [...calls.values()]
}

test('search activity merges streaming status, actions, sources and citation titles', () => {
  const calls = callsAfter([
    status('search-1', 'searching'), status('search-1', 'completed'),
    done('search-1', {
      type: 'search', query: 'DSH releases', queries: ['DSH releases', 'release notes'],
      sources: [{ url: 'https://example.test/dsh' }, { url: 'javascript:alert(0)' }],
    }),
    done('search-2', { type: 'open_page', url: 'https://example.test/other' }, 'completed', 1),
    { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: 'https://example.test/dsh', title: 'DSH releases' } },
  ])
  assert.deepEqual(calls, [
    { id: 'search-1', action: 'search', status: 'completed', queries: ['DSH releases', 'release notes'], sources: [{ url: 'https://example.test/dsh', title: 'DSH releases' }] },
    { id: 'search-2', action: 'open_page', status: 'completed', target: 'https://example.test/other' },
  ])
})

test('terminal-only search calls are recognized and only real search calls create rows', () => {
  const citation = { type: 'output_text', text: 'Fixture', annotations: [{
    type: 'url_citation', url: 'https://example.test', title: 'Fixture',
  }] }
  const message = { type: 'message', content: [citation] }
  const complete = output => ({ type: 'response.completed', response: { output } })
  assert.deepEqual(callsAfter([complete([message])]), [])
  assert.deepEqual(callsAfter([complete([
    { type: 'web_search_call', id: 'find', action: { type: 'find_in_page', pattern: 'DSH' } }, message,
  ])]), [{ id: 'find', action: 'find_in_page', status: 'completed', queries: ['DSH'], sources: [{ url: 'https://example.test/', title: 'Fixture' }] }])
  assert.equal(callsAfter([status('search', 'searching')])[0].status, 'stopped')
  assert.equal(callsAfter([done('search', { type: 'search' }, 'failed')])[0].status, 'failed')
})

test('activity is available before text and never enters assembled model content', { timeout: 3000 }, async () => {
  class Assembler {
    chunks = []
    push(chunk) { this.chunks.push(chunk) }
  }
  const unbind = installSearchAssemblyHook(Assembler.prototype)
  const assembler = new Assembler()
  const { promise, resolve } = Promise.withResolvers()
  const normal = { type: 'block-end', index: 0, block: { type: 'text', text: 'Answer' } }
  const terminal = { type: 'finish', reason: { kind: 'stop' } }
  const reader = streamSearchActivity(async function* () {
    const observer = currentSearchObserver()
    observer.event(status('search', 'searching'))
    await promise
    observer.event(done('search', { type: 'search', query: 'DSH' }))
    yield normal
    yield terminal
  })
  const first = (await reader.next()).value
  assert.equal(searchActivityChunk(first).call.status, 'running')
  assembler.push(first)
  resolve()
  const rest = []
  for await (const chunk of reader) {
    rest.push(chunk)
    assembler.push(chunk)
  }
  assert.equal(searchActivityChunk(rest[0]).call.status, 'completed')
  assert.deepEqual(assembler.chunks, [normal, terminal])
  unbind()
  assert.equal(new Assembler().chunks.length, 0)
})

test('the Responses hook requests sources and passes raw provider events through', async () => {
  const seen = []
  const snapshot = { models: {
    async *streamSimple(model, _context, options) {
      const payload = await options.onPayload({}, model)
      assert.deepEqual(payload.include, ['reasoning.encrypted_content', 'web_search_call.action.sources'])
      await options.onProviderStreamEvent(status('call', 'searching'), model)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  } }
  class Adapter { current() { return snapshot } }
  const dispose = installPayloadHook(Adapter.prototype, () => true)
  const client = new Adapter().current().models
  const chunks = []
  for await (const chunk of streamSearchActivity(() => client.streamSimple({ api: 'openai-responses' }, { messages: [] }, {
    onPayload: payload => ({ ...payload, include: ['reasoning.encrypted_content'] }),
    onProviderStreamEvent: event => seen.push(event.type),
  }))) chunks.push(chunk)
  assert.deepEqual(seen, ['response.web_search_call.searching'])
  assert.deepEqual(chunks.map(chunk => searchActivityChunk(chunk)?.call.status ?? chunk.type), ['running', 'stopped', 'finish'])
  dispose()
})

test('chat replaces the live search with the same node rebuilt from saved history', async () => {
  let definition
  const window = { __ModuleLoader__: { load: module => { definition = module.factory(() => ({})).createSearchDefinition() } } }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), { window })
  const frames = []
  for await (const frame of streamSearchActivity(async function* () {
    currentSearchObserver().event(status('one', 'searching'))
    currentSearchObserver().event(done('one', { type: 'search', query: 'DSH' }))
    yield { type: 'finish', reason: { kind: 'stop' } }
  })) frames.push(frame)
  const live = { type: 'assistant/live-chunk', seq: 10.25, data: { chunk: frames[0] } }
  const durable = JSON.parse(JSON.stringify({ type: 'assistant/message', seq: 11, data: {
    stream: frames.map(chunk => ({ type: 'chunk', time: 1, chunk })),
  } }))
  const liveMatch = definition.match[live.type](live)
  const durableMatch = definition.match[durable.type](durable)
  assert.equal(liveMatch.exclusive, true)
  assert.equal(durableMatch.exclusive, undefined)
  assert.equal(liveMatch.id, durableMatch.id)
  const start = { location: { kind: 'step' }, event: durable }
  const state = definition.start({}, start)
  const node = definition.buildViewNode({ key: 'fixture', id: durableMatch.id, start, state })
  assert.equal(node.data.length, 1)
  assert.equal(node.data[0].status, 'completed')
  assert.equal(node.data[0].queries[0], 'DSH')
  assert.equal(node.groupTree, 'process')
  assert.equal(node.anchorSeq < durable.seq, true)
  const cancelled = { type: 'assistant/attempt', seq: 12, data: { stream: durable.data.stream.slice(0, 1) } }
  assert.equal(definition.match[cancelled.type](cancelled).id, liveMatch.id)
  const stopped = definition.start({}, { location: { kind: 'step' }, event: cancelled })
  assert.equal(stopped.calls.get('one').status, 'stopped')
  assert.equal(definition.match['assistant/live-chunk']({ data: { chunk: { type: 'text-delta' } }, type: 'assistant/live-chunk' }), null)
})
