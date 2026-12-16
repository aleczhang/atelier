/**
 * Project-local team state under `.dsh/atelier`.
 * `run.json` is the single feature, bug, or refactor run.
 * `chore.json` is a separate setup record and never consumes that run.
 * The gate script is the writer. Tool guards reject direct edits.
 */

import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { CONTROL_DIR, PLAYBOOKS } from './catalog.js'

const RUN_FILE = 'run.json'
const CHORE_FILE = 'chore.json'
const PLAN_FILE = 'plan.md'
const DECISIONS_FILE = 'decisions.tsv'
const DRAFTS_DIR = 'drafts'
const HEADER = 'recorded_at\tid\tstatus\tdecision\tcontext\n'
const TRIVIAL = /^(?:true|false|:|echo(?:\s|$)|exit\s+\d+\b|node\s+(?:-e|--eval)\b|sh\s+-c\s+['"]?(?:true|:|exit\s+\d+)\b)/i

export function controlDir(workspace) {
  return path.join(workspace, CONTROL_DIR)
}

export function runPath(workspace) {
  return path.join(controlDir(workspace), RUN_FILE)
}

export function chorePath(workspace) {
  return path.join(controlDir(workspace), CHORE_FILE)
}

export function planPath(workspace) {
  return path.join(controlDir(workspace), PLAN_FILE)
}

export function decisionsPath(workspace) {
  return path.join(controlDir(workspace), DECISIONS_FILE)
}

export function draftsDir(workspace) {
  return path.join(controlDir(workspace), DRAFTS_DIR)
}

/** @param {string} workspace */
export function readRun(workspace) {
  const file = runPath(workspace)
  if (!fs.existsSync(file)) return null
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (parsed?.version !== 1 || typeof parsed.playbook !== 'string') {
    throw new Error('run.json is not a atelier version 1 record')
  }
  return parsed
}

/** @param {string} workspace @param {Record<string, unknown>} run */
export function writeRun(workspace, run) {
  writeJson(runPath(workspace), run)
}

/** @param {string} workspace */
export function readChore(workspace) {
  const file = chorePath(workspace)
  if (!fs.existsSync(file)) return null
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (parsed?.version !== 1 || parsed.playbook !== 'chore' || typeof parsed.checkCommand !== 'string') {
    throw new Error('chore.json is not an atelier version 1 record')
  }
  return parsed
}

/** @param {string} workspace @param {Record<string, unknown>} chore */
function writeChore(workspace, chore) {
  writeJson(chorePath(workspace), chore)
}

/** @param {string} file @param {Record<string, unknown>} value */
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
  fs.renameSync(temporary, file)
}

/** @param {string} command */
export function assertRealCommand(command) {
  if (typeof command !== 'string') throw new Error('command must be a string')
  const trimmed = command.trim()
  if (trimmed.length < 6) throw new Error('command is too short to be a real check')
  if (trimmed.length > 2000) throw new Error('command is too long')
  const folded = trimmed.replace(/\s+/g, ' ')
  if (TRIVIAL.test(folded)) throw new Error('command does not run a real check')
}

/**
 * @param {string} workspace
 * @param {{ playbook: string, verifyCommand: string, ciCommand?: string }} input
 */
export function initRun(workspace, input) {
  if (!PLAYBOOKS.includes(input.playbook)) {
    throw new Error('playbook must be feature, bug, refactor, or chore')
  }
  if (input.playbook === 'chore') return initChore(workspace, input)
  if (readRun(workspace)) throw new Error('run already initialized')
  assertRealCommand(input.verifyCommand)
  const ciCommand = input.ciCommand ?? input.verifyCommand
  assertRealCommand(ciCommand)
  const run = {
    version: 1,
    playbook: input.playbook,
    planRequired: input.playbook !== 'bug',
    verifyCommand: input.verifyCommand.trim(),
    ciCommand: ciCommand.trim(),
    approvedPlanHash: null,
    evidence: {},
    ci: null,
    findings: [],
  }
  writeRun(workspace, run)
  ensureDecisions(workspace)
  fs.mkdirSync(draftsDir(workspace), { recursive: true })
  return run
}

/**
 * A chore is stored beside the development run. Replacing it does not
 * create or erase `run.json`.
 * @param {string} workspace
 * @param {{ playbook: string, verifyCommand: string, ciCommand?: string }} input
 */
function initChore(workspace, input) {
  if (input.ciCommand) throw new Error('chore does not take --ci')
  assertRealCommand(input.verifyCommand)
  const chore = {
    version: 1,
    playbook: 'chore',
    checkCommand: input.verifyCommand.trim(),
    check: null,
  }
  writeChore(workspace, chore)
  ensureDecisions(workspace)
  fs.mkdirSync(draftsDir(workspace), { recursive: true })
  return { playbook: 'chore', planRequired: false, checkCommand: chore.checkCommand }
}

/**
 * Lead runs this after the setup. The fingerprint is taken after the
 * command and before `chore.json` is updated, and that file is excluded
 * from the fingerprint.
 * @param {string} workspace
 * @param {number} [timeoutMs]
 */
export function checkChore(workspace, timeoutMs = 120_000) {
  const chore = readChore(workspace)
  if (!chore) throw new Error('chore is not initialized')
  const result = runShell(workspace, chore.checkCommand, timeoutMs)
  const check = {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    command: chore.checkCommand,
    fingerprint: fingerprint(workspace),
    recordedAt: new Date().toISOString(),
    tail: result.tail.slice(-4000),
  }
  chore.check = check
  writeChore(workspace, chore)
  return check
}

/**
 * @param {string} workspace
 * @param {ReturnType<typeof readChore>} [chore]
 */
export function choreProblem(workspace, chore = readChore(workspace)) {
  if (!chore) return 'chore is not initialized'
  const check = chore.check
  if (!check) return 'environment check has not been run'
  if (check.ok !== true) return `environment check failed (exit ${check.exitCode})`
  let current
  try {
    current = fingerprint(workspace)
  } catch (error) {
    return `fingerprint unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
  if (check.fingerprint !== current) return 'environment check is stale'
  return undefined
}

/** @param {string} workspace */
export function ensureDecisions(workspace) {
  const file = decisionsPath(workspace)
  if (!fs.existsSync(file)) {
    fs.mkdirSync(controlDir(workspace), { recursive: true })
    fs.writeFileSync(file, HEADER)
  }
}

/** @param {string} workspace @param {string} text */
export function savePlan(workspace, text) {
  const run = requireRun(workspace)
  if (typeof text !== 'string' || text.trim() === '') throw new Error('plan text is empty')
  if (text.length > 200_000) throw new Error('plan text is too long')
  fs.mkdirSync(controlDir(workspace), { recursive: true })
  fs.writeFileSync(planPath(workspace), text.endsWith('\n') ? text : `${text}\n`)
  return { playbook: run.playbook, planHash: planHash(workspace), approved: planIsApproved(workspace, run) }
}

/** @param {string} workspace */
export function approvePlan(workspace) {
  const run = requireRun(workspace)
  if (!run.planRequired) throw new Error('this playbook does not require a plan')
  const hash = planHash(workspace)
  if (!hash) throw new Error('save a plan before approving it')
  run.approvedPlanHash = hash
  writeRun(workspace, run)
  return { planHash: hash, approved: true }
}

/** @param {string} workspace @param {ReturnType<typeof readRun>} [run] */
export function planIsApproved(workspace, run = readRun(workspace)) {
  if (!run?.planRequired) return true
  const hash = planHash(workspace)
  return Boolean(hash && hash === run.approvedPlanHash)
}

/** @param {string} workspace */
export function planGateClosed(workspace, run = readRun(workspace)) {
  if (run) {
    if (!run.planRequired) return false
    return !planIsApproved(workspace, run)
  }
  return readChore(workspace) ? false : true
}

/** @param {string} workspace */
export function planHash(workspace) {
  const file = planPath(workspace)
  if (!fs.existsSync(file)) return null
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/**
 * Fingerprint of the worktree. A later edit changes it, so verification
 * recorded against the previous tree is stale.
 * @param {string} workspace
 */
export function fingerprint(workspace) {
  if (isGit(workspace)) {
    try {
      const head = git(workspace, ['rev-parse', 'HEAD'])
      const exclude = `:(exclude)${CONTROL_DIR}`
      const diff = git(workspace, ['diff', 'HEAD', '--', '.', exclude])
      const untracked = git(workspace, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.', exclude])
      const untrackedHash = hashUntracked(workspace, untracked)
      return sha256(`git\0${head}\0${diff}\0${untrackedHash}`)
    } catch {
      // A repository with no commit yet falls through to a file walk.
    }
  }
  return sha256(`nogit\0${hashWalk(workspace)}`)
}

/** @param {string} workspace */
export function currentBranch(workspace) {
  if (!isGit(workspace)) return undefined
  try {
    const branch = git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    return branch || undefined
  } catch {
    return undefined
  }
}

/**
 * @param {string} workspace
 * @param {{ taskId: string, kind: 'verify' | 'plan' | 'ci', timeoutMs?: number }} input
 */
export function recordEvidence(workspace, input) {
  const run = requireRun(workspace)
  const taskId = assertId(input.taskId, 'task id')
  const kind = input.kind
  if (kind !== 'verify' && kind !== 'plan' && kind !== 'ci') throw new Error('kind must be verify, plan, or ci')
  let exitCode = 0
  let tail = ''
  let command = kind
  if (kind === 'plan') {
    if (!run.planRequired) throw new Error('plan evidence is only for playbooks that require a plan')
    command = 'plan'
    if (!planIsApproved(workspace, run)) {
      exitCode = 1
      tail = 'plan is not approved'
    } else {
      tail = `approved ${run.approvedPlanHash}`
    }
  } else {
    command = kind === 'ci' ? run.ciCommand : run.verifyCommand
    const result = runShell(workspace, command, input.timeoutMs ?? 120_000)
    exitCode = result.exitCode
    tail = result.tail
  }
  const record = {
    taskId,
    kind,
    ok: exitCode === 0,
    exitCode,
    command,
    fingerprint: fingerprint(workspace),
    recordedAt: new Date().toISOString(),
    tail: tail.slice(-4000),
  }
  run.evidence[taskId] = record
  if (kind === 'ci') run.ci = record
  writeRun(workspace, run)
  return record
}

/**
 * @param {string} workspace
 * @param {string} taskId
 */
export function evidenceProblem(workspace, taskId) {
  const run = readRun(workspace)
  if (!run) return 'run is not initialized'
  const record = run.evidence?.[taskId]
  if (!record) return 'no verification evidence'
  if (record.ok !== true) return `verification failed (exit ${record.exitCode})`
  let current
  try {
    current = fingerprint(workspace)
  } catch (error) {
    return `fingerprint unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
  if (record.fingerprint !== current) return 'evidence is stale'
  return undefined
}

/**
 * @param {string} workspace
 * @param {{ id: string, taskId: string, repro: string, timeoutMs?: number }} input
 */
export function recordFinding(workspace, input) {
  const run = requireRun(workspace)
  const id = assertId(input.id, 'finding id')
  const taskId = assertId(input.taskId, 'task id')
  assertRealCommand(input.repro)
  if (run.findings.some(finding => finding.id === id)) throw new Error(`finding ${id} already exists`)
  const result = runShell(workspace, input.repro, input.timeoutMs ?? 120_000)
  if (result.exitCode !== 0) {
    return {
      kept: false,
      exitCode: result.exitCode,
      tail: result.tail,
      message: 'repro did not succeed, so the finding was discarded',
    }
  }
  const finding = {
    id,
    taskId,
    repro: input.repro.trim(),
    reproduced: true,
    resolved: false,
    recordedAt: new Date().toISOString(),
    tail: result.tail.slice(-2000),
  }
  run.findings.push(finding)
  writeRun(workspace, run)
  return { kept: true, finding }
}

/** @param {string} workspace @param {number} [timeoutMs] */
export function recheckFindings(workspace, timeoutMs = 120_000) {
  const run = requireRun(workspace)
  /** @type {{ id: string, resolved: boolean, exitCode: number | null }[]} */
  const results = []
  for (const finding of run.findings) {
    if (finding.resolved) continue
    const result = runShell(workspace, finding.repro, timeoutMs)
    if (result.exitCode !== 0) {
      finding.resolved = true
      finding.resolvedAt = new Date().toISOString()
    }
    results.push({ id: finding.id, resolved: finding.resolved === true, exitCode: result.exitCode })
  }
  writeRun(workspace, run)
  return results
}

/** @param {string} workspace */
export function blockingFinding(workspace) {
  const run = readRun(workspace)
  if (!run) return undefined
  return run.findings.find(finding => finding.reproduced === true && finding.resolved !== true)
}

/**
 * @param {string} workspace
 * @param {{ id: string, status: string, decision: string, context?: string }} input
 */
export function addDecision(workspace, input) {
  if (!readRun(workspace) && !readChore(workspace)) throw new Error('run is not initialized')
  ensureDecisions(workspace)
  const status = input.status
  if (status !== 'proposed' && status !== 'accepted' && status !== 'superseded') {
    throw new Error('status must be proposed, accepted, or superseded')
  }
  const id = assertId(input.id, 'decision id')
  if (typeof input.decision !== 'string' || input.decision.trim() === '') throw new Error('decision text is empty')
  const line = [
    new Date().toISOString(),
    id,
    status,
    sanitizeCell(input.decision),
    sanitizeCell(input.context ?? ''),
  ].join('\t')
  fs.appendFileSync(decisionsPath(workspace), `${line}\n`)
  return line
}

/** @param {string} workspace */
export function statusReport(workspace) {
  const run = readRun(workspace)
  const chore = readChore(workspace)
  if (!run && !chore) {
    return { code: 1, token: 'NO_RUN', lines: ['NO_RUN', '尚未 init。'] }
  }
  if (!run) return choreStatus(workspace, chore)
  const lines = [
    `playbook=${run.playbook}`,
    `planRequired=${run.planRequired}`,
    `planApproved=${planIsApproved(workspace, run)}`,
  ]
  const closed = planGateClosed(workspace, run)
  lines.push(closed ? 'GATE_PLAN_CLOSED' : 'GATE_PLAN_OPEN')
  const blocking = blockingFinding(workspace)
  if (blocking) lines.push(`BLOCKING_FINDING ${blocking.id}`)
  else lines.push('NO_BLOCKING_FINDING')
  const ci = run.ci
  let ciFresh = false
  if (ci?.ok === true && ci.fingerprint === fingerprint(workspace)) {
    ciFresh = true
    lines.push('CI_FRESH')
  } else if (ci) lines.push('CI_STALE_OR_FAILED')
  else lines.push('CI_MISSING')
  if (chore) lines.push(choreProblem(workspace, chore) ? 'CHORE_NOT_CHECKED' : 'CHORE_CHECK_FRESH')
  const done = !closed && !blocking && ciFresh
  lines.push(done ? 'DONE' : 'NOT_DONE')
  if (done) lines.push('闸门通过。合并仍要用户明确授权，并且由用户自己执行。')
  return { code: done ? 0 : 1, token: done ? 'DONE' : 'NOT_DONE', lines }
}

/** @param {string} workspace @param {NonNullable<ReturnType<typeof readChore>>} chore */
function choreStatus(workspace, chore) {
  const problem = choreProblem(workspace, chore)
  const lines = [
    'playbook=chore',
    'planRequired=false',
    'planApproved=true',
    'GATE_PLAN_OPEN',
    'NO_BLOCKING_FINDING',
  ]
  if (!problem) lines.push('CHECK_FRESH')
  else if (!chore.check) lines.push('CHECK_MISSING')
  else lines.push('CHECK_STALE_OR_FAILED')
  const done = !problem
  lines.push(done ? 'DONE' : 'NOT_DONE')
  if (done) lines.push('环境检查通过。生产部署、密钥和删除数据仍要用户确认并自己执行。')
  return { code: done ? 0 : 1, token: done ? 'DONE' : 'NOT_DONE', lines }
}

/**
 * @param {string} parent
 * @param {string} target absolute or already resolved path
 */
export function isInside(parent, target) {
  const root = path.resolve(parent)
  const absolute = path.resolve(target)
  const relative = path.relative(root, absolute)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** @param {string} workspace @param {string} candidate */
function resolveInWorkspace(workspace, candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return undefined
  return path.resolve(workspace, candidate)
}

/** @param {string} workspace @param {string} candidate */
export function isControlPath(workspace, candidate) {
  const absolute = resolveInWorkspace(workspace, candidate)
  if (absolute === undefined) return false
  return isInside(controlDir(workspace), absolute)
}

/** @param {string} workspace @param {string} candidate */
export function isDraftPath(workspace, candidate) {
  const absolute = resolveInWorkspace(workspace, candidate)
  if (absolute === undefined) return false
  const drafts = path.resolve(draftsDir(workspace))
  if (absolute === drafts) return false
  return isInside(drafts, absolute)
}

/** @param {string} workspace @param {string} candidate */
export function isProtectedControlPath(workspace, candidate) {
  return isControlPath(workspace, candidate) && !isDraftPath(workspace, candidate)
}

/** @param {string} workspace */
function requireRun(workspace) {
  const run = readRun(workspace)
  if (!run) throw new Error('run is not initialized')
  return run
}

/** @param {string} value @param {string} label */
function assertId(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,80}$/.test(value)) {
    throw new Error(`${label} must match [A-Za-z0-9._:-]{1,80}`)
  }
  return value
}

/** @param {string} value */
function sanitizeCell(value) {
  return value.replace(/[\t\r\n]+/g, ' ').trim()
}

/** @param {string} workspace */
function isGit(workspace) {
  try {
    git(workspace, ['rev-parse', '--is-inside-work-tree'])
    return true
  } catch {
    return false
  }
}

/**
 * @param {string} workspace
 * @param {string[]} args
 */
function git(workspace, args) {
  return execFileSync('git', args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/** @param {string} workspace @param {string} listed */
function hashUntracked(workspace, listed) {
  const names = listed.split('\0').filter(name => name && !name.startsWith(`${CONTROL_DIR}/`) && name !== CONTROL_DIR)
  const parts = []
  for (const name of names) {
    const absolute = path.join(workspace, name)
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue
    parts.push(`${name}\0${hashFile(absolute)}`)
  }
  return parts.join('\n')
}

const SKIP_WALK = new Set(['node_modules', '.git', 'dist', 'coverage', '.dsh', '.next', 'build'])

/** @param {string} workspace */
function hashWalk(workspace) {
  /** @type {string[]} */
  const parts = []
  let count = 0
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (SKIP_WALK.has(entry.name)) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(absolute)
        continue
      }
      if (!entry.isFile()) continue
      count += 1
      if (count > 10000) throw new Error('workspace has more than 10000 files; fingerprint refused')
      const relative = path.relative(workspace, absolute)
      parts.push(`${relative}\0${hashFile(absolute)}`)
    }
  }
  if (fs.existsSync(workspace)) visit(workspace)
  parts.sort()
  return parts.join('\n')
}

/** @param {string} file */
function hashFile(file) {
  const stat = fs.statSync(file)
  if (stat.size > 2 * 1024 * 1024) return `partial:${stat.size}:${stat.mtimeMs}`
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** @param {string} value */
function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * @param {string} workspace
 * @param {string} command
 * @param {number} timeoutMs
 */
function runShell(workspace, command, timeoutMs) {
  const result = spawnSync('bash', ['-c', command], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
  })
  const exitCode = typeof result.status === 'number' ? result.status : 1
  const tail = `${result.stdout ?? ''}${result.stderr ?? ''}`
  return { exitCode, tail }
}
