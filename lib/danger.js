/**
 * Dangerous-command decisions. Branch-sensitive checks take the current
 * branch from the caller so tests do not need a git checkout.
 */

import { baseName, splitShell, stripWrappers, tokenize } from './shell.js'

const MAIN_BRANCHES = new Set(['main', 'master'])
const PUSH_VALUE_FLAGS = new Set([
  '-o', '--push-option', '-u', '--set-upstream', '--repo', '--receive-pack', '--exec',
])

/**
 * @param {string} command
 * @param {{ branch?: string }} [context]
 * @returns {string | undefined}
 */
export function dangerousReason(command, context = {}) {
  const segments = splitShell(command).map(stripWrappers)
  let onMain = MAIN_BRANCHES.has(context.branch ?? '')
  for (const segment of segments) {
    if (!segment) continue
    const reason = dangerousSegment(segment, onMain)
    if (reason) return reason
    const tokens = tokenize(segment)
    const switched = switchedBranch(tokens)
    if (switched === 'main') onMain = true
    else if (switched === 'other') onMain = false
  }
  return undefined
}

/**
 * @param {string} segment
 * @param {boolean} onMain
 */
function dangerousSegment(segment, onMain) {
  if (/remove-item\b/i.test(segment) && /-recurse\b/i.test(segment) && /-force\b/i.test(segment)) {
    return 'Remove-Item -Recurse -Force'
  }
  const tokens = tokenize(segment)
  if (tokens.length === 0) return undefined
  const bin = baseName(tokens[0])
  if (bin === 'rm') return rmReason(tokens)
  if (bin === 'gh' && tokens[1] === 'pr' && tokens[2] === 'merge') return 'gh pr merge'
  if (bin === 'glab' && tokens[1] === 'mr' && tokens[2] === 'merge') return 'glab mr merge'
  if (bin !== 'git' || tokens.length < 2) return undefined
  if (tokens[1] === 'merge' && onMain) return 'git merge while on main or master'
  if (tokens[1] === 'push') return pushReason(tokens, onMain)
  return undefined
}

/** @param {string[]} tokens */
function rmReason(tokens) {
  let recursive = false
  let force = false
  for (const token of tokens.slice(1)) {
    if (token === '--') break
    const lower = token.toLowerCase()
    if (lower === '--recursive' || lower === '-r' || lower === '-R'.toLowerCase()) recursive = true
    else if (lower === '--force' || lower === '-f') force = true
    else if (lower.startsWith('--')) {
      if (lower.startsWith('--recursive')) recursive = true
      if (lower.startsWith('--force')) force = true
    } else if (lower.startsWith('-')) {
      if (lower.includes('r')) recursive = true
      if (lower.includes('f')) force = true
    }
  }
  if (recursive && force) return 'rm -rf'
  return undefined
}

/**
 * @param {string[]} tokens
 * @param {boolean} onMain
 */
function pushReason(tokens, onMain) {
  let force = false
  /** @type {string[]} */
  const positionals = []
  let expectValue = false
  for (const token of tokens.slice(2)) {
    if (expectValue) {
      expectValue = false
      continue
    }
    const lower = token.toLowerCase()
    if (lower === '--force' || lower === '--force-with-lease' || lower === '--force-if-includes') {
      force = true
      continue
    }
    if (lower.startsWith('-') && !lower.startsWith('--') && lower.includes('f')) {
      force = true
      continue
    }
    if (PUSH_VALUE_FLAGS.has(lower)) {
      expectValue = true
      continue
    }
    if (lower.startsWith('-')) continue
    positionals.push(token)
  }
  if (force) return 'force push'
  const refspecs = refspecsOf(positionals)
  for (const spec of refspecs) {
    if (updatesMain(spec, onMain)) return 'push that updates main or master'
  }
  return undefined
}

/** @param {string[]} positionals */
function refspecsOf(positionals) {
  if (positionals.length === 0) return ['HEAD']
  if (positionals.length === 1 && !positionals[0].includes(':') && !/^(HEAD|main|master|refs\/)/.test(positionals[0])) {
    return ['HEAD']
  }
  if (positionals.length === 1) return positionals
  return positionals.slice(1)
}

/**
 * @param {string} spec
 * @param {boolean} onMain
 */
function updatesMain(spec, onMain) {
  const destination = spec.includes(':') ? spec.slice(spec.lastIndexOf(':') + 1) : spec
  const normalized = destination.replace(/^refs\/heads\//, '')
  if (normalized === 'main' || normalized === 'master') return true
  if ((normalized === 'HEAD' || normalized === '') && onMain) return true
  return false
}

/**
 * @param {string[]} tokens
 * @returns {'main' | 'other' | undefined}
 */
function switchedBranch(tokens) {
  if (baseName(tokens[0] ?? '') !== 'git') return undefined
  if (tokens[1] !== 'checkout' && tokens[1] !== 'switch') return undefined
  const target = branchOperand(tokens.slice(2))
  if (target === undefined) return undefined
  return MAIN_BRANCHES.has(target) ? 'main' : 'other'
}

/** @param {string[]} args */
function branchOperand(args) {
  const takesValue = new Set(['-b', '-B', '-c', '-C', '--orphan', '-t', '--track'])
  let expectValue = false
  let operand
  for (const arg of args) {
    if (expectValue) {
      operand = arg
      expectValue = false
      continue
    }
    if (takesValue.has(arg)) {
      expectValue = true
      continue
    }
    if (arg.startsWith('-')) continue
    operand = arg
  }
  return operand
}
