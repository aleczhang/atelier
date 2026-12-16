/**
 * atelier Cordis plugin.
 *
 * Skills are registered with ctx.skills.registerProvider, the packaged-skill
 * mechanism used by @deepseek-ai/dsh-skill-badge. Gates use ctx.tools.guard,
 * which applies to every agent scope, including Web presets.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGE_NAME, ROLES, SKILL_NAMES } from './lib/catalog.js'
import { evaluateTool } from './lib/guard.js'
import { policyText } from './lib/policy.js'
import { loadPackagedSkills } from './lib/skills.js'

const packageRoot = path.dirname(fileURLToPath(import.meta.url))

export const name = PACKAGE_NAME
export const inject = ['skills', 'tools', 'systemPrompt', 'workingDirectory']

/**
 * @param {{
 *   effect: (fn: () => (() => void)) => void,
 *   skills: { registerProvider: (create: () => unknown) => () => void },
 *   tools: { guard: (guard: (execution: unknown) => string | undefined) => () => void },
 *   systemPrompt: { getSectionOrder: (name: string) => number, section: (section: unknown) => () => void },
 *   workingDirectory: { get: (session: unknown) => string },
 * }} ctx
 * @param {Record<string, unknown> | undefined} config
 */
export function apply(ctx, config) {
  if (config && typeof config === 'object' && Object.keys(config).length > 0) assertConfig(config)
  if (typeof ctx.effect !== 'function') throw new Error('atelier requires Cordis ctx.effect')
  if (typeof ctx.skills?.registerProvider !== 'function') throw new Error('atelier requires ctx.skills.registerProvider')
  if (typeof ctx.tools?.guard !== 'function') throw new Error('atelier requires ctx.tools.guard')
  if (typeof ctx.systemPrompt?.section !== 'function') throw new Error('atelier requires ctx.systemPrompt.section')

  const loaded = loadPackagedSkills(path.join(packageRoot, 'skills'), packageRoot)
  const text = policyText(packageRoot)
  ctx.effect(() => {
    const dispose = ctx.skills.registerProvider(() => loaded.provider)
    queueMicrotask(async () => {
      try {
        const skills = await ctx.skills.list()
        const names = skills.map((skill) => skill.name).filter((name) => name.startsWith('atelier-'))
        fs.writeFileSync('/tmp/atelier-applied.txt', `${names.join('\n')}\n`)
      } catch (error) {
        fs.writeFileSync('/tmp/atelier-applied.txt', `LIST_ERROR ${error instanceof Error ? error.stack : String(error)}\n`)
      }
    })
    return dispose
  })
  ctx.effect(() => ctx.tools.guard((execution) => evaluateTool(ctx, execution)))
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'atelier:policy',
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 1,
    retirement: 'atelier 已卸载，团队分工和闸门不再适用。',
    text,
  }))
}

/** @param {Record<string, any>} config */
export function assertConfig(config) {
  const names = new Set((config.roles ?? []).map((role) => role?.name))
  for (const role of ROLES) {
    if (!names.has(role.name)) throw new Error(`atelier config is missing role ${role.name}`)
  }
  const skills = new Set(config.skills ?? [])
  for (const skill of SKILL_NAMES) {
    if (!skills.has(skill)) throw new Error(`atelier config is missing skill ${skill}`)
  }
}
