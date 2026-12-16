/**
 * Kage-side plan approval.
 * The agent may run `plan approve --kage-issue <issue-id>`. That command
 * lists the issue's comments with the local `kage` CLI and approves only
 * when a member comment both contains the current plan hash and approves it.
 * Bare `plan approve` stays a user terminal command.
 */

import { spawnSync } from 'node:child_process'
import { approvePlan, planHash, readRun, writeRun } from './store.js'
import { tokenize } from './shell.js'

const ISSUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const HASH_CONTEXT = 80
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const NEGATED_APPROVAL = /(?:没有|不要|拒绝|否决|没|勿|别|未|不)\s*(?:批准|同意)+|(?:\b(?:do\s+not|don'?t|cannot|can'?t|never|not|no)\s+)approv(?:e|ed|al)\b|\b(?:no|not|never)\s+lgtm\b/i
const POSITIVE_APPROVAL = /批准|同意|\bapprov(?:e|ed|al)\b|\blgtm\b/i

/**
 * Issue id from a shell segment, when this is exactly the agent-allowed form.
 * Env assignments and a flag buried in one quoted argument do not count.
 * @param {string} segment
 * @returns {string | undefined}
 */
export function kageIssueId(segment) {
  if (typeof segment !== 'string' || segment.trim() === '') return undefined
  const tokens = tokenize(segment)
  if (tokens.some(token => ENV_ASSIGNMENT.test(token))) return undefined
  const args = planApproveArgs(tokens)
  if (!args) return undefined
  const value = kageIssueFromArgs(args)
  if (!value || !ISSUE_ID.test(value)) return undefined
  return value
}

/**
 * Value of `--kage-issue` in an argv tail. Undefined when the flag is absent.
 * An empty string means the flag was present without a usable value.
 * @param {string[]} args
 * @returns {string | undefined}
 */
export function kageIssueFromArgs(args) {
  const exact = '--kage-issue'
  const prefix = '--kage-issue='
  let found
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === exact) {
      const next = args[index + 1]
      found = next === undefined || next.startsWith('--') ? '' : next
      if (found !== '') index += 1
      continue
    }
    if (token.startsWith(prefix)) found = token.slice(prefix.length)
  }
  return found
}

/**
 * @param {string} value
 */
export function assertKageIssueId(value) {
  if (typeof value !== 'string' || !ISSUE_ID.test(value)) {
    throw new Error('kage issue id must be 1-128 characters of letters, digits, and . _ : / -')
  }
  return value
}

/**
 * @param {string} workspace
 * @param {string} issueId
 * @param {{ spawn?: typeof spawnSync, env?: NodeJS.ProcessEnv }} [options]
 */
export function approveFromKage(workspace, issueId, options = {}) {
  const id = assertKageIssueId(issueId)
  const run = readRun(workspace)
  if (!run) throw new Error('run is not initialized')
  if (!run.planRequired) throw new Error('this playbook does not require a plan')
  const hash = planHash(workspace)
  if (!hash) throw new Error('save a plan before approving it')
  const comments = readKageComments(id, options)
  if (!comments.some(comment => commentApprovesPlan(comment, hash))) {
    throw new Error(`no member comment approves the current plan hash ${hash}`)
  }
  const previous = run.approvedPlanHash ?? null
  const approved = approvePlan(workspace)
  if (approved.planHash !== hash) {
    const current = readRun(workspace)
    current.approvedPlanHash = previous
    writeRun(workspace, current)
    throw new Error('plan changed while checking Kage comments')
  }
  return approved
}

/**
 * @param {string} issueId
 * @param {{ spawn?: typeof spawnSync, env?: NodeJS.ProcessEnv }} [options]
 */
