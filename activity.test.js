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
  ])]), [{ id: 'find', action: 'find_in_page', status: 'completed', queries: ['DSH'] }])
  assert.equal(callsAfter([status('search', 'searching')])[0].status, 'stopped')
  assert.equal(callsAfter([done('search', { type: 'search' }, 'failed')])[0].status, 'failed')
})

test('an unmatched PDF citation stays out of the last search call', () => {
  const report = 'https://example.test/report.pdf'
  const calls = callsAfter([
    done('search', { type: 'search', query: '2024 DSE', sources: [{ url: `${report}#page=15` }] }),
    done('fetch', { type: 'open_page', url: `${report}#page=15` }, 'completed', 1),
    status('bare', 'searching', 2), status('bare', 'completed', 2),
    { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: report, title: 'Report' } },
  ])
  assert.equal(calls[0].sources[0].url, `${report}#page=15`)
  assert.equal(calls[1].target, `${report}#page=15`)
  assert.deepEqual(calls[2], { id: 'bare', action: 'search', status: 'completed' })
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

test('the search stream emits clean live text and settles verified inline citations', async () => {
  const marker = '\uE200cite\uE202turn123search0\uE201'
  const prefix = 'Answer.'
  const url = 'https://example.test/source'
  const message = { id: 'message', type: 'message', content: [] }
  const frames = []
  for await (const chunk of streamSearchActivity(async function* () {
    const observe = currentSearchObserver()
    observe.event({ type: 'response.output_item.added', output_index: 0, item: message })
    yield { type: 'block-start', blockType: 'text', index: 0 }
    yield { type: 'text-delta', text: prefix + marker.slice(0, 5), index: 0 }
    yield { type: 'text-delta', text: marker.slice(5), index: 0 }
    observe.event({ type: 'response.output_item.done', output_index: 0, item: { ...message, content: [{
      type: 'output_text', text: prefix + marker, annotations: [{
        type: 'url_citation', url, start_index: prefix.length, end_index: prefix.length + marker.length,
      }],
    }] } })
    yield { type: 'block-end', index: 0, block: { type: 'text', text: prefix + marker } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })) frames.push(chunk)
  assert.deepEqual(frames.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text), [prefix])
  assert.equal(frames.find(chunk => chunk.type === 'block-end').block.text, `${prefix} [example.test](<${url}>)`)
})

test('chat projects each search as a native tool row at the same position live and after replay', async () => {
  let makeDefinitions
  const window = { __ModuleLoader__: { load: module => {
    makeDefinitions = module.factory(() => ({})).createSearchDefinitions
  } } }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), { window, URL })
  const definitions = makeDefinitions()
  const frames = []
  for await (const frame of streamSearchActivity(async function* () {
    const observer = currentSearchObserver()
    observer.event(status('one', 'searching'))
    observer.event(done('one', { type: 'search', query: 'DSH', sources: [{ url: 'https://example.test/dsh' }] }))
    observer.event(status('two', 'searching', 1))
    observer.event(done('two', { type: 'open_page', url: 'https://example.test/dsh' }, 'completed', 1))
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, 10)) frames.push(frame)
  const live = (chunk, seq) => ({ type: 'assistant/live-chunk', seq, time: 1, data: { chunk, turn: 1, step: 1 } })
  const durable = JSON.parse(JSON.stringify({ type: 'assistant/message', seq: 11, time: 2, data: {
    stream: frames.map(chunk => ({ type: 'chunk', time: 1, chunk })),
  } }))
  function project(definition, event, previous) {
    const match = definition.match[event.type](event)
    const start = { location: { kind: 'step' }, event }
    const context = { id: match.id, key: `${definition.kind}:${match.id}`, current: new Map(previous ? [['chat', previous]] : []) }
    return definition.buildViewNode({ ...context, start, state: definition.start(context, start) })
  }
  assert.equal(definitions[0].match['assistant/live-chunk'](live(frames[0], 10.75)).exclusive, true)
  assert.equal(definitions[1].match['assistant/live-chunk'](live(frames[0], 10.75)), null)
  assert.equal(definitions[0].match['assistant/live-chunk'](live({ type: 'text-delta' }, 10.75)), null)
  const liveSearch = project(definitions[0], live(frames[0], 10.75))
  const liveOpen = project(definitions[1], live(frames[2], 10.875))
  const savedSearch = project(definitions[0], durable, liveSearch)
  const savedOpen = project(definitions[1], durable, liveOpen)
  assert.equal(savedSearch.key, liveSearch.key)
  assert.equal(savedOpen.key, liveOpen.key)
  assert.equal(savedSearch.kind, 'tool-call')
  assert.equal(savedSearch.groupTree, undefined)
  assert.equal(savedSearch.anchorSeq, liveSearch.anchorSeq)
  assert.equal(savedOpen.anchorSeq, liveOpen.anchorSeq)
  assert.equal(project(makeDefinitions()[0], durable).anchorSeq, liveSearch.anchorSeq)
  assert.ok(10 < savedSearch.anchorSeq && savedSearch.anchorSeq < savedOpen.anchorSeq && savedOpen.anchorSeq < 10.5)
  assert.equal(liveSearch.data.root.phase, 'preparing')
  assert.equal(savedSearch.data.root.kind, 'tool-result')
  assert.equal(savedSearch.data.root.call.name, 'web_search')
  assert.equal(savedSearch.data.root.args.text('query'), 'DSH')
  assert.equal(savedSearch.data.root.meta.sources[0].url, 'https://example.test/dsh')
  assert.equal(savedOpen.data.root.call.name, 'web_fetch')
  assert.equal(JSON.parse(savedOpen.data.root.call.argsRaw).url, 'https://example.test/dsh')
  const cancelled = { type: 'assistant/attempt', seq: 11, time: 2, data: { stream: durable.data.stream.slice(0, 1) } }
  const stopped = project(definitions[0], cancelled, liveSearch)
  assert.equal(stopped.key, liveSearch.key)
  assert.equal(stopped.anchorSeq, liveSearch.anchorSeq)
  assert.equal(stopped.data.root.error.code, 'interrupted')

  for (const { chunk } of durable.data.stream) {
    const marker = searchActivityChunk(chunk)
    if (marker) {
      delete marker.position
      delete marker.afterSeq
    }
  }
  const history = makeDefinitions()
  assert.equal(project(history[0], durable).data.root.call.name, 'web_search')
  assert.equal(project(history[1], durable).data.root.call.name, 'web_fetch')
})

