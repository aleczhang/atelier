/**
 * Tool-guard decisions. A returned string denies the call. Undefined allows it.
 * The guard is synchronous because ctx.tools.guard() is synchronous.
 */

import path from 'node:path'
import { dangerousReason } from './danger.js'
import { splitShell, stripWrappers } from './shell.js'
import { kageIssueId } from './kage.js'
import {
  blockingFinding,
  currentBranch,
  evidenceProblem,
  isDraftPath,
  isProtectedControlPath,
  planGateClosed,
  readRun,
} from './store.js'

const MUTATIONS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
const SHELLS = new Set(['bash', 'pwsh', 'terminal_send'])
const GATE_SUBCOMMAND = /\b(?:node\s+\S*atelier\.mjs|atelier)\s+(init|plan|evidence|decision|adversary|status|fingerprint)\b/
const PLAN_APPROVE = /\b(?:node\s+\S*atelier\.mjs|atelier)\s+plan\s+approve\b/
const VERIFY_SET = /\b(?:node\s+\S*atelier\.mjs|atelier)\s+verify\s+set\b/
const USER_ONLY_MESSAGE = '不带 --kage-issue 的 plan approve，以及 verify set，只能由用户在代理之外的终端执行'
const PLAN_WRITE = /writeFile|appendFile|tools\.write\b|tools\.edit\b|tools\.apply_patch\b|child_process\b|\bspawn\s*\(|\bexec(?:File)?\s*\(|approvedPlanHash/

const READONLY_GIT = /^(?:status|diff|log|show|rev-parse|ls-files|blame|remote|rev-list|describe|shortlog|grep|check-ignore|merge-base|name-rev|cat-file|var)(?:\s|$)/

/** True when <, >, a backtick, or $( appears outside quotes. */
function hasUnquotedShellSyntax(segment) {
  let quote = ''
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]
    if (quote) {
      if (char === quote && segment[index - 1] !== '\\') quote = ''
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      continue
    }
    if (char === '<' || char === '>' || char === '`') return true
    if (char === '$' && segment[index + 1] === '(') return true
  }
  return false
}
const READONLY_BIN = /^(?:ls|cat|pwd|head|tail|wc|file|stat|which|whoami|uname|date|true|false|echo|printf|cut|sort|uniq|nl|dirname|basename|realpath|readlink|command|type|node|npm|pnpm|yarn|corepack|sed|awk|find|rg|grep)\b/

/**
 * @param {string} command
 * @param {{ workspace: string, branch?: string, run: ReturnType<typeof readRun> }} context
 */
export function judgeShell(command, context) {
  if (typeof command !== 'string' || command.trim() === '') return '命令为空'
  const danger = dangerousReason(command, { branch: context.branch })
  if (danger) return `危险命令（${danger}）`
  const control = controlWriteReason(command)
  if (control) return control
  if (planGateClosed(context.workspace, context.run) && !shellAllowedWhilePlanning(command)) {
    return '计划未批准前禁止改动代码。先保存计划，并由用户在终端执行 plan approve；在 Kage 上则由成员批准后执行 plan approve --kage-issue <issue-id>。bug 在 init 之后可以改代码。chore 不需要计划，但不会打开一个尚未批准的 feature 或 refactor。'
  }
  return undefined
}

/** @param {string} command */
export function controlWriteReason(command) {
  for (const part of splitShell(command)) {
    const segment = part.trim()
    if (!segment) continue
    if (blocksUserOnly(segment)) return USER_ONLY_MESSAGE
    const mentions = segment.includes('.dsh/atelier') || segment.includes('.dsh\\atelier') || segment.includes('approvedPlanHash')
    const gate = GATE_SUBCOMMAND.test(segment) && !blocksUserOnly(segment)
    if (mentions && !gate) return '.dsh/atelier 里的状态只能通过闸门脚本修改'
    if (gate && hasUnquotedShellSyntax(segment)) return '闸门脚本不能重定向到控制目录'
  }
  return undefined
}

