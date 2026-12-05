import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installPayloadHook } from './responses.js'
import { registerSearchMode } from './web.js'

// 从 DSH 安装目录导入宿主正在使用的模块，确保扩展挂在同一个适配器上。
const desktop = process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh')
const installDir = [process.env.DSH_INSTALL_DIR, desktop].find(dir => dir && existsSync(join(dir, 'package.json')))
if (!installDir) throw new Error('Cannot locate the running DSH installation')
const hostRequire = createRequire(join(installDir, 'package.json'))
const hostImport = name => import(pathToFileURL(hostRequire.resolve(name)).href)
const [{ PiAiAdapter }, { WebRuntime }] = await Promise.all([
  hostImport('@deepseek-ai/dsh-llm-pi-ai'),
  hostImport('@deepseek-ai/dsh-web'),
])

export const name = 'openai-responses-search'
export const inject = ['web']

export function apply(ctx) {
  const mode = registerSearchMode(ctx.web, WebRuntime.prototype)
  ctx.effect(() => mode.dispose)
  ctx.effect(() => installPayloadHook(PiAiAdapter.prototype, mode.selected))
}
