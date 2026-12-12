import assert from 'node:assert/strict'
import test from 'node:test'
import { createCitationFormatter, scrubCitationMarkers } from './citations.js'

const marker = '\uE200cite\uE202turn135544search0\uE202turn135544search2\uE201'
const otherMarker = '\uE200cite\uE202turn135544search4\uE201'
const link = '[nvidia.com](https://nvidia.com/about)'
const page = 'https://nvidianews.nvidia.com/a(b)?x=1&y=2'
const converted = ' [nvidianews.nvidia.com](<https://nvidianews.nvidia.com/a(b)?x=1&amp;y=2>)'
const textPart = (text, annotations = []) => ({ type: 'output_text', text, annotations })

function itemEvent(stage, outputIndex, content) {
  return {
    type: `response.output_item.${stage}`, output_index: outputIndex,
    item: { id: `msg_${outputIndex}`, type: 'message', content },
  }
}

function citation(text, token, url = page) {
  const start = [...text.slice(0, text.indexOf(token))].length
  return { type: 'url_citation', start_index: start, end_index: start + [...token].length, url }
}

function start(formatter, outputIndex, index) {
  formatter.observe(itemEvent('added', outputIndex, []))
  return formatter.push({ type: 'block-start', blockType: 'text', index })
}

function close(formatter, index, text) {
  const chunks = formatter.push({ type: 'block-end', index, block: { type: 'text', text } })
  return [...chunks, ...formatter.push({ type: 'finish', reason: { kind: 'stop' } })]
    .find(chunk => chunk.type === 'block-end' && chunk.index === index)
}

function end(formatter, index, text) {
  return close(formatter, index, text).block.text
}

test('cleans private markers split at each possible stream boundary', () => {
  for (let boundary = 0; boundary <= marker.length; boundary++) {
    const formatter = createCitationFormatter()
    const raw = `CEO.${marker} Next ${link}`
    const first = { type: 'text-delta', index: 2, text: `CEO.${marker.slice(0, boundary)}` }
    const second = { type: 'text-delta', index: 2, text: `${marker.slice(boundary)} Next ${link}` }
    const streamed = [...formatter.push(first), ...formatter.push(second)].map(chunk => chunk.text).join('')
    assert.equal(streamed, `CEO. Next ${link}`, `boundary ${boundary}`)
    assert.equal(end(formatter, 2, raw), streamed)
  }
})

test('the historical scrubber preserves existing Markdown and unrelated private-use sequences', () => {
  const original = `**CEO** (${link})\n\n\`inline code\`\n\uE200other\uE201\n`
  assert.equal(scrubCitationMarkers(original), original)
  assert.equal(scrubCitationMarkers(`${original}${marker}${otherMarker}\uE200cit`), original)
})

