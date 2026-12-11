import { currentSearchObserver } from './activity.js'

export const responsesProtocol = 'openai-responses'
const isLocalSearch = tool => tool?.name === 'web_search'
const isNativeSearch = tool => [
  'web_search', 'web_search_2025_08_26', 'web_search_preview', 'web_search_preview_2025_03_11',
].includes(tool?.type)

function withoutSearchTools(payload) {
  if (payload.tools === undefined) return payload
  return { ...payload, tools: payload.tools.filter(tool => !isNativeSearch(tool)
    && (tool?.type !== 'function' || !isLocalSearch(tool))) }
}

// 从本次请求的工具清单和变更记录中移除同名本地搜索，保留历史调用和结果。
function withoutLocalSearch(context) {
  const messages = context.messages?.map(message => {
    if (message.role !== 'system' || (!message.toolsAdded && !message.toolsRemoved)) return message
    return {
      ...message,
      ...(message.toolsAdded && { toolsAdded: message.toolsAdded.filter(tool => !isLocalSearch(tool)) }),
      ...(message.toolsRemoved && { toolsRemoved: message.toolsRemoved.filter(tool => !isLocalSearch(tool)) }),
    }
  })
  return {
    ...context,
    ...(messages && { messages }),
    ...(context.tools && { tools: context.tools.filter(tool => !isLocalSearch(tool)) }),
  }
}

export function withNativeSearch(payload) {
  const tools = (payload.tools ?? []).filter(tool => !isNativeSearch(tool)
    && (tool?.type !== 'function' || !isLocalSearch(tool)))
  const declared = payload.tools?.find(tool => tool?.type === 'web_search')
  return { ...payload, tools: [...tools, declared ?? { type: 'web_search' }] }
}

// DSH rc.5 的适配器通过模型快照调用 pi-ai。在此接入 SDK 的请求体回调。
export function installPayloadHook(adapterPrototype, selected, enabledForSession = () => true) {
  const original = Object.getOwnPropertyDescriptor(adapterPrototype, 'current')
  if (typeof original?.value !== 'function' || !original.configurable) {
    throw new Error('Expected the DSH 0.2.2-rc.5 pi-ai adapter snapshot method')
  }
  const snapshots = new WeakMap()
  let active = true

  function current() {
    const snapshot = original.value.call(this)
    const cached = snapshots.get(snapshot)
    if (cached) return cached
    const { models } = snapshot
    function streamSimple(model, context, options) {
      if (!active || !selected() || model.api !== responsesProtocol) {
        return models.streamSimple(model, context, options)
      }
      const enabled = enabledForSession(options?.sessionId)
      const observer = enabled ? currentSearchObserver() : undefined
      return models.streamSimple(model, withoutLocalSearch(context), {
        ...options,
        ...(observer && {
          async onProviderStreamEvent(event, requestModel) {
            await options?.onProviderStreamEvent?.(event, requestModel)
            if (requestModel.api === responsesProtocol) observer.event(event)
          },
        }),
        async onPayload(payload, requestModel) {
          // 先应用已有回调，再处理实际发送的 Responses 请求。
          const prepared = (await options?.onPayload?.(payload, requestModel)) ?? payload
          if (requestModel.api !== responsesProtocol) return prepared
          if (!enabled) return withoutSearchTools(prepared)
          const request = withNativeSearch(prepared)
          if (!observer) return request
          const include = Array.isArray(request.include) ? request.include : []
          return { ...request, include: [...new Set([...include, 'web_search_call.action.sources'])] }
        },
      })
    }
    // 代理单个快照的模型集合，原有方法仍绑定到 SDK 集合实例。
    const wrapped = { ...snapshot, models: new Proxy(models, {
      get(target, property) {
        if (property === 'streamSimple') return streamSimple
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }) }
    snapshots.set(snapshot, wrapped)
    return wrapped
  }

  Object.defineProperty(adapterPrototype, 'current', { ...original, value: current })
  return () => {
    // 已缓存的代理在停用后也会把新调用交回原方法。
    active = false
    if (adapterPrototype.current === current) Object.defineProperty(adapterPrototype, 'current', original)
  }
}