/**
 * Bare `plan approve` and `verify set` stay outside the agent.
 * `plan approve --kage-issue <id>` is the one approval command the agent may run.
 * @param {string} segment
 */
function blocksUserOnly(segment) {
  if (VERIFY_SET.test(segment)) return true
  if (PLAN_APPROVE.test(segment) && kageIssueId(segment) === undefined) return true
  return false
}

/** @param {string} command */
export function shellAllowedWhilePlanning(command) {
  const segments = splitShell(command).map(stripWrappers).filter(segment => segment.trim() !== '')
  if (segments.length === 0) return false
  return segments.every(segmentAllowed)
}

/** @param {string} segment */
function segmentAllowed(segment) {
  const gate = GATE_SUBCOMMAND.test(segment) && !blocksUserOnly(segment)
  if (gate) return !hasUnquotedShellSyntax(segment)
  if (hasUnquotedShellSyntax(segment)) return false
  const tokens = segment.trim().split(/\s+/)
  if (tokens[0] === 'git') {
    const rest = segment.trim().slice(4).trim()
    if (/^branch\b/.test(rest) && /(?:^|\s)-[^\s]*[Dm]/.test(rest)) return false
    return READONLY_GIT.test(rest)
  }
  if (tokens[0] === 'find' && /(?:-delete|-exec|-execdir|-ok)\b/.test(segment)) return false
  if (tokens[0] === 'sed' && /(?:^|\s)-[^\s]*i/.test(segment)) return false
  if (tokens[0] === 'npm' || tokens[0] === 'pnpm' || tokens[0] === 'yarn') {
    return /^(?:npm|pnpm|yarn)(?:\s+run)?\s+test\b/.test(segment) || /^npm\s+--version$/.test(segment) || /^pnpm\s+--version$/.test(segment) || /^yarn\s+--version$/.test(segment)
  }
  if (tokens[0] === 'node' && tokens[1] === '--version') return true
  if (!READONLY_BIN.test(segment)) return false
  if (tokens[0] === 'node' || tokens[0] === 'npm' || tokens[0] === 'pnpm' || tokens[0] === 'yarn') return false
  return true
}

/**
 * @param {{ name?: string, args?: unknown, workspace: string, branch?: string }} input
 * @returns {string | undefined}
 */