test('saved search rows show decoded PDF titles and filter legacy citation spillover', () => {
  let definitions
  const window = { __ModuleLoader__: { load: module => {
    definitions = module.factory(() => ({})).createSearchDefinitions(undefined, () => '未返回查询详情')
  } } }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), { window, URL })
  const target = `https://example.test/archive/${encodeURIComponent('報告')}.pdf#page=15`
  const marker = (position, call) => ({ type: 'chunk', chunk: { type: 'block-start',
    openaiResponsesSearchActivity: { activity: 'fixture', position, call } } })
  const first = { id: 'first', action: 'search', status: 'completed', queries: ['DSE'], sources: [{ url: target }] }
  const last = { id: 'last', action: 'search', status: 'completed' }
  const stream = [marker(0, first), marker(1, last), { type: 'chunk', chunk: { type: 'usage' } },
    marker(1, { ...last, sources: [{ url: target.split('#')[0] }] })]
  const event = { type: 'assistant/message', seq: 11, data: { stream } }
  function project(position) {
    const definition = definitions[position]
    const { id } = definition.match[event.type](event)
    const start = { location: { kind: 'step' }, event }
    const context = { id, key: id, start }
    return definition.buildViewNode({ ...context, state: definition.start(context, start) }).data.root
  }
  const source = project(0).meta.sources[0]
  assert.equal(source.title, '報告.pdf · example.test')
  assert.equal(source.url, target)
  const bare = project(1)
  assert.equal(bare.args.text('description'), '未返回查询详情')
  assert.equal(bare.content.length, 0)
})

