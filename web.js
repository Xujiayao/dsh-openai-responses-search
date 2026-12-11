export const providerId = 'openai-responses-native-search'

// 将原生搜索模式注册到 DSH 的提供方菜单，本地搜索仍可走自动选择。
export function registerSearchMode(web, webPrototype, { skipLocal = () => false, blocked = () => false } = {}) {
  const select = webPrototype.selectSearchProvider
  if (typeof select !== 'function' || !(web.searchProviders instanceof Map)
    || typeof web.config?.searchProvider?.get !== 'function') {
    throw new Error('Expected the DSH 0.2.2-rc.5 web provider registry')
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
      if (skipLocal(llmProvider)) return false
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
