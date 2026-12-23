import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { PACKAGE_VERSION } from '../dist/package-metadata.js'
import { createPinnedProject, jsonResult, read, run, snapshot, temporaryDirectory, write } from './helpers.mjs'

test('init dry-run reports exact changes without writing', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"name":"fixture","packageManager":"npm@11.0.0"}\n')
  write(directory, '.prettierrc', '{}\n')
  const before = snapshot(directory)
  const result = run(directory, ['init', '--dry-run', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.deepEqual(snapshot(directory), before)
  const notes = jsonResult(result).notes.join('\n')
  assert.ok(notes.includes(`install @apeck14/agent-lint@${PACKAGE_VERSION} as an exact dev dependency`))
  assert.match(notes, /npm install --save-dev --save-exact/)
  assert.match(notes, /create oxlint\.config\.mts/)
  assert.match(notes, /create \.gitattributes with LF normalization/)
  assert.match(notes, /Before removing \.prettierrc, compare custom rules and ignores.*verify.*CI jobs and Git hooks/)
  assert.doesNotMatch(notes, /agent-lint doctor/)
})

test('init preserves project-owned instructions in real and dry runs', (t) => {
  const directory = createPinnedProject(t)
  const instructions = '<!-- agent-lint:preserve -->\n\nUse the shared workspace policy.\n'
  write(directory, 'AGENTS.md', instructions)
  for (const args of [['init', '--dry-run'], ['init']]) {
    const result = run(directory, args)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(read(directory, 'AGENTS.md'), instructions)
    assert.match(result.stdout, /preserved project-owned AGENTS.md instructions/)
  }
})

test('init verifies the installed pin and preserves package-manager changes', (t) => {
  const directory = temporaryDirectory(t)
  // Only the fixture's npm is on PATH. It replaces the manifest as an install would.
  if (process.platform === 'win32') {
    write(directory, 'npm.cmd', '@copy /y installed.json package.json >nul\r\n')
  } else {
    write(directory, 'npm', '#!/bin/sh\n/bin/cp installed.json package.json\n')
    chmodSync(join(directory, 'npm'), 0o755)
  }
  const install = (version) => {
    write(
      directory,
      'package.json',
      '{"name":"fixture","scripts":{"build":"old-build"},"devDependencies":{"@apeck14/agent-lint":"1.0.3"}}\n'
    )
    write(
      directory,
      'installed.json',
      JSON.stringify({
        name: 'fixture',
        packageManager: 'npm@11.0.0',
        scripts: { build: 'updated-build' },
        devDependencies: { '@apeck14/agent-lint': version }
      })
    )
    return run(directory, ['init', '--format', 'json'], { env: { PATH: directory } })
  }

  const wrong = install(`^${PACKAGE_VERSION}`)
  assert.equal(wrong.status, 2, wrong.stdout)
  const { findings, notes } = jsonResult(wrong)
  assert.match(findings[0].message, /exact dev dependency/)
  assert.match(notes.join('\n'), /completed before failure: npm install/)
  assert.doesNotMatch(notes.join('\n'), /agent-lint doctor/)
  assert.equal(snapshot(directory)['AGENTS.md'], undefined)

  const pinned = install(PACKAGE_VERSION)
  assert.equal(pinned.status, 0, pinned.stdout)
  const manifest = JSON.parse(read(directory, 'package.json'))
  assert.equal(manifest.packageManager, 'npm@11.0.0')
  assert.equal(manifest.scripts.build, 'updated-build')
  assert.equal(manifest.scripts.check, 'agent-lint check')

  // On a pin-only upgrade, keep the package manager's formatting byte for byte.
  const installed = JSON.stringify(manifest, null, 4)
  write(directory, 'installed.json', installed)
  manifest.devDependencies['@apeck14/agent-lint'] = '1.0.3'
  write(directory, 'package.json', JSON.stringify(manifest))
  const upgrade = run(directory, ['init'], { env: { PATH: directory } })
  assert.equal(upgrade.status, 0, upgrade.stderr || upgrade.stdout)
  assert.equal(read(directory, 'package.json'), installed)
})

test('init catches invalid destinations before changing the manifest or other files', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"name":"fixture"}\n')
  write(directory, 'CLAUDE.md/nested', 'existing file\n')
  const before = snapshot(directory)
  for (const args of [['init', '--dry-run'], ['init']]) {
    const result = run(directory, [...args, '--format', 'json'])
    assert.equal(result.status, 2, result.stdout)
    assert.equal(jsonResult(result).findings[0].file, 'CLAUDE.md')
    assert.deepEqual(snapshot(directory), before)
  }
})