test('the native chat builder receives interleaved rows live, at settlement, and after replay', () => {
  let client
  const window = { __ModuleLoader__: { load: module => { client = module.factory(() => ({})) } } }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), { window, URL })
  let nodeStore = new Map()
  const builder = {
    replace({ nodes }) { nodeStore = new Map(nodes.map(node => [node.key, node])) },
    apply({ upserts }) { for (const node of upserts) nodeStore.set(node.key, node) },
    groupInput() {}, publish() {},
  }
  const create = () => builder
  const view = { target: 'chat', create }
  const ordering = client.useOrderedChat({ entries: () => [view], subscribe: () => () => {} })
  assert.equal(ordering.active(), true)
  const chat = view.create()
  const ledger = client.sequenceDefinition()
  const searchDefs = client.createSearchDefinitions(ordering.active)
  const stepData = new Map()
  const location = { kind: 'step', turn: { turn: 1 }, step: { step: 1, data: stepData } }
  const context = { start: { event: { type: 'step/start', data: { turn: 1, step: 1 } }, location } }
  const state = { ...context, state: ledger.start(context, context.start) }
  const blocks = []
  function setLedger(event) {
    state.state = ledger.update(state, { event, location })
    const value = ledger.buildLocationData(state, 'step')
    if (value) stepData.set(value.key, value.value)
    else stepData.clear()
  }
  function assistant(status, finalNode, content = blocks.filter(Boolean)) {
    return { key: 'assistant', id: '1:1', kind: 'assistant-step', visibility: 'visible', location,
      anchorSeq: 10.85, data: { turn: 1, step: 1, status, blocks: content, finalNode } }
  }
  function results() {
    return [...nodeStore.values()].filter(node => node.visibility === 'visible')
      .sort((a, b) => a.anchorSeq - b.anchorSeq)
      .map(node => node.kind === 'tool-call' ? node.data.root.args.text('query') : node.data.blocks.map(block => block.text).join(' '))
  }
  function search(event, index) {
    const definition = searchDefs[index]
    const matched = definition.match[event.type](event)
    const start = { event, location }
    const context = { id: matched.id, key: `search:${index}`, start, current: new Map() }
    return definition.buildViewNode({ ...context, state: definition.start(context, start) })
  }
  const marker = (position, query, status = 'completed') => ({ type: 'block-start', index: 0, blockType: 'text',
    openaiResponsesSearchActivity: { activity: 'request', afterSeq: 10, position, call: { id: query, status, queries: [query] } } })
  const reasoning = { type: 'reasoning-delta', index: 0, text: 'Think A' }
  const first = { type: 'text-delta', index: 1, text: 'First answer' }
  const second = { type: 'text-delta', index: 2, text: 'Second answer' }
  const markerA = marker(0, 'Search A')
  const markerB = marker(1, 'Search B', 'running')
  const stopB = marker(1, 'Search B', 'completed')
  let frame = 0
  const live = chunk => ({ type: 'assistant/live-chunk', seq: 11 - 1 / (++frame + 1), time: 1,
    data: { turn: 1, step: 1, chunk } })
  function appendText(chunk, kind) {
    setLedger(live(chunk))
    blocks[chunk.index] = { kind, text: chunk.text }
    chat.apply({ upserts: [assistant('running')] })
  }
  function appendSearch(chunk, index) {
    const event = live(chunk)
    setLedger(event)
    chat.apply({ upserts: [search(event, index)] })
  }
  appendText(reasoning, 'reasoning')
  appendSearch(markerA, 0)
  appendText(first, 'text')
  appendSearch(markerB, 1)
  assert.deepEqual(results(), ['Think A', 'Search A', 'First answer', 'Search B'])
  assert.equal([...nodeStore.values()].filter(node => node.data.status === 'running').length, 0)
  appendSearch(stopB, 1)
  appendText(second, 'text')
  const expected = ['Think A', 'Search A', 'First answer', 'Search B', 'Second answer']
  assert.deepEqual(results(), expected)

  const packed = (chunk, type) => ({ type, index: chunk.index, texts: [chunk.text] })
  const raw = chunk => ({ type: 'chunk', chunk })
  const durable = { type: 'assistant/message', seq: 11, time: 2, data: { turn: 1, step: 1, stream: [
    packed(reasoning, 'reasoning-chunks'), raw(markerA), packed(first, 'text-chunks'), raw(markerB), raw(stopB), packed(second, 'text-chunks'),
  ] } }
  const finalNode = { seq: 11, blocks }
  const settled = assistant('settled', finalNode)
  setLedger(durable)
  chat.apply({ upserts: [settled, search(durable, 0), search(durable, 1)] })
  assert.deepEqual(results(), expected)
  assert.equal([...nodeStore.values()].filter(node => node.data.finalNode === finalNode).length, 1)
  assert.equal([...nodeStore.values()].find(node => node.data.finalNode === finalNode).anchorSeq, 11)
  view.create().replace({ nodes: [settled, search(durable, 0), search(durable, 1)] })
  assert.deepEqual(results(), expected)

  const inlineLink = ' [example.test](<https://example.test/source>)'
  const sharedBlock = { kind: 'text', text: first.text + inlineLink + second.text }
  const merged = { ...durable, data: { ...durable.data, stream: [
    ...durable.data.stream.slice(0, -1), packed({ ...second, index: first.index }, 'text-chunks'),
    raw({ type: 'block-end', index: first.index, block: { type: 'text', text: sharedBlock.text },
      openaiResponsesCitationInsertions: [{ at: first.text.length, length: inlineLink.length }] }),
  ] } }
  setLedger(merged)
  const shared = assistant('settled', finalNode, [blocks[0], sharedBlock])
  view.create().replace({ nodes: [shared, search(merged, 0), search(merged, 1)] })
  assert.deepEqual(results(), ['Think A', 'Search A', first.text + inlineLink, 'Search B', second.text])

  setLedger({ type: 'llm/retry', seq: 12, data: { turn: 1, step: 1 } })
  chat.apply({ upserts: [assistant('running', undefined, [])] })
  assert.ok([...nodeStore.values()].filter(node => node.kind === 'assistant-step' && node.key !== 'assistant')
    .every(node => node.visibility === 'hidden' && node.data.finalNode === undefined))
  ordering.dispose()
  assert.equal(view.create, create)
})
