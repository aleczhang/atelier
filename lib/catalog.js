/**
 * Role and skill catalog shipped by the bundle.
 * `cordis.patch.yml` is the checked-in output of `renderPatch()`.
 */

export const PACKAGE_NAME = 'atelier'
export const PROVIDER_NAME = 'atelier'
export const BUNDLED_SKILL_RANK = 600
export const CONTROL_DIR = '.dsh/atelier'

/** @type {readonly {name: string, skill: string, standing: boolean, minimum: boolean, duty: string}[]} */
export const ROLES = [
  {
    name: 'lead',
    skill: 'atelier-lead',
    standing: true,
    minimum: true,
    duty: '根会话。拆任务、拉起队友、看任务板、执行闸门、汇总结果。不做大段 diff。',
  },
  {
    name: 'architect',
    skill: 'atelier-architect',
    standing: true,
    minimum: false,
    duty: '改动前定类型、模块边界和状态归属。不实现功能。',
  },
  {
    name: 'implementer',
    skill: 'atelier-implementer',
    standing: true,
    minimum: true,
    duty: '领取任务写代码，并留下可复现的验证入口。',
  },
  {
    name: 'verifier',
    skill: 'atelier-verifier',
    standing: true,
    minimum: true,
    duty: '对真实产物跑检查。没有证据就不算完成。优先使用与实现者不同的模型。',
  },
  {
    name: 'adversary',
    skill: 'atelier-adversary',
    standing: true,
    minimum: false,
    duty: '尝试打坏这次改动。只保留实际复现的缺陷。有跨供应商模型时优先换一家。',
  },
  {
    name: 'shipper',
    skill: 'atelier-shipper',
    standing: true,
    minimum: false,
    duty: '把 PR 推到可合并：CI、冲突、评审意见。默认不合并。',
  },
]

export const SKILL_NAMES = [
  'atelier-lead',
  'atelier-flow',
  'atelier-architect',
  'atelier-implementer',
  'atelier-verifier',
  'atelier-adversary',
  'atelier-shipper',
]

export const GATES = [
  { id: 'plan', enforcement: 'script+tool-guard', command: 'plan approve' },
  { id: 'evidence', enforcement: 'script+tool-guard', command: 'evidence record' },
  { id: 'stale-evidence', enforcement: 'fingerprint', command: 'evidence check' },
  { id: 'chore-check', enforcement: 'script', command: 'chore check' },
  { id: 'dangerous-command', enforcement: 'tool-guard', blocks: ['merge-to-main', 'force-push', 'rm-rf'] },
]

export const PLAYBOOKS = ['feature', 'bug', 'refactor', 'chore']

function yamlString(value) {
  return JSON.stringify(value)
}

function indent(level, text) {
  return `${'  '.repeat(level)}${text}`
}

/** Render cordis.patch.yml. A patch replaces agent-team config wholesale, so maxTasks is restated. */
export function renderPatch() {
  const lines = [
    '# atelier bundle layer.',
    '# The agent-team override replaces that row\'s whole config, so maxTasks is restated from @deepseek-ai/dsh-base.',
    '# defaultEnabled only applies to new root sessions that have not saved a team/mode selection.',
    '- id: agent-team',
    '  config:',
    '    defaultEnabled: true',
    '    maxTasks: 256',
    '',
    '- insert:',
    '    - id: atelier',
    '      name: atelier',
    '      config:',
    '        minimum:',
    ...ROLES.filter(role => role.minimum).map(role => indent(5, `- ${role.name}`)),
    '        standing:',
    ...ROLES.filter(role => role.standing).map(role => indent(5, `- ${role.name}`)),
    '        roles:',
  ]
  for (const role of ROLES) {
    lines.push(indent(5, `- name: ${role.name}`))
    lines.push(indent(6, `skill: ${role.skill}`))
    lines.push(indent(6, `standing: ${role.standing}`))
    lines.push(indent(6, `minimum: ${role.minimum}`))
    lines.push(indent(6, `duty: ${yamlString(role.duty)}`))
  }
  lines.push('        skills:')
  for (const skill of SKILL_NAMES) lines.push(indent(5, `- ${skill}`))
  lines.push('        playbooks:')
  for (const playbook of PLAYBOOKS) lines.push(indent(5, `- ${playbook}`))
  lines.push('        gates:')
  for (const gate of GATES) {
    lines.push(indent(5, `- id: ${gate.id}`))
    lines.push(indent(6, `enforcement: ${gate.enforcement}`))
    if (gate.command) lines.push(indent(6, `command: ${yamlString(gate.command)}`))
    if (gate.blocks) {
      lines.push(indent(6, 'blocks:'))
      for (const block of gate.blocks) lines.push(indent(7, `- ${block}`))
    }
  }
  lines.push('')
  return `${lines.join('\n')}\n`
}