test('settles annotations in the correct response item and content part despite sparse provider indices', () => {
  const formatter = createCitationFormatter()
  formatter.observe({ type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning' } })
  formatter.observe({ type: 'response.output_item.added', output_index: 1, item: { type: 'web_search_call' } })
  const first = '**先回答** 🚀 CEO.' + marker
  const second = '\n\n再看 ' + marker + ' 以及 ' + link
  start(formatter, 2, 1)
  start(formatter, 5, 2)
  formatter.observe(itemEvent('done', 2, [textPart(first, [citation(first, marker)])]))
  formatter.observe(itemEvent('done', 5, [textPart('前缀'), textPart(second)]))
  assert.equal(end(formatter, 2, '前缀' + second), `前缀\n\n再看  以及 ${link}`)
  assert.equal(end(formatter, 1, first), `**先回答** 🚀 CEO.${converted}`)
})

test('accepts annotation deltas and content part snapshots before item completion', () => {
  const formatter = createCitationFormatter()
  const original = 'First.' + marker + ' Second.' + otherMarker
  start(formatter, 8, 3)
  formatter.observe({
    type: 'response.output_text.annotation.added', output_index: 8, item_id: 'msg_8',
    content_index: 0, annotation_index: 0, annotation: citation(original, marker),
  })
  formatter.observe({
    type: 'response.content_part.done', output_index: 8, item_id: 'msg_8', content_index: 0,
    part: textPart(original, [citation(original, marker), citation(original, otherMarker, 'https://example.org/')]),
  })
  formatter.observe(itemEvent('done', 8, [textPart(original)]))
  assert.equal(end(formatter, 3, original), `First.${converted} Second. [example.org](<https://example.org/>)`)
})

test('multiple explicit annotations of the same marker coexist with deduplication', () => {
  const formatter = createCitationFormatter()
  const original = `CEO. ${marker}`
  start(formatter, 3, 0)
  const one = citation(original, marker)
  const two = citation(original, marker, 'https://example.org')
  formatter.observe(itemEvent('done', 3, [textPart(original, [one, two, one])]))
  assert.equal(end(formatter, 0, original), `CEO.${converted} [example.org](<https://example.org/>)`)
})

test('ignores unsafe URLs, broken ranges, wrong item IDs, and search source ordering', () => {
  const formatter = createCitationFormatter()
  const original = `**CEO.**${marker} ${link}`
  start(formatter, 3, 0)
  formatter.observe({ type: 'response.output_item.done', output_index: 2, item: {
    type: 'web_search_call', action: { sources: [{ type: 'url', url: page }] },
  } })
  formatter.observe({ type: 'response.output_text.annotation.added', output_index: 3, item_id: 'msg_wrong',
    content_index: 0, annotation: citation(original, marker) })
  formatter.observe(itemEvent('done', 3, [textPart(original, [
    citation(original, marker, 'javascript:alert(1)'), citation(original, marker, 'https://guest:pass@example.org/'),
    citation(original, marker, 'https://example.org/path\nq'), citation(original, marker.slice(0, -2)),
    { ...citation(original, marker), end_index: Infinity }, citation(original, link, 'https://nvidia.com/about'),
  ])]))
  assert.equal(end(formatter, 0, original), `**CEO.** ${link}`)
})

test('adds deduplicated sources for valid visible citations without rewriting prose or existing links', () => {
  const formatter = createCitationFormatter()
  const authored = '[Already](https://example.org/page(a)?x=1&amp;y=2)'
  const original = `**🚀 CEO**. ${authored} and ${link}.`
  start(formatter, 3, 0)
  formatter.observe(itemEvent('done', 3, [textPart(original, [
    citation(original, '🚀 CEO'), citation(original, 'and'),
    citation(original, 'Already', 'https://example.org/page(a)?x=1&y=2'),
    citation(original, 'nvidia.com', 'https://nvidia.com/about'),
    { ...citation(original, 'CEO', 'https://example.net'), end_index: 300 },
  ])]))
  assert.equal(end(formatter, 0, original), original + '\n\n' + converted.trimStart())
})

test('reports inline insertion lengths at UTF-16 offsets in scrubbed text', () => {
  const formatter = createCitationFormatter()
  const prefix = '🚀 Start.'
  const middle = ' Skip. Next.'
  const ignored = '\uE200cite\uE202turn135544search9\uE201'
  const original = prefix + marker + ignored + middle + otherMarker
  const secondLink = ' [example.org](<https://example.org/>)'
  start(formatter, 3, 0)
  formatter.observe(itemEvent('done', 3, [textPart(original, [
    citation(original, marker), citation(original, otherMarker, 'https://example.org'),
  ])]))
  const chunk = close(formatter, 0, original)
  assert.equal(chunk.block.text, prefix + converted + middle + secondLink)
  assert.deepEqual(chunk.openaiResponsesCitationInsertions, [
    { at: prefix.length, length: converted.length },
    { at: (prefix + middle).length, length: secondLink.length },
  ])
})

test('a mismatch between provider and assembled content drops bindings and keeps existing Markdown', () => {
  const formatter = createCitationFormatter()
  const provider = `CEO.${marker}`
  start(formatter, 3, 0)
  formatter.observe(itemEvent('done', 3, [textPart(provider, [citation(provider, marker)])]))
  assert.equal(end(formatter, 0, `CEO.${otherMarker}\n${link}`), `CEO.\n${link}`)
})

test('shows text at item completion and resolves terminal-only annotations before settlement', () => {
  const formatter = createCitationFormatter()
  const raw = `First answer.${marker}`
  start(formatter, 0, 0)
  formatter.observe(itemEvent('done', 0, [textPart(raw)]))
  assert.deepEqual(formatter.push({ type: 'block-end', index: 0, block: { type: 'text', text: raw } }), [
    { type: 'text-delta', index: 0, text: 'First answer.' },
  ])
  formatter.observe({ type: 'response.completed', response: { output: [
    itemEvent('done', 0, [textPart(raw, [citation(raw, marker)])]).item,
  ] } })
  const finish = { type: 'finish', reason: { kind: 'stop' } }
  const [ending, tail] = formatter.push(finish)
  assert.equal(ending.block.text, `First answer.${converted}`)
  assert.equal(tail, finish)
})

test('does not advance or rewrite reasoning, tool, or terminal events', () => {
  const formatter = createCitationFormatter()
  const chunks = [
    { type: 'block-start', blockType: 'reasoning', index: 0 },
    { type: 'reasoning-delta', index: 0, text: 'thought' },
    { type: 'tool-call-delta', index: 2, argumentsDelta: '{}' },
    { type: 'finish', reason: { kind: 'aborted' }, replayState: { blocks: [] } },
  ]
  for (const chunk of chunks) assert.equal(formatter.push(chunk)[0], chunk)
  const pending = { type: 'text-delta', index: 1, text: `Answer.\uE200cite\uE202turn123` }
  assert.equal(formatter.push(pending)[0].text, 'Answer.')
  assert.equal(end(formatter, 1, pending.text), 'Answer.')
})
