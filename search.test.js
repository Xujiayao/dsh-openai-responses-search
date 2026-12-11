import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { installPayloadHook } from './responses.js'
import { createSearchState } from './state.js'
import { registerSearchMode } from './web.js'

function userMessage(generation, enabled, kind = 'user') {
  const status = enabled ? 'on' : 'off'
  return { source: { kind, rpcId: `openai-responses-search:${generation}:${status}:${randomUUID()}` } }
}

test('queued choices stay with their messages, new steering updates the active choice', () => {
  const state = createSearchState()
  const agent = { id: 'main' }
  const first = userMessage(state.generation, false)
  const next = userMessage(state.generation, true)
  assert.equal(state.draftEnabled(agent.id), true)
  state.inserted({ agent, message: first })
  assert.equal(state.draftEnabled(agent.id), false)
  state.claimed({ agent, message: first })
  state.inserted({ agent, message: next })
  assert.equal(state.draftEnabled(agent.id), true)
  assert.equal(state.enabledFor(agent), false)
  // Re-inserting an older queue item because it was moved/edited is not a new submission.
  state.inserted({ agent, message: first })
  assert.equal(state.draftEnabled(agent.id), true)
  state.claimed({ agent, message: next })
  assert.equal(state.enabledFor(agent), true)
  state.claimed({ agent, message: { source: { kind: 'subagent' } } })
  assert.equal(state.enabledFor(agent), true)
  state.claimed({ agent, message: userMessage(state.generation, false, 'retry') })
  assert.equal(state.enabledFor(agent), false)
})

test('child start inherits the immediate parent’s active value and later steering stays local', () => {
  const state = createSearchState()
  const parent = { id: 'root' }
  const records = new Map([[parent.id, parent]])
  const createChild = (id, parentSessionId = parent.id) => {
    const child = { id }
    records.set(id, child)
    state.childStarted({ local: true, id, parentSessionId }, records)
    return child
  }
  state.claimed({ agent: parent, message: userMessage(state.generation, false) })
  state.inserted({ agent: parent, message: userMessage(state.generation, true) })
  const beforeSteer = createChild('before-steer')
  assert.equal(state.enabledFor(beforeSteer), false)
  state.claimed({ agent: parent, message: userMessage(state.generation, true) })
  const afterSteer = createChild('after-steer')
  assert.equal(state.enabledFor(afterSteer), true)
  assert.equal(state.enabledFor(beforeSteer), false)
  assert.equal(state.enabledFor(createChild('child-of-child', beforeSteer.id)), false)
  state.claimed({ agent: beforeSteer, message: userMessage(state.generation, true) })
  assert.equal(state.enabledFor(beforeSteer), false)
  assert.equal(state.enabledFor(createChild(beforeSteer.id)), false)
})

test('restart resets draft defaults while a queued message keeps its submitted decision', () => {
  const before = createSearchState()
  const after = createSearchState()
  const agent = { id: 'main' }
  const queued = userMessage(before.generation, false)
  after.inserted({ agent, message: queued })
  assert.equal(after.draftEnabled(agent.id), true)
  after.claimed({ agent, message: queued })
  assert.equal(after.enabledFor(agent), false)
})

