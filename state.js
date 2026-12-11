import { randomUUID } from 'node:crypto'

// Session prompt request IDs are opaque strings copied to the accepted input and its echo.
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const decisionId = new RegExp(`^openai-responses-search:(${uuid}):(on|off):${uuid}$`)

function messageChoice(message) {
  const { source } = message
  if (source?.kind !== 'user' && source?.kind !== 'retry') return undefined
  if (typeof source.rpcId !== 'string') return undefined
  const match = decisionId.exec(source.rpcId)
  return match === null ? undefined : { id: source.rpcId, generation: match[1], enabled: match[2] === 'on' }
}

export function createSearchState() {
  const active = new WeakMap()
  const submitted = new Map()
  const accepted = new Set()
  const inherited = new Map()
  const generation = randomUUID()

  const enabledFor = agent => agent === undefined
    ? true
    : active.get(agent) ?? inherited.get(agent.id) ?? true

  return {
    generation,
    enabledFor,
    draftEnabled: id => submitted.get(id) ?? true,
    inserted({ agent, message }) {
      const choice = messageChoice(message)
      // Moving or editing a queued prompt re-inserts the same accepted RPC ID.
      if (choice?.generation !== generation || accepted.has(choice.id)) return
      accepted.add(choice.id)
      submitted.set(agent.id, choice.enabled)
    },
    claimed({ agent, message }) {
      // A child keeps its startup policy, including when it receives more input.
      if (inherited.has(agent.id)) return
      const choice = messageChoice(message)
      if (choice) active.set(agent, choice.enabled)
      else if (message.source?.kind === 'user' && typeof message.source.rpcId === 'string') {
        active.set(agent, true)
      }
    },
    childStarted({ local, id, parentSessionId }, agents) {
      if (local && !inherited.has(id)) inherited.set(id, enabledFor(agents.get(parentSessionId)))
    },
  }
}
