/**
 * CLI for the gate script. The same functions back `bin/atelier.mjs`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { approveFromKage, kageIssueFromArgs } from './kage.js'
import {
  addDecision,
  approvePlan,
  checkChore,
  evidenceProblem,
  fingerprint,
  initRun,
  planIsApproved,
  readRun,
  recheckFindings,
  recordEvidence,
  recordFinding,
  savePlan,
  statusReport,
} from './store.js'

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, stdout?: (line: string) => void, stderr?: (line: string) => void }} [io]
 */
export function main(argv, io = {}) {
  const cwd = io.cwd ?? process.cwd()
  const stdout = io.stdout ?? ((line) => { process.stdout.write(`${line}\n`) })
  const stderr = io.stderr ?? ((line) => { process.stderr.write(`${line}\n`) })
  try {
    return dispatch(argv, cwd, stdout, io)
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error))
    return 1
  }
}

/**
 * @param {string[]} argv
 * @param {string} cwd
 * @param {(line: string) => void} stdout
 * @param {{ kageSpawn?: import('node:child_process').spawnSync, kageEnv?: NodeJS.ProcessEnv }} [io]
 */
function dispatch(argv, cwd, stdout, io = {}) {
  const [command, ...tail] = argv
  const sub = tail[0] && !tail[0].startsWith('--') ? tail[0] : undefined
  const flagArgs = sub === undefined ? tail : tail.slice(1)
  const flags = parseFlags(flagArgs)
  if (command === 'init') {
    const playbook = flags.playbook ?? sub
    const verify = required(flags, 'verify')
    const run = initRun(cwd, {
      playbook: String(playbook ?? ''),
      verifyCommand: String(verify),
      ...flags.ci ? { ciCommand: String(flags.ci) } : {},
    })
    stdout(`initialized playbook=${run.playbook} planRequired=${run.planRequired}`)
    return 0
  }
  if (command === 'plan' && sub === 'save') {
    const text = planText(cwd, flags, flagArgs)
    const saved = savePlan(cwd, text)
    stdout(`plan saved hash=${saved.planHash} approved=${saved.approved}`)
    return 0
  }
  if (command === 'plan' && sub === 'approve') {
    const issue = kageIssueFromArgs(flagArgs)
    if (issue !== undefined) {
      const approved = approveFromKage(cwd, issue, { spawn: io.kageSpawn, env: io.kageEnv })
      stdout(`plan approved hash=${approved.planHash}`)
      return 0
    }
    const approved = approvePlan(cwd)
    stdout(`plan approved hash=${approved.planHash}`)
    return 0
  }
  if (command === 'plan' && sub === 'status') {
    const run = readRun(cwd)
    stdout(`planApproved=${planIsApproved(cwd, run)}`)
    return planIsApproved(cwd, run) ? 0 : 1
  }
  if (command === 'evidence' && sub === 'record') {
    const record = recordEvidence(cwd, {
      taskId: String(required(flags, 'task')),
      kind: /** @type {'verify' | 'plan' | 'ci'} */ (flags.kind ?? 'verify'),
      ...flags['timeout-ms'] ? { timeoutMs: Number(flags['timeout-ms']) } : {},
    })
    stdout(`evidence task=${record.taskId} kind=${record.kind} ok=${record.ok} exit=${record.exitCode}`)
    return record.ok ? 0 : 1
  }
  if (command === 'evidence' && sub === 'check') {
    const task = String(required(flags, 'task'))
    const problem = evidenceProblem(cwd, task)
    stdout(problem ? `evidence problem: ${problem}` : `evidence ok task=${task}`)
    return problem ? 1 : 0
  }
  if (command === 'adversary' && sub === 'record') {
    const result = recordFinding(cwd, {
      id: String(required(flags, 'id')),
      taskId: String(required(flags, 'task')),
      repro: String(required(flags, 'repro')),
      ...flags['timeout-ms'] ? { timeoutMs: Number(flags['timeout-ms']) } : {},
    })
    stdout(result.kept ? `finding kept id=${result.finding.id}` : `finding discarded exit=${result.exitCode}`)
    return 0
  }
  if (command === 'adversary' && sub === 'recheck') {
    const results = recheckFindings(cwd, flags['timeout-ms'] ? Number(flags['timeout-ms']) : undefined)
    if (results.length === 0) stdout('no open findings')
    for (const result of results) stdout(`finding ${result.id} resolved=${result.resolved} exit=${result.exitCode}`)
    return 0
  }
  if (command === 'decision' && sub === 'add') {
    addDecision(cwd, {
      id: String(required(flags, 'id')),
      status: String(required(flags, 'status')),
      decision: String(required(flags, 'decision')),
      ...flags.context ? { context: String(flags.context) } : {},
    })
    stdout('decision recorded')
    return 0
  }
  if (command === 'chore' && sub === 'check') {
    const record = checkChore(cwd, flags['timeout-ms'] ? Number(flags['timeout-ms']) : undefined)
    stdout(`chore check ok=${record.ok} exit=${record.exitCode}`)
    return record.ok ? 0 : 1
  }
  if (command === 'status') {
    const report = statusReport(cwd)
    for (const line of report.lines) stdout(line)
    return report.code
  }
  if (command === 'fingerprint') {
    stdout(fingerprint(cwd))
    return 0
  }
  throw new Error('usage: atelier <init|plan|evidence|chore|adversary|decision|status|fingerprint> ...')
}

/** @param {Record<string, string | boolean>} flags @param {string[]} rest */
function planText(cwd, flags, rest) {
  if (typeof flags.text === 'string') return flags.text
  if (typeof flags.file === 'string') return fs.readFileSync(path.resolve(cwd, String(flags.file)), 'utf8')
  const inline = rest.filter(token => !token.startsWith('--')).join('\n')
  if (inline.trim()) return inline
  throw new Error('plan save needs --text or --file')
}

/**
 * @param {string[]} args
 * @returns {Record<string, string | boolean>}
 */
export function parseFlags(args) {
  /** @type {Record<string, string | boolean>} */
  const flags = {}
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = args[index + 1]
    if (next === undefined || next.startsWith('--')) flags[key] = true
    else {
      flags[key] = next
      index += 1
    }
  }
  return flags
}

/**
 * @param {Record<string, string | boolean>} flags
 * @param {string} key
 */
function required(flags, key) {
  const value = flags[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`missing --${key}`)
  return value
}
