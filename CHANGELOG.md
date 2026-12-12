# 更新日志 Changelog

## v1.2.0 - 2026/12/13

## 新特性 New Features

- 将 OpenAI Responses 返回的结构化 URL 注解显示为正文中的可点击引用，包括响应结束时才返回的注解。
  Show structured URL annotations from OpenAI Responses as clickable citations in the reply, including annotations that arrive at the end of the response.

## 更改 Changes

- 搜索活动改用 DSH 原生工具行，沿用原生图标、过程折叠和来源卡片。
  Search activity now uses DSH’s native tool rows, icons, process folding, and source cards.

- 同一个助手步骤中的网页搜索、网页获取、思考和回复按实际发生顺序显示。流式回复、完成后和重新打开会话时沿用同一顺序。
  Web searches, page fetches, reasoning, and replies within the same assistant step appear in the order they occurred. The order is preserved during streaming, after completion, and when reopening a conversation.

- 缺少标题的 PDF 来源显示解码后的文件名，点击仍打开原始地址并保留页码。
  Untitled PDF sources display a decoded filename and still open the original URL with its page anchor.

- 搜索调用未返回查询详情时，显示「未返回查询详情」。
  Show “No details returned” when a search call provides no query details.

- 正文引用仅为 URL 匹配的已有搜索来源补充标题。重新打开旧会话时，搜索记录也会过滤误关联的正文引用。
  Reply citations supply titles only for existing search sources with matching URLs. Reopened conversations also filter misattributed reply citations from search history.

- 隐藏正文中无法关联到 URL 的原始引用标记，并保留已有的 Markdown 链接。
  Hide raw citation markers that have no matching URL and preserve existing Markdown links.

## 移除 Removed

N/A

## 贡献者 Contributors

- @Xujiayao

## 详细信息 Detailed Information

https://github.com/Xujiayao/dsh-openai-responses-search/compare/v1.1.0...v1.2.0
