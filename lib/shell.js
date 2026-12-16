/**
 * Quote-aware splitting and tokenizing for gate decisions.
 * This is not a full shell parser. Quoted regions stay intact so a plan
 * body cannot smuggle an extra command, and operators split segments.
 */

/** @param {string} command */
export function splitShell(command) {
  const parts = []
  let current = ''
  let quote = ''
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote) {
      current += char
      if (char === quote && command[index - 1] !== '\\') quote = ''
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      current += char
      continue
    }
    if (char === '\n' || char === ';') {
      parts.push(current)
      current = ''
      continue
    }
    const next = command[index + 1]
    if ((char === '&' && next === '&') || (char === '|' && next === '|')) {
      parts.push(current)
      current = ''
      index += 1
      continue
    }
    if (char === '|') {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

/** @param {string} segment */
export function tokenize(segment) {
  const tokens = []
  let current = ''
  let quote = ''
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) tokens.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current) tokens.push(current)
  return tokens
}

/** Drop leading sudo / env wrappers so the real argv is visible. */
export function stripWrappers(segment) {
  let rest = segment.trim()
  for (;;) {
    const sudo = /^sudo\s+(?:-[^\s]+\s+)*/.exec(rest)
    if (sudo) {
      rest = rest.slice(sudo[0].length)
      continue
    }
    const env = /^env(?:\s+[A-Za-z_][A-Za-z0-9_]*=\S+)*\s+/.exec(rest)
    if (env && env[0].trim() !== 'env') {
      rest = rest.slice(env[0].length)
      continue
    }
    const command = /^command\s+/.exec(rest)
    if (command) {
      rest = rest.slice(command[0].length)
      continue
    }
    return rest.trim()
  }
}

/** @param {string} token */
export function baseName(token) {
  const normalized = token.replaceAll('\\', '/')
  const slash = normalized.lastIndexOf('/')
  return (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase()
}
