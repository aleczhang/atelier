import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderPatch, ROLES, SKILL_NAMES } from '../lib/catalog.js'
import { main } from '../lib/commands.js'
import { dangerousReason } from '../lib/danger.js'
import { judgeTool, shellAllowedWhilePlanning } from '../lib/guard.js'
import { apply } from '../index.js'
import { loadPackagedSkills } from '../lib/skills.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(packageRoot, 'bin', 'atelier.mjs')

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-'))
}

function gitInit(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'atelier@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'atelier'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  execFileSync('git', ['add', 'a.txt'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir })
}

test('dangerous commands are rejected and ordinary pushes are not', () => {
  assert.match(dangerousReason('rm -rf /tmp/x'), /rm -rf/)
  assert.match(dangerousReason('sudo rm -fr tmp'), /rm -rf/)
  assert.equal(dangerousReason('rm -f file.txt'), undefined)
  assert.match(dangerousReason('Remove-Item -Recurse -Force tmp'), /Remove-Item/)
  assert.match(dangerousReason('git push --force origin feature', { branch: 'feature' }), /force push/)
  assert.match(dangerousReason('git push origin main', { branch: 'feature' }), /main or master/)
  assert.equal(dangerousReason('git push -u origin feature', { branch: 'feature' }), undefined)
  assert.match(dangerousReason('git push', { branch: 'main' }), /main or master/)
  assert.equal(dangerousReason('git push', { branch: 'feature' }), undefined)
  assert.match(dangerousReason('git merge feature', { branch: 'main' }), /git merge/)
  assert.equal(dangerousReason('git merge feature', { branch: 'feature' }), undefined)
  assert.match(dangerousReason('git checkout main && git merge feature', { branch: 'feature' }), /git merge/)
  assert.match(dangerousReason('gh pr merge 12'), /gh pr merge/)
  assert.match(dangerousReason('git diff main', { branch: 'feature' }) ?? '', /^$/)
})

test('planning allowlist keeps reads and the gate script, and blocks writes', () => {
  const save = `node ${script} plan save --text 'plan <draft>'`
  assert.equal(shellAllowedWhilePlanning('git status'), true)
  assert.equal(shellAllowedWhilePlanning('git diff --stat'), true)
  assert.equal(shellAllowedWhilePlanning('npm test'), true)
  assert.equal(shellAllowedWhilePlanning(save), true)
  assert.equal(shellAllowedWhilePlanning('npm install'), false)
  assert.equal(shellAllowedWhilePlanning(`node ${script} plan approve`), false)
  assert.equal(shellAllowedWhilePlanning('echo hi > file.txt'), false)
})

test('feature playbook blocks code until the user approves the plan', () => {
  const dir = tempDir()
  gitInit(dir)
  const io = capture()
  assert.equal(main(['init', '--playbook', 'feature', '--verify', 'node check.js'], { cwd: dir, ...io }), 0)
  fs.writeFileSync(path.join(dir, 'check.js'), 'process.exit(0)\n')
  const denied = judgeTool({ name: 'write', args: { file_path: 'src/app.js', content: 'x' }, workspace: dir, branch: 'main' })
  assert.match(denied, /计划未批准/)
  const draft = judgeTool({
    name: 'write',
    args: { file_path: '.dsh/atelier/drafts/note.md', content: 'x' },
    workspace: dir,
    branch: 'main',
  })
  assert.equal(draft, undefined)
  const forged = judgeTool({
    name: 'bash',
    args: { command: `node ${script} plan approve` },
    workspace: dir,
    branch: 'main',
  })
  assert.match(forged, /plan approve/)
  assert.equal(main(['plan', 'save', '--text', '# 计划\n\n验收：node check.js\n'], { cwd: dir, ...capture() }), 0)
  assert.equal(main(['plan', 'approve'], { cwd: dir, ...capture() }), 0)
  const allowed = judgeTool({ name: 'edit', args: { file_path: 'src/app.js', old_string: 'a', new_string: 'b' }, workspace: dir, branch: 'main' })
  assert.equal(allowed, undefined)
  const control = judgeTool({ name: 'write', args: { file_path: '.dsh/atelier/run.json', content: '{}' }, workspace: dir, branch: 'main' })
  assert.match(control, /闸门脚本/)
})

test('a task cannot be completed without fresh evidence, and stale evidence is rejected', () => {
  const dir = tempDir()
  gitInit(dir)
  fs.writeFileSync(path.join(dir, 'check.js'), 'process.exit(0)\n')
  assert.equal(main(['init', '--playbook', 'bug', '--verify', 'node check.js', '--ci', 'node check.js'], { cwd: dir, ...capture() }), 0)
  const missing = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 2, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.match(missing, /no verification evidence/)
  assert.equal(main(['evidence', 'record', '--task', 'task-1', '--kind', 'verify'], { cwd: dir, ...capture() }), 0)
  const fresh = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 3, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.equal(fresh, undefined)
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n')
  const stale = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 3, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.match(stale, /stale/)
  const claim = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 4, action: 'claim' }, workspace: dir, branch: 'main' })
  assert.equal(claim, undefined)
})

