# OpenAI Responses Native Web Search

`dsh-openai-responses-search` | By Xujiayao

[中文](/README.md)

---

Adds native OpenAI Responses web search to DeepSeek Harness (DSH).

## Installation

In DSH, open **Plugins → Add plugin**, enter `dsh-openai-responses-search`, and install it.

### Compatibility

Plugin 1.2.1 supports DSH versions `>=0.3.0-rc.1 <0.4.0-0` and no longer supports DSH 0.2.x. Native web search requires a model configured to use the OpenAI Responses API and `web_search` support from both the endpoint and the model.

## Usage

1. In **Plugins → Web search and fetch → Search provider**, select **OpenAI Responses 原生联网搜索** and save.
2. With an OpenAI Responses model selected, find **Web search** beside the permission mode selector in the composer. It starts on. The model can call the provider-hosted search tool when it needs it. The provider sets pricing and call limits.
3. Turn it off to disable both native search and the DSH `web_search` tool for the message you send. `web_fetch` remains available for reading a known URL.

Each main conversation remembers the choice until you change it or restart DSH. Queued messages keep the choice made when they were sent. Steering applies its choice to model requests after the agent takes up the message. Subagents running inside DSH inherit the parent agent’s active choice at startup.

Other API protocols use DSH’s automatic provider selection when the message does not carry a choice to turn search off.

## Search activity in chat

When the provider returns a native web search event, the chat’s work details show the search in progress or the action it performed. Expand a row to see returned queries and source links. Search activity follows DSH’s process folding and stays in the conversation history. Labels follow the interface language, and queries and page titles keep their original wording. Search rows require structured events from the endpoint.
