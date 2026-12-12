const citeStart = '\uE200cite'
const citeMarker = /\uE200cite(?:\uE202[A-Za-z0-9_.:-]+)+\uE201/g
const unfinishedCite = /^\uE200cite(?:\uE202[A-Za-z0-9_.:-]*)*$/
const annotationLimit = 256

function unfinishedMarkerStart(text) {
  const start = text.lastIndexOf('\uE200')
  if (start < 0) return text.length
  const tail = text.slice(start)
  return citeStart.startsWith(tail) || unfinishedCite.test(tail) ? start : text.length
}

/** Hide provider-only citation syntax while preserving the surrounding Markdown. */
export function scrubCitationMarkers(text) {
  return text.slice(0, unfinishedMarkerStart(text)).replace(citeMarker, '')
}

function citationUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007F]/.test(value)) {
    return undefined
  }
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch { /* A malformed provider URL cannot become a link. */ }
  return undefined
}

function markdownLink(url) {
  const href = url.href.replaceAll('&', '&amp;').replaceAll('\\', '&#92;')
  const label = url.hostname.replace(/[\[\]\\*_`]/g, '\\$&')
  return `[${label}](<${href}>)`
}

function isIndex(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function codePointOffsets(text) {
  const offsets = [0]
  for (const character of text) offsets.push(offsets.at(-1) + character.length)
  return offsets
}

function collectPartLinks(text, annotations, partStart, markerAt, inline, appended) {
  const offsets = codePointOffsets(text)
  for (const { start, end, url } of annotations.values()) {
    // Accept index conventions when they identify one complete private marker.
    const matches = new Set()
    for (const [first, past, last] of [[offsets[start], offsets[end], offsets[end + 1]], [start, end, end + 1]]) {
      const position = partStart + first
      const marker = markerAt.get(position)
      if (!marker) continue
      const boundary = first + marker[0].length
      if (boundary <= text.length && (boundary === past || boundary === last)) matches.add(position)
    }
    if (matches.size === 1) {
      const [position] = matches
      let urls = inline.get(position)
      if (!urls) inline.set(position, urls = new Map())
      urls.set(url.href, url)
    } else if (matches.size === 0 && end < offsets.length) {
      const first = offsets[start]
      const past = offsets[start === end ? end + 1 : end] ?? offsets[end]
      const visible = text.slice(first, past)
      const touchesMarker = [...markerAt.values()].some(marker => (
        marker.index < partStart + past && marker.index + marker[0].length > partStart + first
      ))
      if (visible.trim() && !touchesMarker && !/[\uE200-\uE202]/.test(visible)) appended.set(url.href, url)
    }
  }
}

function renderedUrls(text) {
  const urls = new Set()
  // Markdown destinations using angle brackets, bare destinations with balanced
  // parentheses, and autolinks are enough to identify authored URL citations.
  const destinations = /<(https?:\/\/[^<>\s]+)>|\]\((https?:\/\/(?:[^\s<>()]|\([^()\s]*\))+)(?=[)\s])/gi
  for (const [, angled, bare] of text.matchAll(destinations)) {
    const url = citationUrl((angled ?? bare).replace(/&(?:amp|#92);/g, entity => entity === '&amp;' ? '&' : '\\'))
    if (url) urls.add(url.href)
  }
  return urls
}

function formatBlock(text, item) {
  if (!item?.annotations.size || item.parts?.join('') !== text) {
    return { text: scrubCitationMarkers(text), insertions: [] }
  }
  const markers = [...text.matchAll(citeMarker)]
  const markerAt = new Map(markers.map(marker => [marker.index, marker]))
  const inline = new Map()
  const appended = new Map()
  let partStart = 0
  for (const [index, part] of item.parts.entries()) {
    const annotations = item.annotations.get(index)
    if (annotations) collectPartLinks(part, annotations, partStart, markerAt, inline, appended)
    partStart += part.length
  }
  const insertions = []
  let removed = 0
  const body = text.slice(0, unfinishedMarkerStart(text)).replace(citeMarker, (marker, position) => {
    const at = position - removed
    removed += marker.length
    const urls = inline.get(position)
    if (!urls) return ''
    const prefix = position && !/\s/.test(text[position - 1]) ? ' ' : ''
    const replacement = prefix + [...urls.values()].map(markdownLink).join(' ')
    insertions.push({ at, length: replacement.length })
    return replacement
  })
  if (!appended.size) return { text: body, insertions }
  const displayed = renderedUrls(body)
  const supplemental = [...appended.values()].filter(url => !displayed.has(url.href)).map(markdownLink)
  return { text: supplemental.length ? `${body}\n\n${supplemental.join(' · ')}` : body, insertions }
}

/** Match Responses message parts to pi-ai’s dense DSH text blocks for one request. */
export function createCitationFormatter() {
  const items = new Map()
  const openings = []
  let nextOpening = 0
  const blocks = new Map()
  const pending = new Map()
  const visibleText = new Map()
  const deferred = []
  let terminal = false

  function getItem(outputIndex, id, open) {
    if (!isIndex(outputIndex)) return undefined
    let item = items.get(outputIndex)
    if (!item && open) {
      item = { id, annotations: new Map() }
      items.set(outputIndex, item)
      openings.push(item)
    }
    if (id !== undefined && item?.id !== undefined && id !== item.id) return undefined
    return item
  }

  function saveAnnotation(item, partIndex, annotationIndex, annotation) {
    if (!item || !isIndex(partIndex) || annotation?.type !== 'url_citation') return
    const { start_index: start, end_index: end, url: href } = annotation
    const url = citationUrl(href)
    if (!url || !isIndex(start) || !isIndex(end) || end < start) return
    let annotations = item.annotations.get(partIndex)
    if (!annotations) item.annotations.set(partIndex, annotations = new Map())
    const key = isIndex(annotationIndex) ? annotationIndex : JSON.stringify([start, end, url.href])
    if (annotations.has(key) || annotations.size < annotationLimit) annotations.set(key, { start, end, url })
  }

  function savePart(item, index, part) {
    if (part?.type !== 'output_text' || !Array.isArray(part.annotations)) return
    for (const [position, annotation] of part.annotations.slice(0, annotationLimit).entries()) {
      saveAnnotation(item, index, position, annotation)
    }
  }

  function saveItem(raw, index, open) {
    if (raw?.type !== 'message') return
    const item = getItem(index, raw.id, open)
      ?? (!open && typeof raw.id === 'string' ? [...items.values()].find(candidate => candidate.id === raw.id) : undefined)
    if (!item || !Array.isArray(raw.content)) return
    const parts = raw.content.map(part => part?.type === 'output_text' ? part.text : part?.refusal)
    if (parts.every(part => typeof part === 'string')) item.parts = parts
    raw.content.forEach((part, position) => savePart(item, position, part))
  }

  function observe(event) {
    switch (event?.type) {
      case 'response.output_item.added':
      case 'response.output_item.done':
        saveItem(event.item, event.output_index, true)
        break
      case 'response.content_part.done':
        savePart(getItem(event.output_index, event.item_id), event.content_index, event.part)
        break
      case 'response.output_text.annotation.added':
        saveAnnotation(getItem(event.output_index, event.item_id), event.content_index, event.annotation_index, event.annotation)
        break
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed':
        if (Array.isArray(event.response?.output)) {
          event.response.output.forEach((item, index) => saveItem(item, index, false))
        }
        terminal = true
        break
    }
  }

  function close({ chunk, item }) {
    const original = chunk.block.text
    // pi-ai joins the item's text parts. Verify that match before applying offsets.
    const { text, insertions } = formatBlock(original, item)
    return text === original ? chunk : {
      ...chunk, block: { ...chunk.block, text },
      ...(insertions.length ? { openaiResponsesCitationInsertions: insertions } : {}),
    }
  }

  function formatChunk(chunk) {
    if (chunk.type === 'block-start' && chunk.blockType === 'text') {
      if (nextOpening < openings.length) blocks.set(chunk.index, openings[nextOpening++])
    } else if (chunk.type === 'text-delta') {
      const text = (pending.get(chunk.index) ?? '') + chunk.text
      const end = unfinishedMarkerStart(text)
      if (end === text.length) pending.delete(chunk.index)
      else pending.set(chunk.index, text.slice(end))
      const visible = text.slice(0, end).replace(citeMarker, '')
      if (!visible) return []
      if (blocks.has(chunk.index)) visibleText.set(chunk.index, (visibleText.get(chunk.index) ?? '') + visible)
      return [visible === chunk.text ? chunk : { ...chunk, text: visible }]
    } else if (chunk.type === 'block-end' && chunk.block.type === 'text') {
      const item = blocks.get(chunk.index)
      const streamed = visibleText.get(chunk.index) ?? ''
      blocks.delete(chunk.index)
      pending.delete(chunk.index)
      visibleText.delete(chunk.index)
      const ending = { chunk, item }
      if (item && !terminal) {
        // The response snapshot may be the first to carry annotations. Show
        // any missing final text now, then close the block once links are known.
        deferred.push(ending)
        const text = scrubCitationMarkers(chunk.block.text)
        return text.length > streamed.length && text.startsWith(streamed)
          ? [{ type: 'text-delta', index: chunk.index, text: text.slice(streamed.length) }]
          : []
      }
      return [close(ending)]
    }
    return [chunk]
  }

  function push(chunk) {
    const endings = terminal || chunk.type === 'finish' ? deferred.splice(0).map(close) : []
    return endings.concat(formatChunk(chunk))
  }

  return { observe, push }
}