test('init is deterministic, detects presets, and is byte-for-byte idempotent', (t) => {
  const directory = createPinnedProject(t, {
    packageManager: 'pnpm@11.25.0',
    type: 'module',
    dependencies: { next: '16.0.0' },
    devDependencies: { jest: '30.0.0' }
  })
  const start = '# Project rules\n\n<!-- agent-lint:start -->'
  const end = '<!-- agent-lint:end -->\n\nKeep migrations reversible.\n'
  write(directory, 'AGENTS.md', `${start}\nOld checks\n${end}`)
  const first = run(directory, ['init', '--format', 'json'])
  assert.equal(first.status, 0, first.stderr || first.stdout)
  assert.match(jsonResult(first).notes.join('\n'), /pnpm exec agent-lint doctor\s+pnpm run check/)
  assert.doesNotMatch(first.stdout, /Before removing/)
  const firstSnapshot = snapshot(directory)
  const second = run(directory, ['init', '--format', 'json'])
  assert.equal(second.status, 0, second.stderr || second.stdout)
  assert.doesNotMatch(second.stdout, /agent-lint doctor/)
  assert.deepEqual(snapshot(directory), firstSnapshot)
  const instructions = read(directory, 'AGENTS.md')
  assert.ok(instructions.startsWith(start))
  assert.ok(instructions.endsWith(end))
  assert.doesNotMatch(instructions, /Old checks/)
  assert.match(read(directory, 'oxlint.config.ts'), /environment: 'universal'/)
  assert.match(read(directory, 'oxlint.config.ts'), /framework: 'next'/)
  assert.match(read(directory, 'oxlint.config.ts'), /testRunner: 'jest'/)
  assert.equal(read(directory, 'CLAUDE.md'), '@AGENTS.md\n')
  const packageJson = JSON.parse(read(directory, 'package.json'))
  assert.equal(packageJson.devDependencies['@apeck14/agent-lint'], PACKAGE_VERSION)
  assert.equal(packageJson.scripts.check, 'agent-lint check')
})

test('init does not mistake server-rendered React for a browser runtime', (t) => {
  const directory = createPinnedProject(t, { type: 'module', dependencies: { react: '19.0.0' } })
  const result = run(directory, ['init', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(read(directory, 'oxlint.config.ts'), /environment: 'node'/)
  assert.match(read(directory, 'oxlint.config.ts'), /framework: 'react'/)
})

test('init preserves edited generated options even when migrating config extensions', (t) => {
  const directory = createPinnedProject(t, { type: 'module' })
  assert.equal(run(directory, ['init']).status, 0)
  const lint = read(directory, 'oxlint.config.ts').replace(
    "framework: 'none'",
    "framework: 'react', ignores: ['custom/**']"
  )
  const format = read(directory, 'oxfmt.config.ts').replace(
    'createOxfmtConfig()',
    'createOxfmtConfig({ format: { printWidth: 80 } })'
  )
  write(directory, 'oxlint.config.ts', lint)
  write(directory, 'oxfmt.config.ts', format)
  const before = snapshot(directory)
  assert.equal(run(directory, ['init']).status, 0)
  assert.deepEqual(snapshot(directory), before)

  const manifest = JSON.parse(read(directory, 'package.json'))
  delete manifest.type
  write(directory, 'package.json', `${JSON.stringify(manifest)}\n`)
  const beforeMigration = snapshot(directory)
  const preview = run(directory, ['init', '--dry-run'])
  assert.equal(preview.status, 0, preview.stderr || preview.stdout)
  assert.match(preview.stdout, /rename managed oxlint\.config\.ts to oxlint\.config\.mts/)
  assert.match(preview.stdout, /preserved customized oxlint\.config\.mts/)
  assert.deepEqual(snapshot(directory), beforeMigration)
  assert.equal(run(directory, ['init']).status, 0)
  assert.equal(read(directory, 'oxlint.config.mts'), lint)
  assert.equal(read(directory, 'oxfmt.config.mts'), format)
  assert.equal(snapshot(directory)['oxlint.config.ts'], undefined)
})

test('npm shrinkwrap participates in package-manager conflict detection', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"name":"fixture","packageManager":"pnpm@11.25.0"}\n')
  write(directory, 'npm-shrinkwrap.json', '{}\n')
  const before = snapshot(directory)
  const result = run(directory, ['init', '--dry-run', '--format', 'json'])
  assert.equal(result.status, 2, result.stdout)
  assert.match(jsonResult(result).findings[0].message, /repository has a npm lockfile/)
  assert.deepEqual(snapshot(directory), before)
})

