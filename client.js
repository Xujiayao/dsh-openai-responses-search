window.__ModuleLoader__.load({
  id: 'dsh-openai-responses-search',
  factory(require) {
    const { createElement: h, Fragment, useEffect, useLayoutEffect, useState } = require('react')
    const namespace = 'openai-responses-search'
    const labels = {
      en: {
        label: 'Web search', on: 'Web search is on. Click to turn it off.', off: 'Web search is off. Click to turn it on.',
        searching: 'Searching the web', search: 'Web search', open: 'Open page', find: 'Find in page',
        failed: 'Web search failed', stopped: 'Web search interrupted',
        source: '{count} source', sources: '{count} sources', more: 'Show {count} more', less: 'Show fewer sources',
      },
      zh: {
        label: '联网搜索', on: '联网搜索已开启，点击关闭', off: '联网搜索已关闭，点击开启',
        searching: '正在联网搜索', search: '联网搜索', open: '打开网页', find: '页内查找',
        failed: '联网搜索失败', stopped: '联网搜索已中断',
        source: '{count} 个来源', sources: '{count} 个来源', more: '查看其余 {count} 个来源', less: '收起其余来源',
      },
    }
    const css = `
      .openai-responses-search-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
        min-height: 28px;
        padding: 0 8px;
        border: 1px solid currentColor;
        border-radius: 999px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        white-space: nowrap;
        cursor: pointer;
      }
      .openai-responses-search-toggle[aria-pressed='true'] {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-state-business-primary);
      }
      .openai-responses-search-toggle:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
      .openai-responses-search-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
      .openai-responses-search-toggle:disabled { cursor: default; }
      .openai-responses-search-toggle svg { flex: none; }
      @media (max-width: 520px) { .openai-responses-search-toggle span { display: none; } }
    `

    const transcriptKind = 'openai-responses-search-activity'

    function createSearchDefinition() {
      const history = new WeakMap()
      const readMarker = chunk => chunk?.openaiResponsesSearchActivity
      function changes(event) {
        if (event.type === 'assistant/live-chunk') {
          const data = readMarker(event.data.chunk)
          return data ? [data] : []
        }
        if (history.has(event)) return history.get(event)
        const data = []
        for (const record of event.data.stream ?? []) {
          const entry = record.type === 'chunk' ? readMarker(record.chunk) : undefined
          if (entry) data.push(entry)
        }
        history.set(event, data)
        return data
      }
      function match(event) {
        const first = changes(event)[0]
        if (!first) return null
        return event.type === 'assistant/live-chunk'
          ? { id: first.activity, role: 'start', exclusive: true }
          : { id: first.activity, role: 'start' }
      }
      function fold(state, event) {
        const calls = new Map(state?.calls)
        for (const { call } of changes(event)) calls.set(call.id, call)
        const live = event.type === 'assistant/live-chunk'
        if (!live) {
          for (const [id, call] of calls) {
            if (call.status === 'running') calls.set(id, { ...call, status: 'stopped' })
          }
        }
        return { calls, anchorSeq: state?.anchorSeq ?? (live ? event.seq : event.seq - 0.25) }
      }
      return {
        kind: transcriptKind,
        target: 'chat',
        match: { 'assistant/live-chunk': match, 'assistant/message': match, 'assistant/attempt': match },
        start: (_context, match) => fold(undefined, match.event),
        update: (context, match) => fold(context.state, match.event),
        buildViewNode(context) {
          const { state, start } = context
          if (!state?.calls.size || !start) return null
          return {
            key: context.key, id: context.id, kind: transcriptKind, target: 'chat',
            anchorSeq: state.anchorSeq, location: start.location, visibility: 'visible', groupTree: 'process',
            data: [...state.calls.values()],
          }
        },
      }
    }

    const transcriptCss = `
      .openai-search-activity { color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .openai-search-activity details { margin: 2px 0; }
      .openai-search-activity summary, .openai-search-activity-title { display: flex; align-items: center; gap: 6px; min-height: 26px; }
      .openai-search-activity summary { cursor: pointer; border-radius: 6px; list-style: none; }
      .openai-search-activity summary::-webkit-details-marker { display: none; }
      .openai-search-activity summary::after { content: '›'; flex: none; }
      .openai-search-activity details[open] summary::after { transform: rotate(90deg); }
      .openai-search-activity summary:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .openai-search-activity summary:focus-visible, .openai-search-activity a:focus-visible, .openai-search-activity button:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px;
      }
      .openai-search-activity svg { flex: none; }
      .openai-search-activity [data-status='running'] svg { color: var(--dsw-alias-state-business-primary); }
      .openai-search-activity-label { flex: none; font-weight: 500; }
      .openai-search-activity-summary { color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .openai-search-activity-body { margin: 2px 0 6px 20px; overflow-wrap: anywhere; }
      .openai-search-activity-body ul { margin: 0 0 4px; padding-inline-start: 18px; }
      .openai-search-activity-body li { margin: 2px 0; }
      .openai-search-activity-body a, .openai-search-activity-body button { color: var(--dsw-alias-state-business-primary); }
      .openai-search-activity-body button { background: none; border: 0; padding: 0; text-decoration: underline; cursor: pointer; font: inherit; }
    `

    function globe() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, 'aria-hidden': true,
      }, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z' }))
    }

    function safeLink(value) {
      if (typeof value !== 'string') return undefined
      try {
        const url = new URL(value)
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url
      } catch { /* An invalid or absent URL stays plain text. */ }
      return undefined
    }

    function SearchCallRow({ call, t }) {
      const [showAll, setShowAll] = useState(false)
      const target = safeLink(call.target)
      const links = new Map()
      if (target) links.set(target.href, { url: target })
      for (const source of call.sources ?? []) {
        const url = safeLink(source.url)
        if (url) links.set(url.href, { url, title: source.title })
      }
      const sources = [...links.values()]
      const queries = call.queries ?? []
      const label = call.status === 'running' ? 'searching' : call.status === 'failed' ? 'failed'
        : call.status === 'stopped' ? 'stopped' : call.action === 'open_page' ? 'open'
          : call.action === 'find_in_page' ? 'find' : 'search'
      const summary = queries[0] || target?.hostname || (sources.length
        ? t(sources.length === 1 ? 'source' : 'sources', { count: sources.length }) : '')
      const title = [
        globe(), h('span', { className: 'openai-search-activity-label', role: 'status' }, t(label)),
        summary && h('span', { className: 'openai-search-activity-summary', title: summary }, summary),
      ]
      if (!queries.length && !links.size) {
        return h('div', { className: 'openai-search-activity-title', 'data-status': call.status }, ...title)
      }
      return h('details', { 'data-status': call.status }, h('summary', null, ...title),
        h('div', { className: 'openai-search-activity-body' },
          queries.length > 0 && h('ul', null, queries.map(query => h('li', { key: query }, query))),
          sources.length > 0 && h('ul', null, (showAll ? sources : sources.slice(0, 5)).map(({ url, title }) =>
            h('li', { key: url.href }, h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' },
              title || url.hostname, title ? ` · ${url.hostname}` : '')))),
          sources.length > 5 && h('button', { type: 'button', onClick: () => setShowAll(value => !value) },
            showAll ? t('less') : t('more', { count: sources.length - 5 })),
        ),
      )
    }

    function SearchTranscript({ node, t }) {
      return h('div', { className: 'openai-search-activity' }, h('style', null, transcriptCss),
        node.data.map(call => h(SearchCallRow, { key: call.id, call, t })))
    }

    function markedId(id, { generation, enabled }) {
      return `openai-responses-search:${generation}:${enabled ? 'on' : 'off'}:${id}`
    }

    // DSH 0.2.2-rc.5 allocates the opaque RPC ID and echo together. Retain the
    // exact same ID across the pending echo, submission, receipt and log.
    function bindSubmission(session, decisionOf) {
      const begin = session.beginSubmission
      const prompt = session.prompt
      if (typeof begin !== 'function' || typeof prompt !== 'function'
        || typeof session.submissionSettlements?.get !== 'function' || !Array.isArray(session.pendingSubmissions)
        || typeof session.retireFailedSubmission !== 'function') return undefined

      function beginSubmission(input) {
        const decision = decisionOf()
        const handle = begin.call(this, input)
        if (!decision) return handle
        const { requestId: originalId } = handle
        const requestId = markedId(originalId, decision)
        const pending = this.pendingSubmissions
        const index = pending.length - 1
        const settlement = this.submissionSettlements.get(originalId)
        if (pending[index]?.requestId !== originalId || settlement === undefined) {
          handle.abandon()
          throw new Error('Unable to attach the web search choice to this submission')
        }
        this.pendingSubmissions = [...pending.slice(0, index), { ...pending[index], requestId }]
        this.submissionSettlements.delete(originalId)
        this.submissionSettlements.set(requestId, settlement)
        return { requestId, abandon: () => this.retireFailedSubmission(requestId) }
      }

      function promptWithSearch(content, mode, signal, requestId) {
        // Empty continuation uses the prompt RPC directly, without a local echo.
        const decision = requestId === undefined && content.length === 0 ? decisionOf() : undefined
        return prompt.call(this, content, mode, signal,
          decision ? markedId(crypto.randomUUID(), decision) : requestId)
      }

      const previousBegin = Object.getOwnPropertyDescriptor(session, 'beginSubmission')
      const previousPrompt = Object.getOwnPropertyDescriptor(session, 'prompt')
      session.beginSubmission = beginSubmission
      session.prompt = promptWithSearch
      return () => {
        for (const [name, installed, previous] of [
          ['beginSubmission', beginSubmission, previousBegin], ['prompt', promptWithSearch, previousPrompt],
        ]) {
          if (session[name] !== installed) continue
          if (previous) Object.defineProperty(session, name, previous)
          else delete session[name]
        }
      }
    }

    function apply(ctx) {
      const sessions = new Map()
      const bound = new Map()
      const listeners = new Set()
      let generation
      const redraw = () => { for (const update of listeners) update() }
      const configure = (id, status, provider, model) => {
        if (status.generation !== generation) {
          generation = status.generation
          sessions.clear()
        }
        const existing = sessions.get(id)
        sessions.set(id, { ...status, provider, model, enabled: existing?.enabled ?? status.enabled })
        redraw()
      }
      const invalidate = () => { for (const refresh of refreshers) refresh() }
      const refreshers = new Set()
      ctx.effect(() => ctx.locale.register(namespace, labels))
      ctx.effect(() => {
        const off = [
          ctx.on('connection/reset', invalidate),
          ctx.remote.$on('settings/document-updated', invalidate),
          ctx.remote.$on('llm/adapters-updated', invalidate),
        ]
        return () => {
          for (const dispose of off) dispose()
          for (const entry of bound.values()) entry.stop()
          bound.clear()
          sessions.clear()
        }
      })

      function SearchToggle({ sessionId, useSession, useProjection, useInput, useAccess, t }) {
        const subordinate = useSession(snapshot => snapshot.subagent !== null)
        const allowed = useAccess('session/prompt')
        const provider = useProjection('modelSelection', value => value?.next?.provider)
        const model = useProjection('modelSelection', value => value?.next?.model)
        const locked = useInput(input => input.phase !== 'plain' && input.phase !== 'claimed')
        const [supported, setSupported] = useState(false)
        const [, render] = useState(0)
        useLayoutEffect(() => {
          const update = () => render(value => value + 1)
          listeners.add(update)
          return () => { listeners.delete(update) }
        }, [])
        useLayoutEffect(() => {
          const session = ctx.sessions.binding(sessionId)?.session
          if (!session || subordinate || allowed === false) {
            setSupported(false)
            return
          }
          let entry = bound.get(session)
          if (!entry) {
            const stop = bindSubmission(session, () => {
              const status = sessions.get(sessionId)
              const next = session.projections.faceOf('modelSelection').getSnapshot()?.next
              return status?.eligible && status.provider === next?.provider && status.model === next?.model
                ? status : undefined
            })
            if (stop) {
              entry = { stop, mounts: 0 }
              bound.set(session, entry)
            }
          }
          setSupported(entry !== undefined)
          if (!entry) return
          entry.mounts++
          return () => {
            if (--entry.mounts === 0) {
              entry.stop()
              bound.delete(session)
            }
          }
        }, [sessionId, subordinate, allowed])
        useEffect(() => {
          if (!supported || subordinate || allowed === false) return
          let request
          const refresh = () => {
            request?.abort()
            const current = new AbortController()
            request = current
            const args = { request: { sessionId, provider, model } }
            void ctx.connection.rpc.call('/api', 'openaiResponsesSearch/status', { args }, current.signal)
              .then(result => {
                if (!current.signal.aborted && result.ok) configure(sessionId, result.value, provider, model)
              }).catch(() => {})
          }
          refreshers.add(refresh)
          refresh()
          return () => {
            refreshers.delete(refresh)
            request?.abort()
          }
        }, [sessionId, provider, model, supported, subordinate, allowed])

        const status = sessions.get(sessionId)
        if (!supported || subordinate || allowed === false || !status?.eligible
          || status.provider !== provider || status.model !== model) return null
        return h(Fragment, null,
          h('style', null, css),
          h('button', {
            className: 'openai-responses-search-toggle', type: 'button', disabled: locked,
            'aria-label': t('label'), 'aria-pressed': status.enabled, title: t(status.enabled ? 'on' : 'off'),
            onMouseDown: event => event.preventDefault(),
            onClick: () => {
              sessions.set(sessionId, { ...status, enabled: !status.enabled })
              redraw()
            },
          }, globe(), h('span', null, t('label'))),
        )
      }

      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left', id: namespace, order: -10, locale: namespace,
      }, SearchToggle))
      ctx.inject(['uiConversation'], scope => {
        scope.effect(() => scope.uiConversation.events.register(createSearchDefinition()))
        scope.slots.inject('conversation.chat.node', () => scope.slots.register({
          name: 'conversation.chat.node', key: transcriptKind, locale: namespace,
        }, SearchTranscript))
      })
    }

    return { inject: ['slots', 'sessions', 'connection', 'remote', 'locale'], apply, bindSubmission, createSearchDefinition }
  },
})
