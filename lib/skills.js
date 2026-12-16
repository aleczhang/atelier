/**
 * Packaged skill provider. DSH loads these through ctx.skills.registerProvider,
 * the same mechanism as @deepseek-ai/dsh-skill-badge. Rank 600 matches
 * BUNDLED_SKILL_RANK so a project skill of the same name can override it.
 */

import fs from 'node:fs'
import path from 'node:path'
import { BUNDLED_SKILL_RANK, PROVIDER_NAME, SKILL_NAMES } from './catalog.js'

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * @param {string} skillsDir
 * @param {string} resourceBase
 */
export function loadPackagedSkills(skillsDir, resourceBase) {
  /** @type {ReturnType<typeof parseSkill>[]} */
  const skills = []
  for (const name of SKILL_NAMES) {
    const file = path.join(skillsDir, name, 'SKILL.md')
    const parsed = parseSkill(fs.readFileSync(file, 'utf8'), file)
    if (parsed.name !== name) throw new Error(`${file} frontmatter name is ${parsed.name}, expected ${name}`)
    skills.push(parsed)
  }
  const found = new Set(skills.map(skill => skill.name))
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !found.has(entry.name)) {
      throw new Error(`skill directory ${entry.name} is not listed in the catalog`)
    }
  }
  return createProvider(skills, resourceBase)
}

/**
 * @param {string} raw
 * @param {string} file
 */
export function parseSkill(raw, file) {
  if (!raw.startsWith('---\n')) throw new Error(`${file} must start with YAML frontmatter`)
  const end = raw.indexOf('\n---\n', 4)
  if (end < 0) throw new Error(`${file} has unterminated frontmatter`)
  /** @type {Record<string, string>} */
  const data = {}
  for (const line of raw.slice(4, end).split('\n')) {
    if (!line.trim()) continue
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!match) throw new Error(`${file} has a bad frontmatter line: ${line}`)
    data[match[1]] = unquote(match[2])
  }
  const name = data.name ?? ''
  if (!NAME.test(name)) throw new Error(`${file} has an invalid skill name`)
  if (!data.description) throw new Error(`${file} is missing a description`)
  const disableModel = data['disable-model-invocation'] === 'true'
  const userInvocable = data['user-invocable'] !== 'false'
  return {
    name,
    description: data.description,
    ...data.whenToUse ? { whenToUse: data.whenToUse } : {},
    invocation: { modelInvocable: !disableModel, userInvocable },
    file,
    body: raw.slice(end + '\n---\n'.length).replace(/^\n/, ''),
  }
}

/** @param {string} value */
function unquote(value) {
  const trimmed = value.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * @param {ReturnType<typeof parseSkill>[]} skills
 * @param {string} resourceBase
 */
export function createProvider(skills, resourceBase) {
  const base = { kind: 'directory', path: resourceBase }
  const candidates = skills.map(skill => ({
    name: skill.name,
    description: skill.description,
    ...skill.whenToUse ? { whenToUse: skill.whenToUse } : {},
    invocation: skill.invocation,
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    path: skill.file,
    locator: skill.name,
    resourceBase: base,
  }))
  return {
    name: PROVIDER_NAME,
    candidates,
    provider: {
      name: PROVIDER_NAME,
      list: () => Promise.resolve(candidates),
      get: (candidate) => {
        const skill = skills.find(item => item.name === candidate?.locator)
        if (!skill) return Promise.resolve(undefined)
        return Promise.resolve({
          name: skill.name,
          description: skill.description,
          ...skill.whenToUse ? { whenToUse: skill.whenToUse } : {},
          invocation: skill.invocation,
          provider: PROVIDER_NAME,
          source: 'bundled',
          path: skill.file,
          resourceBase: base,
          content: skill.body,
        })
      },
    },
  }
}