test('init only recommends a factory import for custom configs missing agent-lint', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"type":"module"}\n')
  write(
    directory,
    'oxlint.config.ts',
    "import { createOxlintConfig } from '@apeck14/agent-lint'\nexport default createOxlintConfig()\n"
  )
  write(directory, 'oxfmt.config.ts', 'export default {}\n')
  const result = run(directory, ['init', '--dry-run', '--format', 'json'])
  assert.equal(result.status, 0, result.stdout)
  const { notes } = jsonResult(result)
  assert.ok(notes.includes('preserved custom oxlint.config.ts'))
  assert.ok(notes.includes('preserved custom oxfmt.config.ts; import the factory manually'))
})

test('init preserves custom files and script collisions', (t) => {
  const directory = createPinnedProject(t, { scripts: { check: 'custom-check', fix: 'custom-fix' } })
  write(directory, 'oxlint.config.ts', 'export default { rules: {} }\n')
  const result = run(directory, ['init', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(read(directory, 'oxlint.config.ts'), 'export default { rules: {} }\n')
  assert.equal(snapshot(directory)['oxlint.config.mts'], undefined)
  const packageJson = JSON.parse(read(directory, 'package.json'))
  assert.equal(packageJson.scripts.check, 'custom-check')
  assert.equal(packageJson.scripts['agent:check'], 'agent-lint check')
  assert.match(jsonResult(result).notes.join('\n'), /npx --no-install agent-lint doctor\s+npm run agent:check/)
  const instructions = read(directory, 'AGENTS.md')
  assert.match(instructions, /npx --no-install agent-lint check <paths>/)
  assert.match(instructions, /npm run agent:fix -- <paths>/)
  assert.match(instructions, /npm run agent:check/)
  assert.doesNotMatch(instructions, /npm run test/)

  packageJson.scripts.typecheck = 'tsc --noEmit'
  packageJson.scripts.test = 'echo "Error: no test specified" && exit 1'
  write(directory, 'package.json', JSON.stringify(packageJson))
  const updated = run(directory, ['init'])
  assert.equal(updated.status, 0, updated.stderr || updated.stdout)
  const { scripts } = JSON.parse(read(directory, 'package.json'))
  assert.equal(scripts.check, 'custom-check')
  assert.equal(scripts['agent:check'], 'agent-lint check --typecheck')
  const updatedInstructions = read(directory, 'AGENTS.md')
  assert.match(updatedInstructions, /npm run agent:check/)
  assert.doesNotMatch(updatedInstructions, /npm run test/)
})

test('init keeps typechecking in direct instructions when both check scripts are custom', (t) => {
  const scripts = { check: 'custom-check', 'agent:check': 'agent-lint check src', typecheck: 'tsc --noEmit' }
  const directory = createPinnedProject(t, { scripts })
  const result = run(directory, ['init'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const installed = JSON.parse(read(directory, 'package.json')).scripts
  assert.equal(installed.check, scripts.check)
  assert.equal(installed['agent:check'], scripts['agent:check'])
  assert.match(result.stdout, /npx --no-install agent-lint doctor\s+npx --no-install agent-lint check --typecheck/)
  assert.match(read(directory, 'AGENTS.md'), /`npx --no-install agent-lint check --typecheck`/)
})

test('init keeps agent-lint only as an exact development dependency', (t) => {
  const directory = createPinnedProject(t, { dependencies: { '@apeck14/agent-lint': '1.0.3' } })
  const preview = run(directory, ['init', '--dry-run', '--format', 'json'])
  const result = run(directory, ['init', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const { notes } = jsonResult(preview)
  const applied = jsonResult(result).notes
  assert.deepEqual(notes.slice(1), applied.slice(1, notes.length))
  assert.match(applied.slice(notes.length).join('\n'), /agent-lint doctor\s+npm run check\s+Review existing findings/)
  assert.ok(notes[0].includes(directory))
  assert.match(notes.join('\n'), /remove @apeck14\/agent-lint from production dependencies/)
  assert.doesNotMatch(notes.join('\n'), /npm install/)
  const packageJson = JSON.parse(read(directory, 'package.json'))
  assert.equal(packageJson.devDependencies['@apeck14/agent-lint'], PACKAGE_VERSION)
  assert.equal(packageJson.dependencies, undefined)
})

test('init makes local typechecking and existing tests part of the final agent workflow', (t) => {
  const directory = createPinnedProject(t, {
    packageManager: 'pnpm@11.25.0',
    scripts: { check: 'agent-lint check', test: 'node --test' },
    devDependencies: { typescript: '5.9.3' }
  })
  write(directory, 'tsconfig.json', '{"include":["src"]}\n')
  const result = run(directory, ['init', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const packageJson = JSON.parse(read(directory, 'package.json'))
  assert.equal(packageJson.scripts.check, 'agent-lint check --typecheck')
  assert.equal(read(directory, '.gitattributes'), '* text=auto eol=lf\n')
  const instructions = read(directory, 'AGENTS.md')
  assert.ok(instructions.trim().split(/\s+/).length <= 100)
  assert.match(instructions, /pnpm exec agent-lint check <paths>.*\n.*pnpm run fix <paths>/)
  assert.match(instructions, /pnpm run check/)
  assert.match(instructions, /pnpm run test/)
  assert.match(instructions, /pnpm run deadcode/)
  assert.doesNotMatch(instructions, /--changed/)
  assert.match(instructions, /do not weaken rules or add ignores unless explicitly requested/i)
})

test('ambiguous lockfiles fail without mutation', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"name":"fixture"}\n')
  write(directory, 'package-lock.json', '{}\n')
  write(directory, 'pnpm-lock.yaml', 'lockfileVersion: 9\n')
  const before = snapshot(directory)
  const result = run(directory, ['init', '--format', 'json'])
  assert.equal(result.status, 2)
  assert.match(jsonResult(result).findings[0].message, /Multiple package-manager lockfiles/)
  assert.deepEqual(snapshot(directory), before)
})

test('init points workspace members to one root before installing or writing', (t) => {
  for (const [file, content] of [
    ['pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n"],
    ['package.json', '{"workspaces":["packages/*"]}\n'],
    ['package.json', '{"workspaces":{"packages":["./packages/*"]}}\n']
  ]) {
    const root = temporaryDirectory(t)
    if (file === 'pnpm-workspace.yaml') write(root, 'package.json', '{"private":true}\n')
    write(root, file, content)
    write(root, 'packages/web/package.json', '{"name":"web"}\n')
    const before = snapshot(root)
    const result = run(join(root, 'packages/web'), ['init', '--format', 'json'])
    assert.equal(result.status, 2, result.stdout)
    assert.match(jsonResult(result).findings[0].message, /workspace root/)
    const preview = run(root, ['init', '--dry-run'])
    assert.equal(preview.status, 0, preview.stdout)
    assert.match(preview.stdout, file === 'pnpm-workspace.yaml' ? /pnpm add --save-dev/ : /npm install --save-dev/)
    assert.deepEqual(snapshot(root), before)
  }
})

test('init respects independent nested projects and Git boundaries', (t) => {
  const root = temporaryDirectory(t)
  const app = join(root, 'examples/web')
  write(root, 'package.json', '{"workspaces":["packages/*"]}\n')
  write(root, 'oxlint.config.ts', 'export default {}\n')
  write(app, 'package.json', '{"name":"web"}\n')
  const preview = () => run(app, ['init', '--dry-run', '--format', 'json'])
  assert.equal(preview().status, 0)

  write(root, 'pnpm-workspace.yaml', "packages:\n  - '**'\n")
  write(app, 'package-lock.json', '{}\n')
  assert.equal(preview().status, 0)

  write(
    root,
    'oxlint.config.ts',
    "import { createOxlintConfig } from '@apeck14/agent-lint'\nexport default createOxlintConfig()\n"
  )
  const nested = preview()
  assert.equal(nested.status, 2, nested.stdout)
  assert.match(jsonResult(nested).findings[0].message, /oxlint\.config\.ts.*one root preset/)
  write(app, '.git', 'gitdir: ../../.git/modules/web\n')
  assert.equal(preview().status, 0)
})
