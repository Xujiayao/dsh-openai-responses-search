# OpenAI Responses 原生联网搜索

`dsh-openai-responses-search` | By Xujiayao

[English](/README_EN.md)

---

为 DeepSeek Harness (DSH) 添加 OpenAI Responses 原生联网搜索。

## 安装

在 DSH 中打开 **插件 → 添加插件**，输入 `dsh-openai-responses-search` 并安装。

### 兼容性

插件声明支持的 DSH 版本范围为 `>=0.2.2-rc.5 <0.3.0-0`。使用原生联网搜索需要模型通过 OpenAI Responses 协议接入，且供应商和模型都支持 `web_search`。

## 使用

在 **插件 → 网页搜索与获取 → 网页搜索提供方** 选择 **OpenAI Responses 原生联网搜索** 并保存。插件会在 OpenAI Responses 请求中加入原生 `web_search` 工具，模型可以按需调用，由供应商执行搜索。搜索费用和调用上限由供应商决定。其他协议沿用 DSH 的「自动选择」行为。
