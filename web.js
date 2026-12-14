export const providerId = 'openai-responses-native-search'

// 将原生搜索模式注册到 DSH 的提供方菜单，本地搜索仍可走自动选择。
export function registerSearchMode(web, webPrototype, { blocked = () => false } = {}) {
  const select = webPrototype.selectSearchProvider
  if (typeof select !== 'function' || !(web.searchProviders instanceof Map)
    || typeof web.config?.searchProvider?.get !== 'function') {
    throw new Error('Expected the DSH web provider registry and selector')
  }
  const selected = () => (web.config.searchProvider.get() ?? web.searchProviderEnv) === providerId
  function selectAutomatic(llmProvider) {
    // 在副本中移除本选项并清空显式选择，让宿主按原规则挑选提供方。
    const searchProviders = new Map(web.searchProviders)
    searchProviders.delete(providerId)
    return select.call({ searchProviders, config: { searchProvider: { get: () => undefined } } }, llmProvider)
  }
  const dispose = web.registerSearchProvider({
    id: providerId,
    title: 'OpenAI Responses 原生联网搜索',
    description: {
      en: 'Save this selection to allow native web search on OpenAI Responses requests. Other protocols use automatic selection. The provider charges for searches and controls the call limit.',
      zh: '保存此选项后，OpenAI Responses 请求可使用供应商原生联网搜索，其他协议按「自动选择」处理。搜索费用和调用上限由供应商决定。',
    },
    available: selected,
    async ready(llmProvider) {
      let provider
      try {
        provider = selectAutomatic(llmProvider)
      } catch {
        // 和宿主一致，把提供方选择错误留到实际搜索时报告。
        return true
      }
      return await provider.ready?.(llmProvider) ?? true
    },
    search(request, signal) {
      if (blocked()) throw new Error('Web search is off for this message')
      return selectAutomatic(request.llmProvider).search(request, signal)
    },
  })
  return { selected, dispose }
}

// ready() describes provider readiness, which DSH caches separately from message policy.
export function installLocalSearchPolicy(ctx, state, selected, isResponses) {
  const restrictions = new Map()
  let active = true

  function release(agent) {
    const dispose = restrictions.get(agent)
    restrictions.delete(agent)
    return dispose?.()
  }

  function refresh(agent) {
    if (!active || agent === undefined) return
    const hidden = selected() && (!state.enabledFor(agent) || isResponses(agent.model.current()))
    if (hidden) {
      if (!restrictions.has(agent)) {
        restrictions.set(agent, agent.ctx.tools.restrict({ deny: ['web_search'] }))
      }
    } else {
      void release(agent)
    }
  }

  function refreshAll() {
    for (const agent of ctx.agents.list()) refresh(agent)
  }

  // The agent scope owns the restriction; unloading this plugin must also lift it.
  ctx.effect(() => async () => {
    active = false
    await Promise.all([...restrictions.keys()].map(release))
  })
  ctx.on('agent/created', ({ agent }) => refresh(agent))
  ctx.on('agent/disposed', ({ agent }) => { void release(agent) })
  ctx.on('agent/inbox/inserted', state.inserted)
  ctx.on('agent/inbox/claimed', event => {
    state.claimed(event)
    // The loop captures the tool step immediately after claiming the inbox.
    refresh(event.agent)
  })
  ctx.on('subagent/start', info => {
    if (!info.local) return
    state.childStarted(info, ctx.agents)
    refresh(ctx.agents.get(info.id))
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'model/selection' || event.type === 'agent-preset/selected') refresh(ctx.agents.get(session.id))
  })
  ctx.on('llm/adapters-updated', refreshAll)
  ctx.on('settings/document-updated', refreshAll)
  refreshAll()
}
