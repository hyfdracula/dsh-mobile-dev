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
  setAntigravityBridgeLiveHint,
} from './antigravity-transcript.ts'
import type { ChatMessage } from '../transcript.ts'
import { killProcessTree, resolveCliCommand, spawnCli } from './process-util.ts'
import {
  formatSessionId,
  type BackendAskState,
  type BackendCapabilities,
  type BackendImageInput,
  type BackendMessagesResult,
  type BackendModelEffort,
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
  reasoningEffort: true,
  planMode: false,
  goalMode: false,
  compact: false,
  fork: false,
  archivePin: true,
  webConsole: false,
  renameSession: true,
  deleteSession: true,
}

const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh)$/i
const EFFORT_ORDER: readonly string[] = ['low', 'medium', 'high', 'xhigh']
const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
}

function normMsgText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export class AntigravityBackend extends AcpSessionBackend {
  readonly id = 'antigravity' as const
  readonly label = 'Antigravity'
  readonly kind = 'builtin' as const
  readonly capabilities = ANTIGRAVITY_CAPABILITIES

  private bridgeBus: BridgeBus | null = null
  private readonly createdRawIds = new Set<string>()
  private readonly deletedRawIds = new Set<string>()
  private readonly phoneTurnBuffer = new Map<string, ChatMessage[]>()
  private readonly rawVariantByKey = new Map<string, string>()
  private readonly groupedBaseIds = new Set<string>()
  private readonly defaultEffortByBase = new Map<string, string>()

  attachBridgeBus(bus: BridgeBus): void {
    this.bridgeBus = bus
  }

  protected override normalizeModelsCatalog(raw: BackendModelOption[]): BackendModelOption[] {
    this.rawVariantByKey.clear()
    this.groupedBaseIds.clear()
    this.defaultEffortByBase.clear()

    interface Bucket {
      baseId: string
      baseName: string
      variants: Array<{ effort: string; rawId: string; rawName: string; desc?: string }>
    }

    const order: string[] = []
    const buckets = new Map<string, Bucket>()
    const standalone = new Map<string, BackendModelOption>()

    for (const item of raw) {
      const m = EFFORT_SUFFIX_RE.exec(item.id)
      if (!m) {
        if (!standalone.has(item.id)) {
          standalone.set(item.id, { ...item, efforts: [], defaultEffort: '' })
          order.push(`S:${item.id}`)
        }
        continue
      }
      const baseId = (m[1] as string).toLowerCase()
      const effort = (m[2] as string).toLowerCase()
      const cleanName = item.name.replace(/\s*\((low|medium|high|xhigh|extra)\)\s*$/i, '').trim() || baseId
      let b = buckets.get(baseId)
      if (!b) {
        b = { baseId, baseName: cleanName, variants: [] }
        buckets.set(baseId, b)
        order.push(`G:${baseId}`)
      }
      if (!b.variants.some((v) => v.effort === effort)) {
        b.variants.push({ effort, rawId: item.id, rawName: item.name, desc: item.description })
      }
    }

    const out: BackendModelOption[] = []
    for (const token of order) {
      if (token.startsWith('S:')) {
        const s = standalone.get(token.slice(2))
        if (s) out.push(s)
        continue
      }
      const b = buckets.get(token.slice(2))
      if (!b) continue
      if (b.variants.length <= 1) {
        const only = b.variants[0]
        if (only) {
          out.push({
            id: only.rawId,
            name: only.rawName,
            provider: this.id,
            description: only.desc,
            efforts: [],
            defaultEffort: '',
          })
        }
        continue
      }
      b.variants.sort((a, c) => {
        const ia = EFFORT_ORDER.indexOf(a.effort)
        const ic = EFFORT_ORDER.indexOf(c.effort)
        return (ia < 0 ? 99 : ia) - (ic < 0 ? 99 : ic)
      })
      const efforts: BackendModelEffort[] = []
      for (const v of b.variants) {
        this.rawVariantByKey.set(`${b.baseId}|${v.effort}`, v.rawId)
        efforts.push({ id: v.effort, name: EFFORT_LABELS[v.effort] ?? v.effort })
      }
      const defEff = b.variants.some((v) => v.effort === 'high')
        ? 'high'
        : (b.variants.some((v) => v.effort === 'medium') ? 'medium' : (b.variants[0]?.effort ?? ''))
      this.groupedBaseIds.add(b.baseId)
      this.defaultEffortByBase.set(b.baseId, defEff)
      out.push({
        id: b.baseId,
        name: b.baseName,
        provider: this.id,
        description: b.variants[0]?.desc,
        efforts,
        defaultEffort: defEff,
      })
    }
    return out
  }

  private presentModelSelection(rawModel: string): { model: string; reasoningEffort: string } {
    const trimmed = rawModel.trim()
    if (!trimmed) return { model: '', reasoningEffort: '' }
    const m = EFFORT_SUFFIX_RE.exec(trimmed)
    if (m) {
      const baseId = (m[1] as string).toLowerCase()
      const effort = (m[2] as string).toLowerCase()
      if (this.groupedBaseIds.has(baseId) || this.cachedModels.length === 0) {
        return { model: baseId, reasoningEffort: effort }
      }
    }
    if (this.groupedBaseIds.has(trimmed.toLowerCase())) {
      const baseId = trimmed.toLowerCase()
      return { model: baseId, reasoningEffort: this.defaultEffortByBase.get(baseId) ?? '' }
    }
    return { model: trimmed, reasoningEffort: '' }
  }

  protected override resolveModelTarget(
    model: string,
    reasoningEffort?: string,
  ): { acpModelId: string; baseModel?: string; thoughtLevel?: string } {
    const cleanModel = model.trim()
    const cleanEffort = (reasoningEffort ?? '').trim().toLowerCase()
    const m = EFFORT_SUFFIX_RE.exec(cleanModel)
    if (m) {
      const baseId = (m[1] as string).toLowerCase()
      const eff = cleanEffort || (m[2] as string).toLowerCase()
      const mapped = this.rawVariantByKey.get(`${baseId}|${eff}`) ?? `${baseId}-${eff}`
      return { acpModelId: mapped, baseModel: baseId, thoughtLevel: eff }
    }
    const lower = cleanModel.toLowerCase()
    if (cleanEffort) {
      const mapped = this.rawVariantByKey.get(`${lower}|${cleanEffort}`) ?? `${cleanModel}-${cleanEffort}`
      return { acpModelId: mapped, baseModel: cleanModel, thoughtLevel: cleanEffort }
    }
    if (this.groupedBaseIds.has(lower)) {
      const defEff = this.defaultEffortByBase.get(lower) ?? 'high'
      const mapped = this.rawVariantByKey.get(`${lower}|${defEff}`) ?? `${cleanModel}-${defEff}`
      return { acpModelId: mapped, baseModel: cleanModel, thoughtLevel: defEff }
    }
    return { acpModelId: cleanModel, baseModel: cleanModel }
  }

  protected override onPhoneTurnMessage(rawId: string, msg: ChatMessage): void {
    const textNorm = normMsgText(msg.text)
    if (!textNorm && !msg.thinking && (!msg.tools || msg.tools.length === 0)) return
    let buf = this.phoneTurnBuffer.get(rawId)
    if (!buf) {
      buf = []
      this.phoneTurnBuffer.set(rawId, buf)
    }
    buf.push({
      ...msg,
      tools: msg.tools ? msg.tools.map((t) => ({ ...t })) : undefined,
    })
    if (buf.length > 20) {
      buf.splice(0, buf.length - 20)
    }
  }

  handleBridgeHookEvent(ev: BridgeHookEvent): void {
    if (ev.backend !== 'antigravity' || !ev.rawId) return
    const cache = this.getOrCreateCache(ev.rawId, ev.cwd)
    if (ev.model && (!cache.pinnedModel || Date.now() > cache.pinnedModelAt + 3000)) {
      cache.model = ev.model
    }
    cache.updatedAt = Date.now()

    if (ev.event === 'Stop') {
      setAntigravityBridgeLiveHint(ev.rawId, { running: false })
      // 若当前没有本机手机发起的 ACP 回合在跑，再发出桌面端完成通知
      if (!super.isRunning(ev.rawId)) {
        cache.running = false
        this.emit(ev.rawId, { type: 'done', running: false })
        this.triggerNotify(ev.rawId, 'done', ev.terminationReason === 'ERROR' ? 'error' : 'completed')
      }
      return
    }

    if (ev.event === 'PreToolUse' && ev.toolName) {
      setAntigravityBridgeLiveHint(ev.rawId, {
        running: true,
        toolId: ev.toolId,
        toolName: ev.toolName,
        toolInput: ev.toolInput,
        toolStatus: 'run',
      })
      // 桌面端执行工具时只驱动磁盘快照刷新，避免在 routes/backends.ts 生成第二个冲突的 liveAssistant 气泡
      this.emit(ev.rawId, { type: 'status', running: true })
      return
    }

    if (ev.event === 'PostToolUse' && ev.toolName) {
      setAntigravityBridgeLiveHint(ev.rawId, {
        running: true,
        toolId: ev.toolId,
        toolName: ev.toolName,
        toolStatus: ev.error ? 'err' : 'ok',
      })
      this.emit(ev.rawId, { type: 'status', running: true })
      return
    }

    setAntigravityBridgeLiveHint(ev.rawId, { running: true })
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
    this.phoneTurnBuffer.delete(rawId)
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
        const pm = this.presentModelSelection(disk.model)
        row.model = { provider: this.id, model: pm.model || disk.model, reasoningEffort: pm.reasoningEffort }
      } else if (row.model && row.model.model) {
        const pm = this.presentModelSelection(row.model.model)
        row.model = { provider: this.id, model: pm.model || row.model.model, reasoningEffort: pm.reasoningEffort || row.model.reasoningEffort }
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
      // 用户在手机显式切换并固定了模型时，只有桌面端确实执行了更新的回合才允许被 disk.model 覆盖
      const allowDiskModel =
        cache.pinnedModel === ''
        || (disk.updatedAt > 0 && disk.updatedAt > cache.pinnedModelAt + 3000)
      if (disk.model && allowDiskModel) {
        cache.model = disk.model
        if (cache.pinnedModel !== '' && disk.model !== cache.pinnedModel) {
          cache.pinnedModel = ''
          cache.pinnedEffort = ''
        }
      }
      if (disk.updatedAt > cache.updatedAt) cache.updatedAt = disk.updatedAt
      cache.loaded = true

      const merged = disk.messages.slice()
      const running = cache.running || disk.running || bridgeRunning

      // 合并手机经 ACP 发出但尚未写入 transcript_full.jsonl 的回合，防止退出重进聊天后消息消失
      const buffered = this.phoneTurnBuffer.get(rawId)
      if (buffered && buffered.length > 0) {
        const recentDisk = merged.slice(-16)
        const unmatched: ChatMessage[] = []
        for (const pm of buffered) {
          const pNorm = normMsgText(pm.text)
          const matchedInDisk = recentDisk.some((dm) => {
            if (dm.role !== pm.role) return false
            const dNorm = normMsgText(dm.text)
            if (pNorm === '' || dNorm === '') return false
            if (dNorm === pNorm) return true
            if (pNorm.length >= 12 && (dNorm.includes(pNorm.slice(0, 60)) || pNorm.includes(dNorm.slice(0, 60)))) {
              return true
            }
            return false
          })
          if (!matchedInDisk) {
            unmatched.push(pm)
          }
        }
        if (unmatched.length === 0 && !cache.running) {
          this.phoneTurnBuffer.delete(rawId)
        } else {
          // 若末尾是占位空助手气泡，先移除再按序补齐真实手机回合
          const lastM = merged[merged.length - 1]
          if (lastM && lastM.role === 'assistant' && lastM.text.trim() === '' && unmatched.length > 0) {
            merged.pop()
          }
          for (const u of unmatched) {
            merged.push({
              ...u,
              seq: merged.length + 1,
              tools: u.tools ? u.tools.map((t) => ({ ...t })) : undefined,
            })
          }
        }
      }

      // 若同时存在本机手机发起的流式回合，把未落盘的实时增量拼到末尾，避免闪回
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
      const rawEffectiveModel = cache.pinnedModel || cache.model || disk.model || ''
      const presented = this.presentModelSelection(rawEffectiveModel)
      return {
        messages: merged.slice(start),
        total: merged.length,
        hasMore: start > 0,
        model: presented.model || undefined,
        reasoningEffort: presented.reasoningEffort || undefined,
        cwd: cache.cwd,
        running,
        asking: this.getAsk(rawId).pending !== null,
        tasks,
        context: disk.context,
        stats: disk.stats,
      }
    }
    const baseRes = await super.getMessages(rawId, opts)
    const presented = this.presentModelSelection(cache.pinnedModel || baseRes.model || '')
    return {
      ...baseRes,
      model: presented.model || baseRes.model,
      reasoningEffort: presented.reasoningEffort || undefined,
    }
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