export function judgeTool(input) {
  const name = input.name ?? ''
  const args = asRecord(input.args)
  const run = safeRun(input.workspace)
  if (SHELLS.has(name)) {
    if ((name === 'bash' || name === 'pwsh') && typeof args.workdir === 'string' && args.workdir.trim() !== '' && args.workdir !== '.') {
      const command = shellText(name, args)
      if (command && GATE_SUBCOMMAND.test(command)) return 'atelier 已拦截：闸门脚本必须在会话工作区运行，不要设置 workdir'
    }
    const command = shellText(name, args)
    if (command === undefined) return '无法读取命令参数'
    const reason = judgeShell(command, { workspace: input.workspace, branch: input.branch, run })
    return reason ? `atelier 已拦截：${reason}` : undefined
  }
  if (name === 'run_code') {
    const code = typeof args.code === 'string' ? args.code : undefined
    if (code === undefined) return 'atelier 已拦截：无法读取 run_code 的 code'
    const danger = dangerousReason(code, { branch: input.branch })
    if (danger) return `atelier 已拦截：危险命令（${danger}）`
    if (code.includes('approvedPlanHash') || PLAN_APPROVE.test(code) || VERIFY_SET.test(code)) {
      return 'atelier 已拦截：不能在程序里批准计划或改写批准记录'
    }
    if (planGateClosed(input.workspace, run) && PLAN_WRITE.test(code)) {
      return 'atelier 已拦截：计划未批准前，run_code 不能写文件或起子进程'
    }
    return undefined
  }
  if (name === 'team_task_update') return judgeComplete(args, input.workspace)
  if (MUTATIONS.has(name)) return judgeMutation(name, args, input.workspace, run)
  return undefined
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @param {string} workspace
 * @param {ReturnType<typeof readRun>} run
 */
function judgeMutation(name, args, workspace, run) {
  if (name === 'str_replace_editor' && args.command === 'view') return undefined
  const paths = mutationPaths(name, args)
  if (paths.length === 0) {
    return planGateClosed(workspace, run)
      ? 'atelier 已拦截：计划未批准前拒绝无法识别路径的写入'
      : undefined
  }
  if (paths.some(candidate => isProtectedControlPath(workspace, candidate))) {
    return 'atelier 已拦截：.dsh/atelier 里除 drafts/ 以外的文件只能由闸门脚本写入'
  }
  if (planGateClosed(workspace, run) && paths.some(candidate => !isDraftPath(workspace, candidate))) {
    return 'atelier 已拦截：计划未批准前只能写入 .dsh/atelier/drafts/'
  }
  return undefined
}

/**
 * @param {Record<string, unknown>} args
 * @param {string} workspace
 */
function judgeComplete(args, workspace) {
  if (args.action !== 'complete') return undefined
  if (typeof args.task_id !== 'string' || args.task_id === '') {
    return 'atelier 已拦截：complete 缺少 task_id'
  }
  const problem = evidenceProblem(workspace, args.task_id)
  if (problem) return `atelier 已拦截：任务 ${args.task_id} 不能标成完成：${problem}`
  const finding = blockingFinding(workspace)
  if (finding) return `atelier 已拦截：仍有未关闭的已复现缺陷 ${finding.id}。先运行 adversary recheck`
  return undefined
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @returns {string[]}
 */
export function mutationPaths(name, args) {
  if (name === 'apply_patch') return patchPaths(typeof args.input === 'string' ? args.input : '')
  if (name === 'str_replace_editor') return typeof args.path === 'string' ? [args.path] : []
  if (typeof args.file_path === 'string') return [args.file_path]
  if (typeof args.path === 'string') return [args.path]
  return []
}

/** @param {string} input */
function patchPaths(input) {
  /** @type {string[]} */
  const paths = []
  const pattern = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+)$/gm
  for (const match of input.matchAll(pattern)) {
    const raw = match[1].trim().replace(/^["']|["']$/g, '')
    if (raw) paths.push(raw)
  }
  return paths
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
function shellText(name, args) {
  if (name === 'terminal_send') return typeof args.text === 'string' ? args.text : undefined
  return typeof args.command === 'string' ? args.command : undefined
}

/** @param {unknown} value */
function asRecord(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return /** @type {Record<string, unknown>} */ (value)
  return {}
}

/** @param {string} workspace */
function safeRun(workspace) {
  try {
    return readRun(workspace)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error))
  }
}

/**
 * @param {{ workingDirectory?: { get: (session: unknown) => string } }} ctx
 * @param {{ agent?: { session?: unknown }, name?: string, arguments?: unknown }} execution
 */
export function evaluateTool(ctx, execution) {
  try {
    const workspace = resolveWorkspace(ctx, execution)
    const reason = judgeTool({
      name: execution?.name,
      args: execution?.arguments,
      workspace,
      branch: currentBranch(workspace),
    })
    return reason
  } catch (error) {
    return `atelier 闸门失败关闭：${error instanceof Error ? error.message : String(error)}`
  }
}

/** @param {{ workingDirectory?: { get: (session: unknown) => string } }} ctx @param {{ agent?: { session?: unknown } }} execution */
export function resolveWorkspace(ctx, execution) {
  const session = execution?.agent?.session
  if (session && ctx?.workingDirectory?.get) {
    const directory = ctx.workingDirectory.get(session)
    if (typeof directory === 'string' && directory.trim() !== '') return path.resolve(directory)
  }
  return process.cwd()
}
