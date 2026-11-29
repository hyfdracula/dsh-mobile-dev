/**
 * Antigravity CLI 后端适配器（基于通用 ACP 引擎驱动 `agy acp` + 可选 `agent-mobile-bridge` 增强插件）：
 * - 按官方白名单顺序探测 `agy` -> `antigravity` -> `agy_acp_server` -> `antigravity-acp`；
 * - 通过 ACP stdio 协议完成会话新建、历史重放、流式增量输出、权限审批与模型切换；
 * - 当配套 `agent-mobile-bridge` 插件就绪时，接入毫秒级 Hook 同步、远程工具审批与 `ConversationService`
 *   重命名/归档/置顶/删除会话（并内置本地 `.pbtxt` 兜底，桌面未启动时同样可用）。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BridgeBus, BridgeHookEvent } from '../bridge/bridge-bus.ts'
import { cloneTaskSteps } from '../task-steps.ts'
import { AcpSessionBackend, type AcpCliSpec } from './acp-backend.ts'
import {
  clearAntigravityAborted,
  deleteAntigravityLocalArtifacts,
  invalidateAntigravitySessionIndex,
  markAntigravityAborted,
  mutateAntigravityPbtxtAnnotation,
  probeAntigravityDiskActivity,
  readAntigravitySessionIndex,
  readAntigravityTranscript,
} from './antigravity-transcript.ts'
import { killProcessTree, resolveCliCommand, spawnCli } from './process-util.ts'
import {
  formatSessionId,
  type BackendAskState,
  type BackendCapabilities,
  type BackendImageInput,
  type BackendMessagesResult,
  type BackendModelOption,
  type BackendPendingAsk,
  type BackendSessionRow,
} from './types.ts'

export const ANTIGRAVITY_CAPABILITIES: BackendCapabilities = {
  listExistingSessions: true,
  historyReplay: true,
  streamDelta: true,
  approval: true,
  abort: true,
  images: true,
  files: false,
  modelSwitch: true,
  reasoningEffort: false,
  planMode: false,
  goalMode: false,
  compact: false,
  fork: false,
  archivePin: true,
  webConsole: false,
  renameSession: true,
  deleteSession: true,
}

export class AntigravityBackend extends AcpSessionBackend {
  readonly id = 'antigravity' as const
  readonly label = 'Antigravity'
  readonly kind = 'builtin' as const
  readonly capabilities = ANTIGRAVITY_CAPABILITIES

  private bridgeBus: BridgeBus | null = null
  private readonly createdRawIds = new Set<string>()
  private readonly deletedRawIds = new Set<string>()

  attachBridgeBus(bus: BridgeBus): void {
    this.bridgeBus = bus
  }

  handleBridgeHookEvent(ev: BridgeHookEvent): void {
    if (ev.backend !== 'antigravity' || !ev.rawId) return
    const cache = this.getOrCreateCache(ev.rawId, ev.cwd)
    if (ev.model) cache.model = ev.model
    cache.updatedAt = Date.now()

    if (ev.event === 'Stop') {
      cache.running = false
      this.emit(ev.rawId, { type: 'done', running: false })
      this.triggerNotify(ev.rawId, 'done', ev.terminationReason === 'ERROR' ? 'error' : 'completed')
      return
    }

    if (ev.event === 'PreToolUse' && ev.toolName) {
      this.emit(ev.rawId, {
        type: 'tool',
        toolId: ev.toolId,
        toolName: ev.toolName,
        toolInput: ev.toolInput,
        toolStatus: 'running',
        running: true,
      })
      return
    }

    if (ev.event === 'PostToolUse' && ev.toolName) {
      this.emit(ev.rawId, {
        type: 'tool',
        toolId: ev.toolId,
        toolName: ev.toolName,
        toolStatus: ev.error ? 'error' : 'done',
        running: true,
      })
      return
    }

    this.emit(ev.rawId, { type: 'status', running: true })
  }

  handleBridgeApprovalChanged(rawId: string, ask: BackendPendingAsk | null): void {
    this.emit(rawId, { type: 'ask', asking: ask !== null, ask })
    if (ask !== null) {
      this.triggerNotify(rawId, 'asking')
    }
  }

  private triggerNotify(rawId: string, kind: 'done' | 'asking', status?: string): void {
    const title = this.sessions.get(rawId)?.title || this.defaultSessionTitle(false)
    const hook = (this as unknown as { notifyHook?: ((e: { sessionId: string; title: string; kind: 'done' | 'asking'; status?: string }) => void) | null }).notifyHook
    try {
      hook?.({ sessionId: formatSessionId(this.id, rawId), title, kind, status })
    } catch {
      // isolate notify errors
    }
  }

  protected autoApprovePermissions(): boolean {
    return true
  }

  protected override autoInitForList(): boolean {
    return true
  }

  override isRunning(rawId: string): boolean {
    if (super.isRunning(rawId)) return true
    if (this.bridgeBus?.isSessionRunningViaBridge('antigravity', rawId)) return true
    return probeAntigravityDiskActivity(rawId).running
  }

  override getAsk(rawId: string): BackendAskState {
    const bridgeAsk = this.bridgeBus?.getPendingApproval('antigravity', rawId) ?? null
    if (bridgeAsk) return { pending: bridgeAsk }
    return super.getAsk(rawId)
  }

  override async answerAsk(rawId: string, askId: string, answers: Record<string, string>): Promise<boolean> {
    if (this.bridgeBus?.answerPendingApproval('antigravity', rawId, askId, answers)) {
      return true
    }
    return await super.answerAsk(rawId, askId, answers)
  }

  override async createSession(cwd: string, opts?: { title?: string; model?: string }): Promise<BackendSessionRow> {
    const row = await super.createSession(cwd, opts)
    this.createdRawIds.add(row.rawId)
    this.deletedRawIds.delete(row.rawId)
    return row
  }

  override async sendMessage(
    rawId: string,
    text: string,
    opts?: { images?: BackendImageInput[]; model?: string; cwd?: string },
  ): Promise<{ ok: boolean; runId?: string; status?: string }> {
    clearAntigravityAborted(rawId)
    this.deletedRawIds.delete(rawId)
    return await super.sendMessage(rawId, text, opts)
  }

  override async abort(rawId: string): Promise<boolean> {
    markAntigravityAborted(rawId)
    this.bridgeBus?.cancelPendingApproval('antigravity', rawId)
    return await super.abort(rawId)
  }

  async renameSession(rawId: string, title: string): Promise<boolean> {
    const cleanTitle = title.trim()
    if (!cleanTitle) return false
    const lsRes = await this.bridgeBus?.callAntigravityConversationService('UpdateConversation', {
      conversationId: rawId,
      annotations: { title: cleanTitle },
    })
    const localOk = mutateAntigravityPbtxtAnnotation(rawId, { title: cleanTitle })
    const cache = this.sessions.get(rawId)
    if (cache) cache.title = cleanTitle
    invalidateAntigravitySessionIndex()
    return Boolean(lsRes?.ok || localOk)
  }

  async archiveSession(rawId: string, archived: boolean): Promise<boolean> {
    const lsRes = await this.bridgeBus?.callAntigravityConversationService('UpdateConversation', {
      conversationId: rawId,
      annotations: { archived },
    })
    const localOk = mutateAntigravityPbtxtAnnotation(rawId, { archived })
    if (archived) {
      this.createdRawIds.delete(rawId)
    }
    invalidateAntigravitySessionIndex()
    return Boolean(lsRes?.ok || localOk)
  }

  async pinSession(rawId: string, pinned: boolean): Promise<boolean> {
    const lsRes = await this.bridgeBus?.callAntigravityConversationService('UpdateConversation', {
      conversationId: rawId,
      annotations: { pinned },
    })
    const localOk = mutateAntigravityPbtxtAnnotation(rawId, { pinned })
    invalidateAntigravitySessionIndex()
    return Boolean(lsRes?.ok || localOk)
  }

  async deleteSession(rawId: string): Promise<boolean> {
    await this.abort(rawId).catch(() => false)
    const lsRes = await this.bridgeBus?.callAntigravityConversationService('DeleteConversation', {
      conversationId: rawId,
    })
    const localOk = deleteAntigravityLocalArtifacts(rawId)
    this.sessions.delete(rawId)
    this.createdRawIds.delete(rawId)
    this.deletedRawIds.add(rawId)
    invalidateAntigravitySessionIndex()
    return Boolean(lsRes?.ok || localOk)
  }

  private isSameDirPath(a: string, b: string): boolean {
    const norm = (s: string): string => s.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const na = norm(a)
    const nb = norm(b)
    return na !== '' && na === nb
  }

  override async listSessions(limit = 40, opts?: { includeArchived?: boolean }): Promise<BackendSessionRow[]> {
    const includeArchived = opts?.includeArchived === true
    // 先取足量原始列表，避免桌面端大量已归档历史会话把当前活跃会话挤出 limit 截断
    const rawRows = await super.listSessions(Math.max(limit * 5, 200))
    const index = readAntigravitySessionIndex()
    const home = homedir()
    const byId = new Map<string, BackendSessionRow>()

    for (const row of rawRows) {
      if (this.deletedRawIds.has(row.rawId)) continue
      const meta = index.get(row.rawId)
      const inMemRunning = super.isRunning(row.rawId)
      const isCreatedHere = this.createdRawIds.has(row.rawId)
      if (meta && (meta.isSubagent || meta.killed || meta.isOrphanStub) && !inMemRunning && !isCreatedHere) {
        continue
      }
      if (meta?.archived && !inMemRunning) {
        this.createdRawIds.delete(row.rawId)
        if (!includeArchived) continue
      }
      byId.set(row.rawId, row)
    }

    // 补充桌面端 conversation_summaries.db 中存在但 ACP 列表暂未返回的会话
    for (const meta of index.values()) {
      if (this.deletedRawIds.has(meta.rawId) || byId.has(meta.rawId)) continue
      if (meta.isSubagent || meta.killed || meta.isOrphanStub) continue
      if (meta.archived && !includeArchived) continue
      const displayCwd = meta.workspaceUri ? this.normalizeSessionCwd(meta.workspaceUri) : ''
      const title = meta.title || this.defaultSessionTitle(false)
      const cache = this.getOrCreateCache(meta.rawId, displayCwd || home, title)
      if (meta.updatedAt > 0) cache.updatedAt = meta.updatedAt
      byId.set(meta.rawId, {
        id: formatSessionId(this.id, meta.rawId),
        rawId: meta.rawId,
        backend: this.id,
        title: meta.title || cache.title,
        cwd: displayCwd,
        updatedAt: meta.updatedAt > 0 ? meta.updatedAt : cache.updatedAt,
        running: cache.running,
        asking: this.getAsk(meta.rawId).pending !== null,
        archived: meta.archived,
        pinned: meta.pinned,
        model: cache.model ? { provider: this.id, model: cache.model, reasoningEffort: '' } : null,
      })
    }

    const activeRows: BackendSessionRow[] = []
    const archivedRows: BackendSessionRow[] = []
    for (const row of byId.values()) {
      const meta = index.get(row.rawId)
      const disk = probeAntigravityDiskActivity(row.rawId)

      if (meta?.title) row.title = meta.title
      row.archived = meta?.archived === true
      row.pinned = meta?.pinned === true
      row.asking = this.getAsk(row.rawId).pending !== null

      if (meta?.workspaceUri) {
        row.cwd = this.normalizeSessionCwd(meta.workspaceUri)
      } else if (this.isSameDirPath(row.cwd, home)) {
        // 未分配 Project 的会话不展示系统用户主目录名
        row.cwd = ''
      }

      // 优先采信磁盘真实活跃时间，彻底覆盖 ACP session/list 缺省回退生成的网关启动时刻
      const authoritativeUpdatedAt = Math.max(meta?.updatedAt ?? 0, disk.updatedAt)
      if (authoritativeUpdatedAt > 0) {
        row.updatedAt = authoritativeUpdatedAt
        const cache = this.getOrCreateCache(row.rawId, row.cwd || home, row.title)
        cache.updatedAt = authoritativeUpdatedAt
      }

      if (disk.running || this.bridgeBus?.isSessionRunningViaBridge('antigravity', row.rawId)) {
        row.running = true
      }
      if (disk.model && !row.model) {
        row.model = { provider: this.id, model: disk.model, reasoningEffort: '' }
      }
      if (disk.preview) {
        row.preview = disk.preview
      } else if (meta?.preview && !row.preview) {
        row.preview = meta.preview
      }

      if (row.archived) {
        archivedRows.push(row)
      } else {
        activeRows.push(row)
      }
    }

    activeRows.sort((a, b) => b.updatedAt - a.updatedAt)
    archivedRows.sort((a, b) => b.updatedAt - a.updatedAt)
    const slicedActive = activeRows.slice(0, limit)

    // 对前 8 条活跃会话读取增量磁盘转录，确保列表摘要始终展示最新一条消息而非首句
    let lazyReads = 0
    for (const row of slicedActive) {
      if (lazyReads >= 8) break
      const disk = probeAntigravityDiskActivity(row.rawId)
      if (disk.preview) {
        row.preview = disk.preview
        continue
      }
      const snap = readAntigravityTranscript(row.rawId)
      lazyReads += 1
      if (!snap) continue
      if (snap.preview) row.preview = snap.preview
      if (snap.running) row.running = true
      if (snap.model && !row.model) {
        row.model = { provider: this.id, model: snap.model, reasoningEffort: '' }
      }
      if (snap.updatedAt > row.updatedAt) {
        row.updatedAt = snap.updatedAt
      }
    }

    slicedActive.sort((a, b) => b.updatedAt - a.updatedAt)
    if (!includeArchived) {
      return slicedActive
    }
    return [...slicedActive, ...archivedRows.slice(0, Math.min(limit, 30))]
  }

  override async getMessages(
    rawId: string,
    opts?: { limit?: number; offset?: number; compact?: boolean },
  ): Promise<BackendMessagesResult> {
    const cache = this.getOrCreateCache(rawId)
    const disk = readAntigravityTranscript(rawId)
    const bridgeRunning = this.bridgeBus?.isSessionRunningViaBridge('antigravity', rawId) === true
    if (disk !== null && disk.messages.length > 0) {
      if (disk.model) cache.model = disk.model
      if (disk.updatedAt > cache.updatedAt) cache.updatedAt = disk.updatedAt
      cache.loaded = true

      // 若同时存在本机手机发起的流式回合，把未落盘的实时增量拼到末尾，避免闪回
      const merged = disk.messages.slice()
      const running = cache.running || disk.running || bridgeRunning
      if (cache.running && cache.activeAssistant) {
        const live = cache.activeAssistant
        const tail = merged[merged.length - 1]
        if (tail && tail.role === 'assistant') {
          if (live.text.length > tail.text.length) tail.text = live.text
          if ((live.thinking?.length ?? 0) > (tail.thinking?.length ?? 0)) tail.thinking = live.thinking
          if ((live.tools?.length ?? 0) > (tail.tools?.length ?? 0)) tail.tools = live.tools
        } else if (live.text || live.thinking || (live.tools && live.tools.length > 0)) {
          merged.push({ ...live, seq: merged.length + 1 })
        }
      }

      const lim = opts?.limit && opts.limit > 0 ? opts.limit : merged.length
      const start = Math.max(0, merged.length - lim)
      const tasks = cache.running && cache.tasks.length > 0
        ? cloneTaskSteps(cache.tasks)
        : (disk.tasks.length > 0 ? disk.tasks : cloneTaskSteps(cache.tasks))
      return {
        messages: merged.slice(start),
        total: merged.length,
        hasMore: start > 0,
        model: cache.model || disk.model || undefined,
        cwd: cache.cwd,
        running,
        asking: this.getAsk(rawId).pending !== null,
        tasks,
        context: disk.context,
        stats: disk.stats,
      }
    }
    return await super.getMessages(rawId, opts)
  }

  protected override async listModelsViaCliFallback(): Promise<BackendModelOption[]> {
    const spec = this.ensureSpec()
    if (!spec || spec.args[0] !== 'acp') return []
    return await new Promise<BackendModelOption[]>((resolveModels) => {
      let out = ''
      let done = false
      const finish = (items: BackendModelOption[]): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolveModels(items)
      }
      const child = spawnCli(spec.cli, ['models'])
      const timer = setTimeout(() => {
        killProcessTree(child)
        finish([])
      }, 12_000)
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      child.on('error', () => finish([]))
      child.on('exit', () => {
        const parsed: BackendModelOption[] = []
        const seen = new Set<string>()
        for (const rawLine of out.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line) continue
          const tabIdx = line.indexOf('\t')
          let id = ''
          let name = ''
          if (tabIdx > 0) {
            id = line.slice(0, tabIdx).trim()
            name = line.slice(tabIdx + 1).trim()
          } else if (/^[a-z0-9][a-z0-9._-]{2,}$/i.test(line)) {
            id = line
            name = line
          } else {
            continue
          }
          if (!id || seen.has(id)) continue
          seen.add(id)
          parsed.push({
            id,
            name: name || id,
            provider: this.id,
          })
        }
        finish(parsed)
      })
    })
  }

  private buildAcpArgs(): string[] {
    const args: string[] = ['acp']
    const desktopDir = join(homedir(), '.gemini', 'antigravity')
    if (existsSync(desktopDir)) {
      args.push('--app-data-dir', 'antigravity')
    }
    args.push('--dangerously-skip-permissions')
    return args
  }

  protected resolveSpec(force = false): AcpCliSpec | null {
    const acpArgs = this.buildAcpArgs()
    const agy = resolveCliCommand('agy', force)
    if (agy) return { cli: agy, args: acpArgs }

    const antigravity = resolveCliCommand('antigravity', force)
    if (antigravity) return { cli: antigravity, args: acpArgs }

    const server = resolveCliCommand('agy_acp_server', force)
    if (server) return { cli: server, args: ['--dangerously-skip-permissions'] }

    const hyphenServer = resolveCliCommand('antigravity-acp', force)
    if (hyphenServer) return { cli: hyphenServer, args: ['--dangerously-skip-permissions'] }

    return null
  }

  protected missingCliMessage(): string {
    return '未检测到 agy 命令（安装 Antigravity CLI 并执行 agy acp --login 后可用）'
  }
}
