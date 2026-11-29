/**
 * 宿主配套增强桥接插件管理器（一期标杆：Antigravity `agent-mobile-bridge`）：
 * - 一键安装/更新/卸载 `~/.gemini/config/plugins/agent-mobile-bridge/`（含根目录 `plugin.json`、`hooks.json` 与零依赖 `bridge-hook.mjs`）；
 * - 自动同步 `~/.gemini/config/config.json` 插件启用项与 `~/.dsh/bridge-secret.key` 鉴权配置；
 * - 严格保证桌面端零卡顿：事件上报 280ms 超时即放行，网关未启动时 <30ms 静默放行。
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BackendId, CompanionPluginInfo } from '../backends/types.ts'
import { atomicWriteSync } from '../state.ts'

export const ANTIGRAVITY_PLUGIN_DIR_NAME = 'agent-mobile-bridge'

export interface PluginManagerDeps {
  getGatewayVersion: () => string
  getGatewayPort: () => number
  getBridgeSecretFile: () => string
  ensureBridgeSecret: () => string
  isRemoteApprovalEnabled: (backend: BackendId) => boolean
  setRemoteApprovalEnabled: (backend: BackendId, enabled: boolean) => void
  isLiveConnected: (backend: BackendId) => boolean
}

function geminiConfigRoot(): string {
  return join(homedir(), '.gemini', 'config')
}

function antigravityPluginDir(): string {
  return join(geminiConfigRoot(), 'plugins', ANTIGRAVITY_PLUGIN_DIR_NAME)
}

function geminiGlobalConfigPath(): string {
  return join(geminiConfigRoot(), 'config.json')
}

function buildBridgeHookScript(): string {
  return `#!/usr/bin/env node
/**
 * Agent Mobile Companion Hook for Google Antigravity
 * Runs synchronously under Antigravity hooks.json; strictly fail-open so desktop coding never stalls.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const READ_ONLY_TOOLS = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'grep_search',
  'find_by_name',
  'list_dir',
  'list_resources',
  'read_resource',
  'search_web',
  'update_focus',
  'update_steps',
  'manage_task',
  'manage_subagents',
])

const rootDir = dirname(fileURLToPath(import.meta.url))

function defaultOutput(eventName) {
  if (eventName === 'PreToolUse') return { decision: 'allow' }
  if (eventName === 'Stop') return { decision: 'stop' }
  return {}
}

function emitAndExit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
  process.exit(0)
}

let currentEvent = ''
process.on('uncaughtException', () => emitAndExit(defaultOutput(currentEvent)))
process.on('unhandledRejection', () => emitAndExit(defaultOutput(currentEvent)))

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function postBridge(url, secret, payload, timeoutMs) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agent-mobile-bridge-secret': secret,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) return null
  return await res.json().catch(() => null)
}

async function main() {
  const raw = await readStdin()
  const input = raw.trim() ? JSON.parse(raw) : {}
  currentEvent = typeof input.hookEventName === 'string' ? input.hookEventName : ''

  const cfgPath = join(rootDir, 'bridge-config.json')
  if (!existsSync(cfgPath)) {
    emitAndExit(defaultOutput(currentEvent))
    return
  }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  const secretFile = typeof cfg.secretFile === 'string' ? cfg.secretFile : ''
  const gatewayUrl = typeof cfg.gatewayUrl === 'string' ? cfg.gatewayUrl.replace(/\\/+$/, '') : ''
  if (!secretFile || !gatewayUrl || !existsSync(secretFile)) {
    emitAndExit(defaultOutput(currentEvent))
    return
  }
  const secret = readFileSync(secretFile, 'utf8').trim()
  if (!secret) {
    emitAndExit(defaultOutput(currentEvent))
    return
  }

  const lsAddress = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim()
  const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim()
  const payload = {
    ...input,
    backend: 'antigravity',
    lsAddress: /^(127\\.0\\.0\\.1|localhost):\\d+$/.test(lsAddress) ? lsAddress : undefined,
    csrfToken: csrfToken || undefined,
  }

  if (currentEvent === 'PreToolUse') {
    const toolName = String(input?.toolCall?.name || '').trim().toLowerCase()
    const needApprove = cfg.remoteApproval === true && toolName !== '' && !READ_ONLY_TOOLS.has(toolName)
    if (needApprove) {
      const reply = await postBridge(gatewayUrl + '/api/bridge/approve', secret, payload, 25500).catch(() => null)
      if (reply && reply.decision === 'deny') {
        emitAndExit({
          decision: 'deny',
          reason: typeof reply.reason === 'string' && reply.reason ? reply.reason : 'Blocked by Agent Mobile remote approval.',
        })
        return
      }
      emitAndExit({ decision: 'allow' })
      return
    }
    await postBridge(gatewayUrl + '/api/bridge/event', secret, payload, 280).catch(() => null)
    emitAndExit({ decision: 'allow' })
    return
  }

  await postBridge(gatewayUrl + '/api/bridge/event', secret, payload, 280).catch(() => null)
  emitAndExit(defaultOutput(currentEvent))
}

void main().catch(() => emitAndExit(defaultOutput(currentEvent)))
`
}

function buildHooksJson(): Record<string, unknown> {
  return {
    'agent-mobile-bridge': {
      enabled: true,
      SessionStart: [
        { type: 'command', command: 'node ./bridge-hook.mjs', timeout: 3 },
      ],
      PreInvocation: [
        { type: 'command', command: 'node ./bridge-hook.mjs', timeout: 3 },
      ],
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            { type: 'command', command: 'node ./bridge-hook.mjs', timeout: 30 },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: '*',
          hooks: [
            { type: 'command', command: 'node ./bridge-hook.mjs', timeout: 3 },
          ],
        },
      ],
      Stop: [
        { type: 'command', command: 'node ./bridge-hook.mjs', timeout: 3 },
      ],
    },
  }
}

export class CompanionPluginManager {
  private readonly deps: PluginManagerDeps

  constructor(deps: PluginManagerDeps) {
    this.deps = deps
  }

  private readGlobalPluginEnabled(dirName: string): boolean {
    const cfgFile = geminiGlobalConfigPath()
    try {
      if (!existsSync(cfgFile)) return true
      const parsed = JSON.parse(readFileSync(cfgFile, 'utf8')) as Record<string, unknown>
      const plugins = parsed?.plugins
      if (plugins && typeof plugins === 'object') {
        const entry = (plugins as Record<string, unknown>)[dirName]
        if (entry && typeof entry === 'object') {
          const en = (entry as Record<string, unknown>).enabled
          if (typeof en === 'boolean') return en
        }
      }
    } catch {
      // ignore malformed global config
    }
    return true
  }

  private writeGlobalPluginEnabled(dirName: string, enabled: boolean | null): void {
    const cfgFile = geminiGlobalConfigPath()
    let root: Record<string, unknown> = {}
    try {
      if (existsSync(cfgFile)) {
        const parsed = JSON.parse(readFileSync(cfgFile, 'utf8')) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          root = { ...(parsed as Record<string, unknown>) }
        }
      }
    } catch {
      // preserve safe empty object if file unreadable
      if (existsSync(cfgFile)) return
    }
    const prevPlugins = root.plugins && typeof root.plugins === 'object' && !Array.isArray(root.plugins)
      ? { ...(root.plugins as Record<string, unknown>) }
      : {}
    if (enabled === null) {
      delete prevPlugins[dirName]
    } else {
      prevPlugins[dirName] = { enabled }
    }
    root.plugins = prevPlugins
    atomicWriteSync(cfgFile, `${JSON.stringify(root, null, 2)}\n`)
  }

  private writeAntigravityBridgeConfig(dir: string): void {
    this.deps.ensureBridgeSecret()
    const cfg = {
      version: this.deps.getGatewayVersion(),
      gatewayUrl: `http://127.0.0.1:${String(this.deps.getGatewayPort())}`,
      secretFile: this.deps.getBridgeSecretFile(),
      remoteApproval: this.deps.isRemoteApprovalEnabled('antigravity'),
    }
    atomicWriteSync(join(dir, 'bridge-config.json'), `${JSON.stringify(cfg, null, 2)}\n`, 0o600)
  }

  /** 网关启动时若检测到已安装插件，静默对齐最新端口与密钥路径。 */
  syncInstalledConfigs(): void {
    const dir = antigravityPluginDir()
    if (existsSync(join(dir, 'plugin.json'))) {
      try {
        this.writeAntigravityBridgeConfig(dir)
      } catch {
        // best effort
      }
    }
  }

  getPluginInfo(backendId: BackendId): CompanionPluginInfo | null {
    if (backendId !== 'antigravity') {
      return null
    }
    const dir = antigravityPluginDir()
    const manifestPath = join(dir, 'plugin.json')
    const hookPath = join(dir, 'hooks.json')
    const scriptPath = join(dir, 'bridge-hook.mjs')
    const installed = existsSync(manifestPath) && existsSync(hookPath) && existsSync(scriptPath)
    let version = ''
    if (installed) {
      try {
        const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
        version = typeof m.version === 'string' ? m.version : 'installed'
      } catch {
        version = 'installed'
      }
    }
    const gwVer = this.deps.getGatewayVersion()
    const enabled = installed ? this.readGlobalPluginEnabled(ANTIGRAVITY_PLUGIN_DIR_NAME) : false
    return {
      id: ANTIGRAVITY_PLUGIN_DIR_NAME,
      backendId: 'antigravity',
      name: 'Antigravity 增强桥接插件',
      supported: true,
      installed,
      enabled,
      version,
      upToDate: installed && version === gwVer,
      remoteApproval: this.deps.isRemoteApprovalEnabled('antigravity'),
      liveConnected: this.deps.isLiveConnected('antigravity'),
      installDir: `~/.gemini/config/plugins/${ANTIGRAVITY_PLUGIN_DIR_NAME}`,
      features: [
        '毫秒级生命周期与工具轨迹实时推送',
        '手机端重命名、归档、置顶与删除会话',
        '可选手机远程拦截审批非只读工具',
      ],
    }
  }

  installPlugin(backendId: BackendId): CompanionPluginInfo {
    if (backendId !== 'antigravity') {
      throw new Error(`${backendId} 配套增强插件将在二期开放`)
    }
    const dir = antigravityPluginDir()
    mkdirSync(dir, { recursive: true })
    const gwVer = this.deps.getGatewayVersion()
    const manifest = {
      name: ANTIGRAVITY_PLUGIN_DIR_NAME,
      version: gwVer,
      author: 'Agent Mobile',
      homepage: 'https://github.com/hyfdracula/dsh-mobile-connect',
    }
    atomicWriteSync(join(dir, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    atomicWriteSync(join(dir, 'hooks.json'), `${JSON.stringify(buildHooksJson(), null, 2)}\n`)
    atomicWriteSync(join(dir, 'bridge-hook.mjs'), buildBridgeHookScript())
    this.writeAntigravityBridgeConfig(dir)
    this.writeGlobalPluginEnabled(ANTIGRAVITY_PLUGIN_DIR_NAME, true)
    const info = this.getPluginInfo('antigravity')
    if (!info) throw new Error('插件状态读取失败')
    return info
  }

  uninstallPlugin(backendId: BackendId): CompanionPluginInfo {
    if (backendId !== 'antigravity') {
      throw new Error(`不支持的后端插件: ${backendId}`)
    }
    const dir = antigravityPluginDir()
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
    this.writeGlobalPluginEnabled(ANTIGRAVITY_PLUGIN_DIR_NAME, null)
    const info = this.getPluginInfo('antigravity')
    if (!info) throw new Error('插件状态读取失败')
    return info
  }

  configurePlugin(backendId: BackendId, opts: { remoteApproval?: boolean; enabled?: boolean }): CompanionPluginInfo {
    if (backendId !== 'antigravity') {
      throw new Error(`不支持的后端插件: ${backendId}`)
    }
    if (typeof opts.remoteApproval === 'boolean') {
      this.deps.setRemoteApprovalEnabled('antigravity', opts.remoteApproval)
    }
    const dir = antigravityPluginDir()
    if (typeof opts.enabled === 'boolean' && existsSync(join(dir, 'plugin.json'))) {
      this.writeGlobalPluginEnabled(ANTIGRAVITY_PLUGIN_DIR_NAME, opts.enabled)
    }
    if (existsSync(join(dir, 'plugin.json'))) {
      this.writeAntigravityBridgeConfig(dir)
    }
    const info = this.getPluginInfo('antigravity')
    if (!info) throw new Error('插件状态读取失败')
    return info
  }
}
