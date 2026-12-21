import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { jsonResult, read, root, write } from './helpers.mjs'

const pnpmCli = process.env.npm_execpath
if (!pnpmCli) throw new Error('pnpm CLI path is unavailable')

const { packageManager } = JSON.parse(read(root, 'package.json'))
const directory = mkdtempSync(join(tmpdir(), 'agent-lint-package-'))
const consumer = join(directory, 'consumer')
const installedRoot = join(consumer, 'node_modules', '@apeck14', 'agent-lint')

function pnpm(args, cwd) {
  const result = spawnSync(process.execPath, [pnpmCli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    windowsHide: true
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

function agentLint(...args) {
  return spawnSync(process.execPath, [join(installedRoot, 'dist', 'cli.js'), ...args], {
    cwd: consumer,
    encoding: 'utf8',
    env: { ...process.env, AGENT_LINT_SKIP_INSTALL: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
    windowsHide: true
  })
}

try {
  pnpm(['pack', '--pack-destination', directory], root)
  const tarball = readdirSync(directory).find((name) => name.endsWith('.tgz'))
  assert.ok(tarball, 'pnpm pack did not create a tarball')

  write(consumer, 'package.json', `${JSON.stringify({ name: 'packed-consumer', packageManager, private: true })}\n`)
  write(consumer, 'pnpm-workspace.yaml', 'minimumReleaseAge: 10080\nminimumReleaseAgeStrict: true\n')
  pnpm(['add', '--prefer-offline', '--ignore-scripts', '--save-exact', join(directory, tarball)], consumer)

  const manifest = JSON.parse(read(installedRoot, 'package.json'))
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ['knip', 'oxfmt', 'oxlint'])
  for (const lifecycle of ['install', 'postinstall', 'preinstall', 'prepare']) {
    assert.equal(manifest.scripts?.[lifecycle], undefined)
  }
  const files = readdirSync(installedRoot)
  assert.equal(files.includes('src'), false)
  assert.equal(files.includes('test'), false)

  const api = await import(pathToFileURL(join(installedRoot, 'dist', 'index.js')).href)
  assert.equal(typeof api.createOxlintConfig, 'function')
  assert.equal(typeof api.createOxfmtConfig, 'function')

  const localManifest = read(consumer, 'package.json')
  const initialized = agentLint('init', '--format', 'json')
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout)
  const initializedPackage = JSON.parse(read(consumer, 'package.json'))
  assert.equal(initializedPackage.devDependencies['@apeck14/agent-lint'], manifest.version)
  assert.equal(initializedPackage.scripts.check, 'agent-lint check')
  assert.match(read(consumer, 'AGENTS.md'), /pnpm run check/)
  assert.equal(read(consumer, 'CLAUDE.md'), '@AGENTS.md\n')

  write(consumer, 'src/index.ts', 'export const ready = true\n')

  const cli = agentLint('check')
  assert.equal(cli.status, 0, cli.stderr || cli.stdout)
  assert.equal(cli.stdout, 'check: clean\n')
  const doctor = agentLint('doctor')
  assert.equal(doctor.status, 0, doctor.stderr || doctor.stdout)
  const again = agentLint('init', '--dry-run')
  assert.equal(again.status, 0, again.stderr || again.stdout)
  assert.match(again.stdout, /no changes/)

  write(consumer, 'src/App.tsx', 'debugger\nexport let ready=true;\n')
  const bad = agentLint('check', '--format', 'json')
  assert.equal(bad.status, 1, bad.stdout)
  assert.ok(
    jsonResult(bad).findings.some((issue) => issue.rule === 'eslint/no-debugger' && issue.file === 'src/App.tsx')
  )
  write(consumer, 'src/App.tsx', 'export let ready=true;\n')
  const fixed = agentLint('fix', 'src/App.tsx')
  assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout)
  assert.equal(read(consumer, 'src/App.tsx'), 'export const ready = true\n')

  // Restore the tarball reference so pnpm doesn't look up the unpublished version pinned by init.
  write(consumer, 'package.json', localManifest)
  write(consumer, 'tsconfig.app.json', '{"include":["src"]}\n')
  write(consumer, 'jsconfig.json', '{"include":["missing"]}\n')
  write(consumer, 'src/index.ts', 'export const ready: boolean = 1\n')
  for (const version of ['5.9.3', '6.0.3', '7.0.2']) {
    pnpm(
      ['add', '--prefer-offline', '--ignore-scripts', '--save-dev', '--save-exact', `typescript@${version}`],
      consumer
    )
    write(consumer, 'tsconfig.json', '{"extends":"./tsconfig.app.json"}\n')
    const result = agentLint('check', 'src', '--typecheck', '--format', 'json')
    assert.equal(result.status, 1, result.stderr || result.stdout)
    const { findings } = jsonResult(result)
    assert.deepEqual(
      findings.map(({ file, rule, line, column }) => [file, rule, line, column]),
      [['src/index.ts', 'TS2322', 1, 14]],
      result.stdout
    )
    write(consumer, 'tsconfig.json', '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}\n')
    const empty = agentLint('check', 'src', '--typecheck', '--format', 'json')
    assert.equal(empty.status, 2, empty.stderr || empty.stdout)
    assert.equal(jsonResult(empty).findings[0].rule, 'typescript/project-references')
    assert.equal(existsSync(join(consumer, 'src/index.js')), false)
    process.stdout.write(`TypeScript ${version}: expected diagnostic received\n`)
  }

  // An in-place install can reuse the native bindings from the healthy installation.
  rmSync(join(consumer, 'node_modules'), { recursive: true, force: true })
  pnpm(['install', '--no-optional', '--ignore-scripts', '--frozen-lockfile', '--offline'], consumer)
  write(consumer, 'package.json', JSON.stringify(initializedPackage))
  const broken = agentLint('doctor', '--format', 'json')
  assert.equal(broken.status, 1, broken.stderr || broken.stdout)
  const missing = jsonResult(broken).findings
  assert.equal(missing.length, 3, broken.stdout)
  assert.ok(
    missing.every((finding) => finding.rule === 'doctor/binary' && finding.message.includes('optional dependencies'))
  )
  const messages = []
  for (const command of ['check', 'deadcode']) {
    const result = agentLint(command, '--format', 'json')
    assert.equal(result.status, 2, result.stderr || result.stdout)
    messages.push(...jsonResult(result).findings.map((issue) => issue.message))
  }
  assert.deepEqual(messages.sort(), missing.map((finding) => finding.message).sort())
  process.stdout.write('packed consumer: clean\n')
} finally {
  rmSync(directory, { force: true, recursive: true })
}
