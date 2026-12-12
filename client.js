window.__ModuleLoader__.load({
  id: 'dsh-openai-responses-search',
  factory(require) {
    const { createElement: h, Fragment, useEffect, useLayoutEffect, useState } = require('react')
    const namespace = 'openai-responses-search'
    const labels = {
      en: {
        label: 'Web search', on: 'Web search is on. Click to turn it off.', off: 'Web search is off. Click to turn it on.',
        noDetails: 'No details returned',
      },
      zh: {
        label: '联网搜索', on: '联网搜索已开启，点击关闭', off: '联网搜索已关闭，点击开启',
        noDetails: '未返回查询详情',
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

    function globe() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, 'aria-hidden': true,
      }, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z' }))
    }

    const maxSearchCalls = 40 // Matches the observer's per-attempt limit.
    const readMarker = chunk => chunk?.openaiResponsesSearchActivity

    function safeLink(value) {
      if (typeof value !== 'string') return undefined
      try {
        const url = new URL(value)
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
      } catch { /* The provider can omit or return an invalid URL. */ }
      return undefined
    }

    function sourceLabel(href) {
      const { hostname, pathname } = new URL(href)
      if (pathname === '/') return undefined
      let path = pathname
      try { path = decodeURIComponent(pathname) } catch { /* Keep an invalid escape readable as entered. */ }
      path = path.replace(/[\p{Cc}\p{Cf}]/gu, '')
      const file = path.split('/').at(-1)
      const label = /\.pdf$/i.test(file) ? `${file} · ${hostname}` : `${hostname}${path}`
      const chars = [...label]
      return chars.length > 100 ? `${chars.slice(0, 99).join('')}…` : label
    }

    // The host Tool row reads its argument view even for an already settled call.
    function toolArguments(fields) {
      const text = key => typeof fields[key] === 'string' ? fields[key] : undefined
      const has = key => Object.hasOwn(fields, key)
      return {
        isSealed: true, closed: () => true, has, complete: has, value: key => fields[key], text,
        textPrefix: (key, length) => text(key)?.slice(0, length),
        stringExceeds: (key, length) => (text(key)?.length ?? 0) > length,
      }
    }

    function toolBlock(state, event, noDetails) {
      const { call, callId, time } = state
      const target = safeLink(call.target)
      const queries = call.queries ?? []
      const name = call.action === 'open_page' ? 'web_fetch' : 'web_search'
      const fields = {}
      if (queries.length) fields.queries = queries
      if (target) fields.url = target
      // The group summary reads the singular query field.
      const description = !queries.length && !target && call.status !== 'running' ? noDetails() : undefined
      const args = toolArguments({ ...fields, query: queries[0], description })
      const argsRaw = JSON.stringify(fields)
      const base = { callId, name, args, time, subCalls: [] }
      if (call.status === 'running') {
        const { turn, step } = event.data
        return target || queries.length
          ? { ...base, phase: 'start', argsRaw, turn, step }
          : { ...base, phase: 'preparing', turn, step }
      }
      const sources = new Map()
      if (target && name === 'web_search') sources.set(target, { url: target, title: sourceLabel(target) })
      for (const source of call.sources ?? []) {
        const url = safeLink(source.url)
        if (url) sources.set(url, { url, title: source.title || sourceLabel(url) })
      }
      const stopped = call.status === 'stopped'
      const isError = call.status === 'failed' || stopped
      const hasWebCard = !isError && name === 'web_search' && queries.length > 0
      const sourceList = [...sources.values()]
      return {
        ...base, kind: 'tool-result', seq: event.seq, call: { name, argsRaw }, callTime: time, isError,
        ...(stopped ? { error: { name: 'Interrupted', code: 'interrupted' } } : {}),
        // DSH's fetch card requires a recorded HTTP status. OpenAI doesn't send one.
        meta: hasWebCard ? { sources: sourceList, truncated: false } : undefined,
        content: hasWebCard ? [] : sourceList.map(({ url, title }) => ({
          type: 'text', text: title && title !== sourceLabel(url) ? `${title}\n${url}` : url,
        })),
      }
    }

    const sequenceKind = 'openai-responses-search-sequence'

    function streamBase(afterSeq, event) {
      if (Number.isSafeInteger(afterSeq) && afterSeq < event.seq) return afterSeq
      return event.type === 'assistant/live-chunk' ? Math.floor(event.seq) : event.seq - 1
    }

    function streamAnchor(base, section, withinSection) {
      return base + 0.5 + (section + withinSection) / (2 * (maxSearchCalls + 1))
    }

    function emptySequence() {
      return { calls: new Set(), blocks: new Map(), revision: 0, base: undefined, durable: false }
    }

    function addSequenceChunk(state, chunk, event) {
      const marker = readMarker(chunk)
      if (marker) {
        if (!state.calls.has(marker.call.id)) {
          state.calls.add(marker.call.id)
          state.base ??= streamBase(marker.afterSeq, event)
          state.revision++
        }
        return
      }
      const { type, index } = chunk
      const kind = type === 'block-start' ? chunk.blockType : type === 'block-end' ? chunk.block.type
        : type === 'text-delta' ? 'text' : type === 'reasoning-delta' ? 'reasoning'
          : type === 'tool-call-delta' ? 'tool-call' : undefined
      if (kind === undefined) return
      let block = state.blocks.get(index)
      if (!block) {
        block = { index, kind, parts: [], length: 0, visible: false, closed: false }
        state.blocks.set(index, block)
        state.revision++
      }
      if (block.closed) return
      const text = chunk.text ?? chunk.block?.text
      const textBlock = kind === 'text' || kind === 'reasoning'
      const visible = textBlock ? typeof text === 'string' && /\S/u.test(text) : kind !== 'tool-call'
      const delta = type === 'text-delta' || type === 'reasoning-delta'
      const section = state.calls.size
      if (visible && !block.visible) {
        block.visible = true
        state.revision++
      }
      if ((delta && block.visible || !block.parts.length && visible) && block.parts.at(-1)?.section !== section) {
        block.parts.push({ section, from: block.parts.length ? block.length : 0 })
        state.revision++
      }
      if (delta) block.length += text.length
      if (type === 'block-end') {
        block.closed = true
        if (block.parts.length > 1 && Array.isArray(chunk.openaiResponsesCitationInsertions)) {
          const insertions = chunk.openaiResponsesCitationInsertions.filter(({ at, length }) =>
            Number.isSafeInteger(at) && at >= 0 && Number.isSafeInteger(length) && length > 0)
          block.parts = block.parts.map((part, index) => index === 0 ? part : {
            ...part, from: part.from + insertions.reduce((total, insertion) =>
              total + (insertion.at <= part.from ? insertion.length : 0), 0),
          })
          state.revision++
        }
      }
    }

    function sequenceDefinition() {
      function match(event) {
        if (event.type === 'assistant/message' && 'surfaceOp' in event && event.surfaceOp !== 'append') return null
        const { turn, step } = event.data
        if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) return null
        return { id: `${turn}:${step}`, role: event.type === 'llm/retry' ? 'update' : 'start' }
      }
      function fold(state, { event }) {
        if (event.type === 'assistant/live-chunk') {
          if (!state.durable) addSequenceChunk(state, event.data.chunk, event)
        } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
          const stream = event.data.stream ?? []
          state = emptySequence()
          if (!stream.some(record => record.type === 'chunk' && readMarker(record.chunk))) return state
          for (const record of stream) {
            if (record.type === 'chunk') addSequenceChunk(state, record.chunk, event)
            if (record.type === 'text-chunks' || record.type === 'reasoning-chunks') {
              addSequenceChunk(state, {
                type: record.type === 'text-chunks' ? 'text-delta' : 'reasoning-delta',
                index: record.index, text: record.texts.join(''),
              }, event)
            }
            if (record.type === 'tool-call-chunks') addSequenceChunk(state, { type: 'tool-call-delta', index: record.index }, event)
          }
          state.durable = true
        } else if (event.type === 'llm/retry') {
          state = emptySequence()
        }
        return state
      }
      return {
        kind: sequenceKind,
        match: {
          'step/start': match, 'assistant/live-chunk': match, 'assistant/message': match,
          'assistant/attempt': match, 'llm/retry': match,
        },
        start: (_context, match) => fold(emptySequence(), match),
        update: (context, match) => fold(context.state, match),
        publication: () => 'none',
        buildLocationData(context, scope, previous) {
          const { state, start } = context
          if (scope !== 'step' || state?.base === undefined || !start) return null
          if (previous?.value.state === state && previous.value.revision === state.revision) return previous
          const { turn, step } = start.event.data
          return {
            kind: 'step', turn, step, key: sequenceKind,
            value: {
              state, revision: state.revision, base: state.base, searches: state.calls.size, durable: state.durable,
              blocks: [...state.blocks.values()].map(({ index, kind, parts, visible }) => ({ index, kind, parts: [...parts], visible })),
            },
          }
        },
      }
    }

    // Historical turns from earlier plugin versions can contain literal provider markers.
    function visibleAssistantBlock(block) {
      if (block.kind !== 'text') return block
      let text = block.text.replace(/\uE200cite(?:\uE202[A-Za-z0-9_.:-]+)+\uE201/gu, '')
      const start = text.lastIndexOf('\uE200')
      if (start >= 0) {
        const tail = text.slice(start)
        if ('\uE200cite'.startsWith(tail) || /^\uE200cite(?:\uE202[A-Za-z0-9_.:-]*)*$/u.test(tail)) text = text.slice(0, start)
      }
      return text === block.text ? block : { ...block, text }
    }

    function cleanFinalNode(finalNode) {
      if (!finalNode?.blocks) return finalNode
      const blocks = finalNode.blocks.map(visibleAssistantBlock)
      return blocks.some((block, index) => block !== finalNode.blocks[index]) ? { ...finalNode, blocks } : finalNode
    }

    function cleanTurnTail(node) {
      const closing = node.data.closing
      if (!closing || node.location.kind !== 'turn') return node
      const step = node.location.turn.steps.find(step => step.step === closing.step)
      if (!step?.data.get(sequenceKind)) return node
      const finalNode = cleanFinalNode(closing.finalNode)
      return finalNode === closing.finalNode ? node : {
        ...node, data: { ...node.data, closing: { ...closing, finalNode, blocks: finalNode.blocks } },
      }
    }

    function splitAssistantNode(node, sequence) {
      const { blocks, status, finalNode: originalFinal, usage, ...data } = node.data
      const finalNode = cleanFinalNode(originalFinal)
      const fullNode = () => ({ ...node, data: { ...node.data, finalNode, blocks: blocks.map(visibleAssistantBlock) } })
      const fromStream = sequence.durable ? sequence.blocks : [...sequence.blocks].sort((a, b) => a.index - b.index)
      let ledger = fromStream
      if (status === 'interrupted') ledger = ledger.filter(block => block.visible && (block.kind === 'text' || block.kind === 'reasoning'))
      if (ledger.length !== blocks.length) ledger = ledger.filter(block => block.kind !== 'tool-call')
      const compatible = ledger.length === blocks.length && ledger.every((entry, index) =>
        entry.kind !== 'text' && entry.kind !== 'reasoning' ? blocks[index].kind !== 'text' && blocks[index].kind !== 'reasoning'
          : entry.kind === blocks[index].kind)
      if (!compatible || node.visibility !== 'visible') return [fullNode()]

      const ordered = []
      for (const [index, block] of blocks.entries()) {
        const { parts } = ledger[index]
        if (block.kind === 'tool-call' || parts.length === 0) continue
        for (const [partIndex, part] of parts.entries()) {
          const content = block.kind === 'text' || block.kind === 'reasoning'
            ? visibleAssistantBlock({ ...block, text: block.text.slice(part.from, parts[partIndex + 1]?.from) })
            : block
          if ((content.kind === 'text' || content.kind === 'reasoning') && !content.text.trim()) continue
          ordered.push({ section: part.section, reasoning: content.kind === 'reasoning', block: content })
        }
      }
      ordered.sort((a, b) => a.section - b.section)
      const sections = []
      for (const part of ordered) {
        const previous = sections.at(-1)
        if (previous?.section === part.section && previous.reasoning === part.reasoning) previous.blocks.push(part.block)
        else sections.push({ section: part.section, reasoning: part.reasoning, blocks: [part.block] })
      }
      if (!sections.length) return [fullNode()]
      const last = sections.length - 1
      const finalReply = sections.findLastIndex(section => !section.reasoning)
      const closing = finalReply < 0 ? last : finalReply
      const ordinalBySection = new Map()
      return sections.map(({ section, blocks }, index) => {
        const ordinal = ordinalBySection.get(section) ?? 0
        ordinalBySection.set(section, ordinal + 1)
        const answer = finalNode !== undefined && index === closing
        const finalAtEnd = answer && index === last && section === sequence.searches
        const anchorSeq = finalAtEnd ? finalNode.seq : streamAnchor(sequence.base, section, 0.5 * ordinal / (ordinal + 1))
        const key = index === 0 ? node.key : JSON.stringify([node.key, section, ordinal])
        const active = index === last && (status === 'interrupted' || section === sequence.searches)
        return {
          ...node, key, anchorSeq,
          ...(answer && finalReply >= 0 && !finalAtEnd ? { groupTree: 'turn' } : {}),
          data: {
            ...data, blocks, status: active ? status : 'settled',
            ...(answer ? { finalNode, usage } : {}),
          },
        }
      })
    }

    function stepId(node) {
      const { location } = node
      return location.kind === 'step' ? `${location.turn.turn}:${location.step.step}` : undefined
    }

    // Let the native builder group and render additional rows. The canonical
    // Assistant on Step data still owns the whole answer, usage, and actions.
    function wrapChatBuilder(builder) {
      const assistants = new Map()
      const previousSlices = new Map()
      function split(node) {
        const sequence = node.location.kind === 'step' && node.location.step.data.get(sequenceKind)
        return sequence ? splitAssistantNode(node, sequence) : [node]
      }
      function refresh(node, output, replacing) {
        const id = stepId(node)
        if (id !== undefined) assistants.set(id, node)
        const parts = split(node)
        const previous = previousSlices.get(node.key)
        const keys = new Set(parts.map(part => part.key))
        if (!replacing && previous) {
          for (const part of previous) {
            if (!keys.has(part.key)) output.push({ ...part, visibility: 'hidden', data: { ...part.data, finalNode: undefined, usage: undefined } })
          }
        }
        previousSlices.set(node.key, parts)
        output.push(...parts)
      }
      return {
        get empty() { return builder.empty },
        groupInput: () => builder.groupInput(),
        publish: () => builder.publish(),
        replace(input) {
          assistants.clear()
          previousSlices.clear()
          const nodes = []
          for (const node of input.nodes) {
            if (node.kind === 'assistant-step') refresh(node, nodes, true)
            else nodes.push(node.kind === 'turn-tail' ? cleanTurnTail(node) : node)
          }
          return builder.replace({ ...input, nodes })
        },
        apply(input) {
          const upserts = []
          const changedSteps = new Set()
          const refreshedSteps = new Set()
          for (const node of input.upserts) {
            if (node.kind === 'assistant-step') {
              refresh(node, upserts, false)
              refreshedSteps.add(stepId(node))
            } else {
              upserts.push(node.kind === 'turn-tail' ? cleanTurnTail(node) : node)
              if (node.kind === 'tool-call' && node.id.startsWith('openai-responses-search:')) changedSteps.add(stepId(node))
            }
          }
          for (const id of changedSteps) {
            const node = assistants.get(id)
            if (node && !refreshedSteps.has(id)) refresh(node, upserts, false)
          }
          return builder.apply({ ...input, upserts })
        },
      }
    }

    function useOrderedChat(views) {
      let current
      let installed
      let restore = () => {}
      function bind() {
        const view = views.entries().find(entry => entry.target === 'chat')
        if (view === current) return
        restore()
        current = view
        installed = undefined
        const descriptor = view && Object.getOwnPropertyDescriptor(view, 'create')
        if (!descriptor?.configurable || typeof descriptor.value !== 'function') return
        function create(...args) {
          const builder = descriptor.value.apply(this, args)
          return typeof builder.groupInput === 'function' && typeof builder.publish === 'function'
            ? wrapChatBuilder(builder) : builder
        }
        Object.defineProperty(view, 'create', { ...descriptor, value: create })
        installed = create
        restore = () => {
          if (view.create === create) Object.defineProperty(view, 'create', descriptor)
        }
      }
      bind()
      const dispose = views.subscribe(bind)
      return {
        active: () => installed !== undefined && current?.create === installed,
        dispose() { dispose(); restore() },
      }
    }

    function createSearchDefinitions(isOrdered = () => false, noDetails = () => labels.en.noDetails) {
      const history = new WeakMap()
      function savedCalls(event) {
        if (history.has(event)) return history.get(event)
        const entries = []
        const positions = new Map()
        let providerDone = false
        for (const record of event.data.stream ?? []) {
          if (record.type !== 'chunk') continue
          if (record.chunk.type === 'usage') providerDone = true
          const entry = readMarker(record.chunk)
          if (!entry) continue
          const position = entry.position ?? positions.get(entry.call.id) ?? positions.size
          positions.set(entry.call.id, position)
          const previous = entries[position]
          // The adapter emits usage after the provider stream. Later source updates
          // are citation enrichment, which can rename but cannot add known sources.
          if (providerDone && previous && entry.call.sources) {
            const known = new Set(previous.call.sources?.map(source => source.url))
            const sources = entry.call.sources.filter(source => known.has(source.url))
            entries[position] = { ...entry, call: { ...entry.call, sources } }
          } else {
            entries[position] = entry
          }
        }
        history.set(event, entries)
        return entries
      }

      // DSH materializes one Chat node per definition match. A settled stream
      // can contain several calls, so each bounded position owns its own row.
      return Array.from({ length: maxSearchCalls }, (_, position) => {
        function entryOf(event) {
          if (event.type !== 'assistant/live-chunk') return savedCalls(event)[position]
          const entry = readMarker(event.data.chunk)
          return entry && (entry.position ?? 0) === position ? entry : undefined
        }
        function match(event) {
          const entry = entryOf(event)
          if (!entry) return null
          const id = `openai-responses-search:${entry.activity}:${entry.call.id}`
          return event.type === 'assistant/live-chunk' ? { id, role: 'start', exclusive: true } : { id, role: 'start' }
        }
        function fold(context, { event }) {
          const { call, afterSeq } = entryOf(event)
          const live = event.type === 'assistant/live-chunk'
          const base = streamBase(afterSeq, event)
          const anchorSeq = isOrdered() ? streamAnchor(base, position, 0.75) : base + 0.45 + position / 1000
          return {
            call: !live && call.status === 'running' ? { ...call, status: 'stopped' } : call,
            callId: context.id, anchorSeq, time: context.state?.time ?? event.time,
          }
        }
        return {
          kind: `openai-responses-search-activity-${position}`,
          target: 'chat',
          match: { 'assistant/live-chunk': match, 'assistant/message': match, 'assistant/attempt': match },
          start: fold,
          update: fold,
          buildViewNode(context) {
            const { state, start } = context
            if (!state || !start) {
              const previous = context.current.get('chat')
              return previous ? { ...previous, visibility: 'hidden' } : null
            }
            return {
              key: context.key, id: context.id, kind: 'tool-call', target: 'chat',
              anchorSeq: state.anchorSeq, location: start.location, visibility: 'visible',
              data: { root: toolBlock(state, start.event, noDetails) },
            }
          },
        }
      })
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
        let ordering
        scope.effect(() => {
          ordering = useOrderedChat(scope.uiConversation.views)
          return () => ordering.dispose()
        })
        scope.effect(() => scope.uiConversation.events.register(sequenceDefinition()))
        const t = scope.locale.bind(namespace)
        for (const definition of createSearchDefinitions(() => ordering?.active() === true, () => t('noDetails'))) {
          scope.effect(() => scope.uiConversation.events.register(definition))
        }
      })
    }

    return {
      inject: ['slots', 'sessions', 'connection', 'remote', 'locale'], apply, bindSubmission,
      createSearchDefinitions, sequenceDefinition, useOrderedChat,
    }
  },
})