test('adversary findings are kept only when reproduced, and they block completion', () => {
  const dir = tempDir()
  gitInit(dir)
  fs.writeFileSync(path.join(dir, 'check.js'), 'process.exit(0)\n')
  fs.writeFileSync(path.join(dir, 'repro.js'), 'process.exit(0)\n')
  execFileSync('git', ['add', 'check.js', 'repro.js'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'checks'], { cwd: dir })
  assert.equal(main(['init', '--playbook', 'bug', '--verify', 'node check.js'], { cwd: dir, ...capture() }), 0)
  const discarded = capture()
  assert.equal(main(['adversary', 'record', '--id', 'miss', '--task', 'task-9', '--repro', 'node -e "process.exit(1)"'], { cwd: dir, ...discarded }), 1)
  assert.match(discarded.err.join('\n'), /real check/)
  const kept = capture()
  assert.equal(main(['adversary', 'record', '--id', 'bug-1', '--task', 'task-9', '--repro', 'node repro.js'], { cwd: dir, ...kept }), 0)
  assert.match(kept.out.join('\n'), /finding kept/)
  assert.equal(main(['evidence', 'record', '--task', 'task-1', '--kind', 'verify'], { cwd: dir, ...capture() }), 0)
  const blocked = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 1, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.match(blocked, /bug-1/)
  fs.writeFileSync(path.join(dir, 'repro.js'), 'process.exit(1)\n')
  assert.equal(main(['adversary', 'recheck'], { cwd: dir, ...capture() }), 0)
  assert.equal(main(['evidence', 'record', '--task', 'task-1', '--kind', 'verify'], { cwd: dir, ...capture() }), 0)
  const opened = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 2, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.equal(opened, undefined)
})

test('status is DONE only after plan, clear findings, and fresh CI', () => {
  const dir = tempDir()
  gitInit(dir)
  fs.writeFileSync(path.join(dir, 'check.js'), 'process.exit(0)\n')
  assert.equal(main(['init', '--playbook', 'feature', '--verify', 'node check.js'], { cwd: dir, ...capture() }), 0)
  const early = capture()
  assert.equal(main(['status'], { cwd: dir, ...early }), 1)
  assert.match(early.out.join('\n'), /NOT_DONE/)
  assert.equal(main(['plan', 'save', '--text', '# 计划\n\n边界已经写明。\n'], { cwd: dir, ...capture() }), 0)
  assert.equal(main(['plan', 'approve'], { cwd: dir, ...capture() }), 0)
  assert.equal(main(['evidence', 'record', '--task', 'ship', '--kind', 'ci'], { cwd: dir, ...capture() }), 0)
  const done = capture()
  assert.equal(main(['status'], { cwd: dir, ...done }), 0)
  assert.match(done.out.join('\n'), /DONE/)
  assert.equal(main(['decision', 'add', '--id', 'boundary', '--status', 'accepted', '--decision', '状态放在 session 模块'], { cwd: dir, ...capture() }), 0)
  const log = fs.readFileSync(path.join(dir, '.dsh', 'atelier', 'decisions.tsv'), 'utf8')
  assert.match(log, /boundary\taccepted\t状态放在 session 模块/)
})

