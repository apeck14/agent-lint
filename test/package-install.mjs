import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { jsonResult, read, root, write } from './helpers.mjs'

const pnpmCli = process.env.npm_execpath
if (!pnpmCli) throw new Error('pnpm CLI path is unavailable')

const { name, version, devDependencies, packageManager } = JSON.parse(read(root, 'package.json'))
const directory = mkdtempSync(join(tmpdir(), 'agent-lint-package-'))
const consumer = join(directory, 'consumer')
const installedRoot = join(consumer, 'node_modules', name)

function pnpm(args, cwd) {
  const result = spawnSync(process.execPath, [pnpmCli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    windowsHide: true
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

function addDevDependency(specifier) {
  pnpm(['add', '--prefer-offline', '--ignore-scripts', '--save-dev', '--save-exact', specifier], consumer)
}

function agentLint(...args) {
  return spawnSync(process.execPath, [join(installedRoot, 'dist', 'cli.js'), ...args], {
    cwd: consumer,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    windowsHide: true
  })
}

try {
  pnpm(['pack', '--pack-destination', directory], root)
  const tarball = readdirSync(directory).find((name) => name.endsWith('.tgz'))
  assert.ok(tarball, 'pnpm pack did not create a tarball')

  // Resolve the exact version from the tarball throughout the test, including subsequent installs.
  const project = { name: 'packed-consumer', private: true, devDependencies: { [name]: version }, packageManager }
  write(consumer, 'package.json', JSON.stringify(project, null, 2) + '\n')
  write(
    consumer,
    'pnpm-workspace.yaml',
    `${read(root, 'pnpm-workspace.yaml')}\noverrides:\n  '${name}': 'file:../${tarball}'\n`
  )
  pnpm(['install', '--prefer-offline', '--ignore-scripts'], consumer)

  const manifest = JSON.parse(read(installedRoot, 'package.json'))
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ['globster', 'ignore', 'knip', 'oxfmt', 'oxlint'])
  for (const lifecycle of ['install', 'postinstall', 'preinstall', 'prepare']) {
    assert.equal(manifest.scripts?.[lifecycle], undefined)
  }
  const files = readdirSync(installedRoot)
  assert.equal(files.includes('src'), false)
  assert.equal(files.includes('test'), false)

  const api = await import(pathToFileURL(join(installedRoot, 'dist', 'index.js')).href)
  assert.equal(typeof api.createOxlintConfig, 'function')
  assert.equal(typeof api.createOxfmtConfig, 'function')

  const initialized = agentLint('init', '--format', 'json')
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout)
  const initializedPackage = JSON.parse(read(consumer, 'package.json'))
  assert.equal(initializedPackage.devDependencies[name], manifest.version)
  assert.equal(initializedPackage.scripts.check, 'agent-lint check')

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
  const bad = agentLint('check', 'src/**/*.{ts,tsx}', '--format', 'json')
  assert.equal(bad.status, 1, bad.stdout)
  assert.ok(
    jsonResult(bad).findings.some((issue) => issue.rule === 'eslint/no-debugger' && issue.file === 'src/App.tsx')
  )
  write(consumer, 'src/App.tsx', 'export let ready=true;\n')
  const fixed = agentLint('fix', 'src/App.tsx')
  assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout)
  assert.equal(read(consumer, 'src/App.tsx'), 'export const ready = true\n')

  write(consumer, 'jsconfig.json', '{"include":["missing"]}\n')
  write(consumer, 'src/index.ts', 'export const ready: boolean = 1\n')
  for (const compiler of ['5.5.4', '5.6.3', '5.9.3', '6.0.3', '7.0.2', devDependencies.typescript]) {
    addDevDependency(`typescript@${compiler}`)
    const compilerOptions = compiler === '5.5.4' ? {} : { noCheck: true }
    write(consumer, 'tsconfig.app.json', JSON.stringify({ compilerOptions, include: ['src'] }))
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
    process.stdout.write(`TypeScript ${compiler}: expected diagnostic received\n`)
  }

  // Only the consumer opting into type-aware linting should need the backend.
  write(consumer, 'tsconfig.json', '{"compilerOptions":{"strict":true},"include":["src"]}\n')
  write(consumer, 'src/save.ts', 'async function save() {\n  return 42\n}\nsave()\n')
  const ordinary = agentLint('lint', 'src/save.ts')
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout)
  const config = 'oxlint.config.mts'
  const originalConfig = read(consumer, config)
  write(
    consumer,
    config,
    `import { createOxlintConfig } from '${name}'\nexport default createOxlintConfig({ typeAware: true })\n`
  )
  const unavailable = agentLint('lint', 'src/save.ts', '--format', 'json')
  assert.equal(unavailable.status, 2, unavailable.stdout)
  assert.match(jsonResult(unavailable).findings[0].message, /oxlint-tsgolint/)
  const missingBackend = agentLint('doctor', '--format', 'json')
  assert.equal(missingBackend.status, 1, missingBackend.stdout)
  assert.match(jsonResult(missingBackend).findings[0].message, /oxlint-tsgolint/)
  addDevDependency('oxlint-tsgolint@7.1.2000')
  const ready = agentLint('doctor')
  assert.equal(ready.status, 0, ready.stderr || ready.stdout)
  const typed = agentLint('check', 'src/save.ts', '--typecheck', '--format', 'json')
  assert.equal(typed.status, 1, typed.stderr || typed.stdout)
  assert.deepEqual(
    jsonResult(typed).findings.map(({ file, rule }) => [file, rule]),
    [
      ['src/index.ts', 'TS2322'],
      ['src/save.ts', 'typescript/no-floating-promises']
    ],
    typed.stdout
  )
  const fix = agentLint('fix', 'src/save.ts', '--format', 'json')
  assert.equal(fix.status, 1, fix.stdout)
  assert.equal(jsonResult(fix).findings[0].rule, 'typescript/no-floating-promises')
  assert.match(read(consumer, 'src/save.ts'), /^save\(\)$/m)

  const unusedBackend = () => {
    const result = agentLint('deadcode', '--format', 'json')
    assert.notEqual(result.status, 2, result.stderr || result.stdout)
    return jsonResult(result).findings.some((issue) => issue.message === 'devDependencies: oxlint-tsgolint')
  }
  assert.equal(unusedBackend(), false)
  write(consumer, config, originalConfig)
  assert.equal(unusedBackend(), true)

  // An in-place install can reuse the native bindings from the healthy installation.
  rmSync(join(consumer, 'node_modules'), { recursive: true, force: true })
  pnpm(['install', '--no-optional', '--ignore-scripts', '--frozen-lockfile', '--offline'], consumer)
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