export function readKageComments(issueId, options = {}) {
  const id = assertKageIssueId(issueId)
  const spawn = options.spawn ?? spawnSync
  /** @type {import('node:child_process').SpawnSyncOptions} */
  const spawnOptions = {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  }
  if (options.env) spawnOptions.env = options.env
  // Default output is already JSON. `--json` is an unknown flag and exits 1.
  const result = spawn('kage', ['issue', 'comment', 'list', id], spawnOptions)
  if (!result || result.error || result.status !== 0) throw new Error(kageFailure(result))
  return parseKageComments(result.stdout)
}

/**
 * @param {string} stdout
 */
export function parseKageComments(stdout) {
  if (typeof stdout !== 'string') throw new Error('kage output is not JSON')
  const text = stdout.trim().replace(/^\uFEFF/, '')
  if (text === '') throw new Error('kage output is not JSON')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('kage output is not JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.items)) {
    throw new Error('kage output has no items array')
  }
  return parsed.items
}

/**
 * A comment counts only when author_type is member, the current hash is
 * present, and an approval phrase sits next to that hash. agent and system
 * comments never count. actor_type is not an author.
 * @param {unknown} comment
 * @param {string | null} hash
 */
export function commentApprovesPlan(comment, hash) {
  if (!comment || typeof comment !== 'object') return false
  if (/** @type {{ author_type?: unknown }} */ (comment).author_type !== 'member') return false
  if (typeof hash !== 'string' || hash.length === 0) return false
  const text = commentText(/** @type {Record<string, unknown>} */ (comment))
  return textApprovesHash(text, hash)
}

/**
 * True when the text approves a plan. Negated phrases do not count.
 * @param {string} text
 */
export function indicatesPlanApproval(text) {
  if (typeof text !== 'string' || text.trim() === '') return false
  if (NEGATED_APPROVAL.test(text)) return false
  return POSITIVE_APPROVAL.test(text)
}

/**
 * @param {string[]} tokens
 * @returns {string[] | undefined}
 */
function planApproveArgs(tokens) {
  for (let index = 0; index < tokens.length - 2; index += 1) {
    if (tokens[index + 1] !== 'plan' || tokens[index + 2] !== 'approve') continue
    if (!isAtelierInvoker(tokens[index], tokens[index - 1])) continue
    return tokens.slice(index + 3)
  }
  return undefined
}

/**
 * @param {string | undefined} command
 * @param {string | undefined} previous
 */
function isAtelierInvoker(command, previous) {
  if (typeof command !== 'string') return false
  if (command === 'atelier' || command.endsWith('/atelier') || command.endsWith('\\atelier')) return true
  if (!command.endsWith('atelier.mjs')) return false
  if (previous === undefined) return true
  return previous === 'node' || previous.endsWith('/node') || previous.endsWith('\\node')
}

/**
 * @param {Record<string, unknown>} comment
 */
function commentText(comment) {
  const parts = []
  if (typeof comment.body === 'string') parts.push(comment.body)
  if (typeof comment.content === 'string') parts.push(comment.content)
  return parts.join('\n')
}

/**
 * @param {string} text
 * @param {string} hash
 */
function textApprovesHash(text, hash) {
  let from = 0
  while (from <= text.length - hash.length) {
    const at = text.indexOf(hash, from)
    if (at === -1) return false
    const window = text.slice(Math.max(0, at - HASH_CONTEXT), Math.min(text.length, at + hash.length + HASH_CONTEXT))
    if (indicatesPlanApproval(window)) return true
    from = at + hash.length
  }
  return false
}

/**
 * @param {import('node:child_process').SpawnSyncReturns<string> | null | undefined} result
 */
function kageFailure(result) {
  if (!result) return 'kage issue comment list failed'
  if (result.error) {
    const code = result.error.code ? ` ${result.error.code}` : ''
    return `kage is not available:${code} ${result.error.message}`.replace(/\s+/g, ' ').trim()
  }
  const detail = `${result.stderr ?? ''}`.replace(/\s+/g, ' ').trim().slice(0, 300)
  const status = typeof result.status === 'number' ? result.status : 'null'
  return detail
    ? `kage issue comment list failed (exit ${status}): ${detail}`
    : `kage issue comment list failed (exit ${status})`
}
