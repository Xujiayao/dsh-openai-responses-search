import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installSearchAssemblyHook, streamSearchActivity } from './activity.js'
import { installPayloadHook, responsesProtocol } from './responses.js'
import { createSearchState } from './state.js'
import { registerSearchMode } from './web.js'

// 从 DSH 安装目录导入宿主正在使用的模块，确保扩展挂在同一个适配器上。
const desktop = process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh')
const installDir = [process.env.DSH_INSTALL_DIR, desktop].find(dir => dir && existsSync(join(dir, 'package.json')))
if (!installDir) throw new Error('Cannot locate the running DSH installation')
const hostRequire = createRequire(join(installDir, 'package.json'))
const hostImport = name => import(pathToFileURL(hostRequire.resolve(name)).href)
const [{ PiAiAdapter }, { WebRuntime }, { Remote, TypertRemoteService }, { BlockAssembler }] = await Promise.all([
  hostImport('@deepseek-ai/dsh-llm-pi-ai'),
  hostImport('@deepseek-ai/dsh-web'),
  hostImport('@deepseek-ai/dsh-typert-protocol'),
  hostImport('@deepseek-ai/dsh-llm'),
])

export const name = 'openai-responses-search'
export const inject = ['agents', 'llm', 'web']

export function registerStatus(ctx, status) {
  const initializers = []
  class SearchStatus extends TypertRemoteService {
    constructor(scope) {
      super(scope, 'openaiResponsesSearch')
      for (const initialize of initializers) initialize.call(this)
    }

    status(request) {
      return status(request)
    }
  }
  Remote({ resources: { session: request => request?.sessionId } })(SearchStatus.prototype.status, {
    kind: 'method', name: 'status', addInitializer: initialize => initializers.push(initialize),
  })
  return ctx.plugin(SearchStatus)
}

export function apply(ctx) {
  const state = createSearchState()
  const initiator = () => ctx.agents.currentInitiator()
  const isResponses = selection => {
    if (!selection) return false
    const { provider, model } = selection
    const adapter = ctx.llm.adapters.get(provider)?.adapter
    return adapter instanceof PiAiAdapter
      && adapter.current().models.getModel(provider, model)?.api === responsesProtocol
  }
  const mode = registerSearchMode(ctx.web, WebRuntime.prototype, {
    skipLocal(llmProvider) {
      const agent = initiator()
      const selection = agent?.model.current()
      return !state.enabledFor(agent) || (selection?.provider === llmProvider && isResponses(selection))
    },
    blocked: () => !state.enabledFor(initiator()),
  })
  ctx.effect(() => mode.dispose)
  ctx.effect(() => installPayloadHook(PiAiAdapter.prototype, mode.selected, id =>
    state.enabledFor(id === undefined ? initiator() : ctx.agents.get(id))))
  ctx.effect(() => installSearchAssemblyHook(BlockAssembler.prototype))
  ctx.on('llm/stream', (options, next) => {
    if (options.sessionId === undefined || options.purpose !== undefined || !mode.selected()) return next()
    const agent = ctx.agents.get(options.sessionId)
    if (!state.enabledFor(agent) || !isResponses(options)) return next()
    return streamSearchActivity(next, agent ? agent.session.seq - 1 : undefined)
  })
  ctx.on('agent/inbox/inserted', state.inserted)
  ctx.on('agent/inbox/claimed', state.claimed)
  ctx.on('subagent/start', (info) => state.childStarted(info, ctx.agents))

  registerStatus(ctx, request => {
    const { sessionId, provider, model } = request ?? {}
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('Missing session ID')
    const selection = typeof provider === 'string' && typeof model === 'string'
      ? { provider, model }
      : ctx.agents.get(sessionId)?.model.current()
    return {
      generation: state.generation,
      eligible: mode.selected() && isResponses(selection),
      enabled: state.draftEnabled(sessionId),
    }
  })
}