test('the Responses request emits one native declaration when on and no searches when off', async () => {
  const snapshot = { models: {
    async streamSimple(model, context, options) {
      return { context, payload: await options.onPayload({ tools: [], include: ['reasoning.encrypted_content'] }, model) }
    },
  } }
  class Adapter { current() { return snapshot } }
  let selected = true
  let enabled = true
  const unbind = installPayloadHook(Adapter.prototype, () => selected, () => enabled)
  const client = new Adapter().current().models
  const localSearch = { name: 'web_search' }
  const webFetch = { name: 'web_fetch' }
  const previousCall = { role: 'assistant', content: [{ type: 'toolCall', name: 'web_search' }] }
  const context = {
    tools: [localSearch, webFetch],
    messages: [{ role: 'system', toolsAdded: [localSearch, webFetch] }, previousCall],
  }
  const options = { sessionId: 'main', onPayload: payload => ({ ...payload, tools: [
    { type: 'function', name: 'web_search' }, { type: 'function', name: 'web_fetch' },
    { type: 'web_search_preview' }, { type: 'web_search_2025_08_26' },
  ] }) }
  const responses = { api: 'openai-responses' }
  const on = await client.streamSimple(responses, context, options)
  assert.deepEqual(on.context.tools, [webFetch])
  assert.deepEqual(on.context.messages[0].toolsAdded, [webFetch])
  assert.equal(on.context.messages[1], previousCall)
  assert.deepEqual(on.payload, {
    tools: [{ type: 'function', name: 'web_fetch' }, { type: 'web_search' }], include: ['reasoning.encrypted_content'],
  })
  enabled = false
  const off = await client.streamSimple(responses, context, options)
  assert.deepEqual(off.payload.tools, [{ type: 'function', name: 'web_fetch' }])
  for (const model of [{ api: 'anthropic-messages' }, { api: 'openai-codex-responses' }]) {
    assert.equal((await client.streamSimple(model, context, options)).context, context)
  }
  selected = false
  assert.equal((await client.streamSimple(responses, context, options)).context, context)
  unbind()
  assert.equal(new Adapter().current(), snapshot)
  assert.equal((await client.streamSimple(responses, context, options)).context, context)
})

test('DSH search readiness suppresses the tool, with automatic selection for other calls', async () => {
  const fallback = { ready: async () => true, search: request => request.query }
  class Web {
    searchProviders = new Map([['automatic', fallback]])
    config = { searchProvider: { get: () => 'openai-responses-native-search' } }
    selectSearchProvider() { return this.searchProviders.get('automatic') }
    registerSearchProvider(provider) {
      this.searchProviders.set(provider.id, provider)
      return () => this.searchProviders.delete(provider.id)
    }
  }
  let off = false
  const web = new Web()
  const mode = registerSearchMode(web, Web.prototype, {
    skipLocal: route => off || route === 'responses', blocked: () => off,
  })
  const provider = web.searchProviders.get('openai-responses-native-search')
  assert.equal(await provider.ready('responses'), false)
  assert.equal(await provider.ready('other'), true)
  assert.equal(provider.search({ query: 'example' }), 'example')
  off = true
  assert.equal(await provider.ready('other'), false)
  assert.throws(() => provider.search({ query: 'example' }), /search is off/i)
  mode.dispose()
  assert.equal(web.searchProviders.has(provider.id), false)
})

test('the browser sends the same choice and ID it assigned to the optimistic echo', async () => {
  let bindSubmission
  const window = { __ModuleLoader__: { load: module => { ({ bindSubmission } = module.factory(() => ({}))) } } }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), { window, crypto: { randomUUID } })
  class Session {
    pendingSubmissions = []
    submissionSettlements = new Map()
    sent = []
    retired = []
    beginSubmission() {
      const requestId = randomUUID()
      this.pendingSubmissions.push({ requestId })
      this.submissionSettlements.set(requestId, { accepted: false })
      return { requestId, abandon: () => this.retireFailedSubmission(requestId) }
    }
    retireFailedSubmission(id) {
      this.retired.push(id)
      this.submissionSettlements.delete(id)
    }
    async prompt(content, mode, signal, id) { this.sent.push(id) }
  }
  const session = new Session()
  const state = createSearchState()
  let enabled = false
  const remove = bindSubmission(session, () => ({ generation: state.generation, enabled }))
  const first = session.beginSubmission({ mode: 'queue' })
  enabled = true
  await session.prompt([{ type: 'text', text: 'queued' }], 'queue', undefined, first.requestId)
  assert.equal(session.pendingSubmissions[0].requestId, session.sent[0])
  assert.equal(session.submissionSettlements.has(session.sent[0]), true)
  assert.match(session.sent[0], /:off:/)
  const second = session.beginSubmission({ mode: 'steer' })
  second.abandon()
  assert.equal(session.retired[0], second.requestId)
  assert.match(second.requestId, /:on:/)
  await session.prompt([], 'queue')
  assert.match(session.sent[1], /:on:/)
  remove()
  assert.equal(Object.hasOwn(session, 'beginSubmission'), false)
  assert.equal(Object.hasOwn(session, 'prompt'), false)
})
