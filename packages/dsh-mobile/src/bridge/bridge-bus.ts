/**
 * 本地 Bridge 回调总线（严格绑定 `127.0.0.1` 回环地址 + 独立 `bridge-secret.key` 常量时间鉴权）：
 * - 接收各宿主增强插件（如 Antigravity `agent-mobile-bridge`）毫秒级生命周期事件（`POST /api/bridge/event`）；
 * - 提供手机端可选远程工具审批挂起网关（`POST /api/bridge/approve`，离线或超时自动放行，绝不卡死桌面端）；
 * - 在内存中暂存由本机 Hook 上报的 Antigravity `ConversationService` 连接句柄（不落盘、不外泄）。
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { formatSessionId, type BackendId, type BackendPendingAsk } from '../backends/types.ts'
import { readJson, send, tokenMatches } from '../http-util.ts'
import { record } from '../state.ts'

export interface BridgeHookEvent {
  backend: BackendId
  rawId: string
  event: string
  cwd?: string
  model?: string
  toolId?: string
  toolName?: string
  toolInput?: string
  error?: string
  terminationReason?: string
}

export interface PendingBridgeApproval {
  ask: BackendPendingAsk
  backend: BackendId
  rawId: string
  resolve: (res: { decision: 'allow' | 'deny'; reason?: string }) => void
  timer: ReturnType<typeof setTimeout>
}

export interface BridgeBusDeps {
  getBridgeSecret: () => string
  isRemoteApprovalEnabled: (backend: BackendId) => boolean
  canRouteApprovalToPhone: () => boolean
  logFile: string
  onEvent?: (ev: BridgeHookEvent) => void
  onApprovalChanged?: (backend: BackendId, rawId: string, ask: BackendPendingAsk | null) => void
}

interface AntigravityLsHandle {
  address: string
  csrfToken: string
  updatedAt: number
}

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

const LS_ADDR_RE = /^(127\.0\.0\.1|localhost):\d{2,5}$/i
const APPROVAL_TIMEOUT_MS = 24_000
const LIVE_HOOK_TTL_MS = 90_000

export function isStrictLoopbackRequest(req: IncomingMessage): boolean {
  const remote = (req.socket.remoteAddress ?? '').trim()
  const isLoopbackIp =
    remote === '127.0.0.1'
    || remote === '::1'
    || remote === '::ffff:127.0.0.1'
  if (!isLoopbackIp) return false
  // 严禁任何反向代理/Cloudflare Tunnel 转发流量伪装访问本机 Bridge 总线
  if (
    req.headers['cf-connecting-ip'] !== undefined
    || req.headers['x-forwarded-for'] !== undefined
    || req.headers['x-real-ip'] !== undefined
    || req.headers['true-client-ip'] !== undefined
  ) {
    return false
  }
  return true
}

export class BridgeBus {
  private readonly deps: BridgeBusDeps
  private antigravityLs: AntigravityLsHandle | null = null
  private readonly liveSessions = new Map<string, { running: boolean; toolName?: string; updatedAt: number }>()
  private readonly pendingApprovals = new Map<string, PendingBridgeApproval>()
  private eventListener: ((ev: BridgeHookEvent) => void) | null = null
  private approvalListener: ((backend: BackendId, rawId: string, ask: BackendPendingAsk | null) => void) | null = null

  constructor(deps: BridgeBusDeps) {
    this.deps = deps
    this.eventListener = deps.onEvent ?? null
    this.approvalListener = deps.onApprovalChanged ?? null
  }

  setListeners(hooks: {
    onEvent?: (ev: BridgeHookEvent) => void
    onApprovalChanged?: (backend: BackendId, rawId: string, ask: BackendPendingAsk | null) => void
  }): void {
    if (hooks.onEvent !== undefined) this.eventListener = hooks.onEvent
    if (hooks.onApprovalChanged !== undefined) this.approvalListener = hooks.onApprovalChanged
  }

  hasLiveAntigravityLs(): boolean {
    if (!this.antigravityLs) return false
    return Date.now() - this.antigravityLs.updatedAt < 12 * 60 * 60 * 1000
  }

  private captureLsFromBody(body: Record<string, unknown>): void {
    const addr = typeof body.lsAddress === 'string' ? body.lsAddress.trim() : ''
    const csrf = typeof body.csrfToken === 'string' ? body.csrfToken.trim() : ''
    if (addr && csrf && LS_ADDR_RE.test(addr)) {
      this.antigravityLs = {
        address: addr,
        csrfToken: csrf,
        updatedAt: Date.now(),
      }
    }
  }

  /** 调用本机运行中的 Antigravity `ConversationService` Connect HTTP+JSON 接口。 */
  async callAntigravityConversationService(
    methodName: string,
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
    const envAddr = (process.env.ANTIGRAVITY_LS_ADDRESS ?? '').trim()
    const envCsrf = (process.env.ANTIGRAVITY_CSRF_TOKEN ?? '').trim()
    const handle = this.antigravityLs
      ?? (LS_ADDR_RE.test(envAddr) && envCsrf ? { address: envAddr, csrfToken: envCsrf, updatedAt: Date.now() } : null)
    if (!handle) {
      return { ok: false, error: 'Antigravity 语言服务尚未建立连接' }
    }
    try {
      const res = await fetch(`http://${handle.address}/product.v1.ConversationService/${methodName}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          'x-antigravity-csrf-token': handle.csrfToken,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(4000),
      })
      const text = await res.text()
      if (!res.ok) {
        return { ok: false, error: text.slice(0, 200) || `HTTP ${String(res.status)}` }
      }
      let data: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(text) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        }
      } catch {
        // empty or non-json
      }
      return { ok: true, data }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, error: msg }
    }
  }

  isSessionRunningViaBridge(backend: BackendId, rawId: string): boolean {
    const key = `${backend}:${rawId}`
    const st = this.liveSessions.get(key)
    if (!st) return false
    if (Date.now() - st.updatedAt > LIVE_HOOK_TTL_MS) {
      this.liveSessions.delete(key)
      return false
    }
    return st.running
  }

  getPendingApproval(backend: BackendId, rawId: string): BackendPendingAsk | null {
    return this.pendingApprovals.get(`${backend}:${rawId}`)?.ask ?? null
  }

  answerPendingApproval(backend: BackendId, rawId: string, askId: string, answers: Record<string, string>): boolean {
    const key = `${backend}:${rawId}`
    const pending = this.pendingApprovals.get(key)
    if (!pending) return false
    if (askId && pending.ask.askId !== askId) return false
    this.pendingApprovals.delete(key)
    clearTimeout(pending.timer)

    const val = (Object.values(answers)[0] ?? '').trim().toLowerCase()
    const denied = val === 'deny' || val.includes('拒绝') || val.includes('拦截')
    pending.resolve(
      denied
        ? { decision: 'deny', reason: '手机端已拒绝本次工具执行' }
        : { decision: 'allow' },
    )
    this.approvalListener?.(backend, rawId, null)
    return true
  }

  cancelPendingApproval(backend: BackendId, rawId: string): void {
    const key = `${backend}:${rawId}`
    const pending = this.pendingApprovals.get(key)
    if (!pending) return
    this.pendingApprovals.delete(key)
    clearTimeout(pending.timer)
    pending.resolve({ decision: 'deny', reason: '会话已在手机端中止' })
    this.approvalListener?.(backend, rawId, null)
  }

  isBridgePath(path: string): boolean {
    return path === '/api/bridge/event' || path === '/api/bridge/approve' || path === '/api/bridge/ping'
  }

  async tryHandle(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<boolean> {
    if (!this.isBridgePath(path)) return false

    if (!isStrictLoopbackRequest(req)) {
      send(res, 403, { error: 'bridge endpoint restricted to 127.0.0.1 loopback' })
      return true
    }

    const givenSecret = String(req.headers['x-agent-mobile-bridge-secret'] ?? '').trim()
    const expectedSecret = this.deps.getBridgeSecret()
    if (!givenSecret || !tokenMatches(givenSecret, expectedSecret)) {
      send(res, 401, { error: 'invalid bridge secret' })
      return true
    }

    if (path === '/api/bridge/ping' && method === 'GET') {
      send(res, 200, { ok: true })
      return true
    }

    if (method !== 'POST') {
      send(res, 405, { error: 'method not allowed' })
      return true
    }

    let body: Record<string, unknown>
    try {
      body = await readJson(req, 256 * 1024)
    } catch {
      send(res, 400, { error: 'invalid json' })
      return true
    }

    this.captureLsFromBody(body)

    const backend = (typeof body.backend === 'string' && body.backend.trim() !== ''
      ? body.backend.trim().toLowerCase()
      : 'antigravity') as BackendId
    const rawId = typeof body.conversationId === 'string'
      ? body.conversationId.trim()
      : typeof body.sessionId === 'string'
        ? body.sessionId.trim()
        : ''
    const hookEvent = typeof body.hookEventName === 'string'
      ? body.hookEventName.trim()
      : typeof body.event === 'string'
        ? body.event.trim()
        : ''

    if (!rawId) {
      send(res, 200, { ok: true, decision: 'allow' })
      return true
    }

    const tc = body.toolCall && typeof body.toolCall === 'object'
      ? (body.toolCall as Record<string, unknown>)
      : null
    const toolName = typeof tc?.name === 'string' ? tc.name.trim() : ''
    const toolId = typeof tc?.id === 'string' ? tc.id.trim() : ''
    const toolArgs = tc?.args !== undefined ? JSON.stringify(tc.args).slice(0, 280) : ''

    const sessionKey = `${backend}:${rawId}`
    if (hookEvent === 'Stop') {
      this.liveSessions.set(sessionKey, { running: false, updatedAt: Date.now() })
    } else if (hookEvent) {
      this.liveSessions.set(sessionKey, { running: true, toolName: toolName || undefined, updatedAt: Date.now() })
    }

    const ev: BridgeHookEvent = {
      backend,
      rawId,
      event: hookEvent,
      cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      model: typeof body.modelName === 'string' ? body.modelName : undefined,
      toolId: toolId || undefined,
      toolName: toolName || undefined,
      toolInput: toolArgs || undefined,
      error: typeof body.error === 'string' ? body.error : undefined,
      terminationReason: typeof body.terminationReason === 'string' ? body.terminationReason : undefined,
    }
    try {
      this.eventListener?.(ev)
    } catch {
      // isolate listener errors
    }

    if (path === '/api/bridge/event') {
      send(res, 200, { ok: true })
      return true
    }

    // POST /api/bridge/approve — 仅在用户显式开启手机远程审批、非只读工具且手机可达时挂起等待
    const shouldGate =
      this.deps.isRemoteApprovalEnabled(backend)
      && this.deps.canRouteApprovalToPhone()
      && toolName !== ''
      && !READ_ONLY_TOOLS.has(toolName.toLowerCase())

    if (!shouldGate) {
      send(res, 200, { ok: true, decision: 'allow' })
      return true
    }

    // 若同会话已有旧挂起请求，先安全放行旧请求
    const prev = this.pendingApprovals.get(sessionKey)
    if (prev) {
      clearTimeout(prev.timer)
      prev.resolve({ decision: 'allow' })
      this.pendingApprovals.delete(sessionKey)
    }

    const askId = `bridge-${randomUUID().slice(0, 8)}`
    const summaryText = toolArgs ? `${toolName}\n${toolArgs}` : toolName
    const ask: BackendPendingAsk = {
      askId,
      sessionId: formatSessionId(backend, rawId),
      createdAt: Date.now(),
      questions: [
        {
          header: '远程工具审批',
          question: `允许桌面端执行工具 ${summaryText} 吗？`,
          multiSelect: false,
          options: [
            { label: '允许执行', description: '立即放行本次工具调用', value: 'allow' },
            { label: '拒绝拦截', description: '阻止本次工具执行并返回原因', value: 'deny' },
          ],
        },
      ],
    }

    await record(this.deps.logFile, `BRIDGE approve waiting session=${ask.sessionId} tool=${toolName}`)

    const decisionResult = await new Promise<{ decision: 'allow' | 'deny'; reason?: string }>((resolveDecision) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(sessionKey)
        this.approvalListener?.(backend, rawId, null)
        resolveDecision({ decision: 'allow' })
      }, APPROVAL_TIMEOUT_MS)

      this.pendingApprovals.set(sessionKey, {
        ask,
        backend,
        rawId,
        resolve: resolveDecision,
        timer,
      })
      this.approvalListener?.(backend, rawId, ask)
    })

    await record(this.deps.logFile, `BRIDGE approve decided session=${ask.sessionId} decision=${decisionResult.decision}`)
    send(res, 200, { ok: true, ...decisionResult })
    return true
  }

  dispose(): void {
    for (const p of this.pendingApprovals.values()) {
      clearTimeout(p.timer)
      p.resolve({ decision: 'allow' })
    }
    this.pendingApprovals.clear()
    this.liveSessions.clear()
  }
}
