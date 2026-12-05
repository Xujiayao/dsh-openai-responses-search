# OpenAI Responses Native Web Search

`dsh-openai-responses-search` | By Xujiayao

[中文](/README.md)

---

Adds native OpenAI Responses web search to DeepSeek Harness (DSH).

## Installation

In DSH, open **Plugins → Add plugin**, enter `dsh-openai-responses-search`, and install it.

### Compatibility

The plugin declares support for DSH versions `>=0.2.2-rc.5 <0.3.0-0`. Native web search requires a model configured to use the OpenAI Responses API and `web_search` support from both the provider and the model.

## Usage

In **Plugins → Web search and fetch → Search provider**, select **OpenAI Responses 原生联网搜索** (OpenAI Responses native web search) and save. The plugin adds the native `web_search` tool to OpenAI Responses requests. The model can call the tool as needed, and the provider performs the search. The provider sets search fees and call limits. Other protocols follow DSH’s automatic provider selection.