test('a chore does not consume the development run, and dangerous commands stay blocked', () => {
  const dir = tempDir()
  gitInit(dir)
  fs.writeFileSync(path.join(dir, 'check.js'), 'process.exit(0)\n')
  const started = capture()
  assert.equal(main(['init', '--playbook', 'chore', '--verify', 'node check.js'], { cwd: dir, ...started }), 0)
  assert.match(started.out.join('\n'), /playbook=chore planRequired=false/)
  assert.equal(fs.existsSync(path.join(dir, '.dsh', 'atelier', 'run.json')), false)
  assert.equal(fs.existsSync(path.join(dir, '.dsh', 'atelier', 'chore.json')), true)
  const write = judgeTool({ name: 'write', args: { file_path: 'src/setup.js', content: 'x' }, workspace: dir, branch: 'main' })
  assert.equal(write, undefined)
  const install = judgeTool({ name: 'bash', args: { command: 'npm install' }, workspace: dir, branch: 'main' })
  assert.equal(install, undefined)
  const removed = judgeTool({ name: 'bash', args: { command: 'rm -rf tmp' }, workspace: dir, branch: 'main' })
  assert.match(removed, /rm -rf/)
  const forced = judgeTool({ name: 'bash', args: { command: 'git push --force origin feature' }, workspace: dir, branch: 'feature' })
  assert.match(forced, /force push/)
  const merged = judgeTool({ name: 'bash', args: { command: 'gh pr merge 12' }, workspace: dir, branch: 'feature' })
  assert.match(merged, /gh pr merge/)
  const early = capture()
  assert.equal(main(['status'], { cwd: dir, ...early }), 1)
  assert.match(early.out.join('\n'), /CHECK_MISSING/)
  assert.match(early.out.join('\n'), /NOT_DONE/)
  assert.equal(main(['chore', 'check'], { cwd: dir, ...capture() }), 0)
  const checked = capture()
  assert.equal(main(['status'], { cwd: dir, ...checked }), 0)
  assert.match(checked.out.join('\n'), /CHECK_FRESH/)
  assert.match(checked.out.join('\n'), /环境检查通过/)
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n')
  const stale = capture()
  assert.equal(main(['status'], { cwd: dir, ...stale }), 1)
  assert.match(stale.out.join('\n'), /CHECK_STALE_OR_FAILED/)
  assert.equal(main(['chore', 'check'], { cwd: dir, ...capture() }), 0)
  assert.equal(main(['init', '--playbook', 'feature', '--verify', 'node check.js'], { cwd: dir, ...capture() }), 0)
  assert.equal(fs.existsSync(path.join(dir, '.dsh', 'atelier', 'run.json')), true)
  const blocked = judgeTool({ name: 'write', args: { file_path: 'src/app.js', content: 'x' }, workspace: dir, branch: 'main' })
  assert.match(blocked, /计划未批准/)
  const complete = judgeTool({ name: 'team_task_update', args: { task_id: 'task-1', expected_revision: 1, action: 'complete' }, workspace: dir, branch: 'main' })
  assert.match(complete, /no verification evidence/)
  const again = capture()
  assert.equal(main(['init', '--playbook', 'bug', '--verify', 'node check.js'], { cwd: dir, ...again }), 1)
  assert.match(again.err.join('\n'), /run already initialized/)
  assert.equal(main(['init', '--playbook', 'chore', '--verify', 'node check.js'], { cwd: dir, ...capture() }), 0)
  const stillBlocked = judgeTool({ name: 'edit', args: { file_path: 'src/app.js', old_string: 'a', new_string: 'b' }, workspace: dir, branch: 'main' })
  assert.match(stillBlocked, /计划未批准/)
  const featureFirst = tempDir()
  gitInit(featureFirst)
  assert.equal(main(['init', '--playbook', 'feature', '--verify', 'node check.js'], { cwd: featureFirst, ...capture() }), 0)
  assert.equal(main(['init', '--playbook', 'chore', '--verify', 'node check.js'], { cwd: featureFirst, ...capture() }), 0)
  const after = judgeTool({ name: 'write', args: { file_path: 'src/app.js', content: 'x' }, workspace: featureFirst, branch: 'main' })
  assert.match(after, /计划未批准/)
  const duringFeature = judgeTool({ name: 'bash', args: { command: 'rm -rf dist' }, workspace: featureFirst, branch: 'main' })
  assert.match(duringFeature, /rm -rf/)
})

test('patch, skills, and plugin registration expose the six roles', async () => {
  assert.equal(fs.readFileSync(path.join(packageRoot, 'cordis.patch.yml'), 'utf8'), renderPatch())
  const loaded = loadPackagedSkills(path.join(packageRoot, 'skills'), packageRoot)
  assert.deepEqual(loaded.candidates.map(skill => skill.name), SKILL_NAMES)
  for (const role of ROLES) assert.ok(SKILL_NAMES.includes(role.skill) || role.skill === 'atelier-lead')
  /** @type {unknown[]} */
  const seen = []
  apply({
    effect(fn) { fn() },
    skills: { registerProvider(create) { seen.push(create()) } },
    tools: { guard(fn) { seen.push(fn) } },
    systemPrompt: {
      getSectionOrder() { return 600 },
      section(section) { seen.push(section) },
    },
    workingDirectory: { get() { return packageRoot } },
  })
  const provider = /** @type {{ list: () => Promise<{name: string}[]> }} */ (seen[0])
  const skills = await provider.list()
  assert.deepEqual(skills.map(skill => skill.name), SKILL_NAMES)
  const definition = await provider.get({ locator: 'atelier-verifier' })
  assert.match(definition.content, /evidence record/)
  const section = /** @type {{ name: string, text: string }} */ (seen[2])
  assert.equal(section.name, 'atelier:policy')
  assert.match(section.text, /Team 模式/)
  assert.match(section.text, /chore/)
  assert.throws(() => apply({
    effect(fn) { fn() },
    skills: { registerProvider() { return () => {} } },
    tools: { guard() { return () => {} } },
    systemPrompt: { getSectionOrder() { return 1 }, section() { return () => {} } },
    workingDirectory: { get() { return packageRoot } },
  }, { roles: [], skills: [] }), /missing role lead/)
})

function capture() {
  const out = /** @type {string[]} */ ([])
  const err = /** @type {string[]} */ ([])
  return {
    out,
    err,
    stdout(line) { out.push(line) },
    stderr(line) { err.push(line) },
  }
}
