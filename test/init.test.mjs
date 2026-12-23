import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { PACKAGE_NAME, PACKAGE_VERSION } from '../dist/package-metadata.js'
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
  assert.ok(notes.includes(`install ${PACKAGE_NAME}@${PACKAGE_VERSION} as an exact dev dependency`))
  assert.match(notes, /npm install --save-dev --save-exact/)
  assert.match(notes, /create oxlint\.config\.mts/)
  assert.doesNotMatch(notes, /\.gitattributes|AGENTS\.md|CLAUDE\.md/)
  assert.match(notes, /Before removing \.prettierrc, compare custom rules and ignores.*verify.*CI jobs and Git hooks/)
  assert.doesNotMatch(notes, /agent-lint doctor/)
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
    write(directory, 'package.json', '{"name":"fixture","scripts":{"build":"old-build"}}\n')
    write(
      directory,
      'installed.json',
      JSON.stringify({
        name: 'fixture',
        packageManager: 'npm@11.0.0',
        scripts: { build: 'updated-build' },
        devDependencies: { [PACKAGE_NAME]: version }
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
  assert.equal(snapshot(directory)['oxlint.config.mts'], undefined)

  const pinned = install(PACKAGE_VERSION)
  assert.equal(pinned.status, 0, pinned.stdout)
  const manifest = JSON.parse(read(directory, 'package.json'))
  assert.equal(manifest.packageManager, 'npm@11.0.0')
  assert.equal(manifest.scripts.build, 'updated-build')
  assert.equal(manifest.scripts.check, 'agent-lint check')

  const resolved = `node_modules/${PACKAGE_NAME}/package.json`
  write(directory, resolved, JSON.stringify({ version: '0.0.0' }))
  assert.equal(install('catalog:tools').status, 2)
  write(directory, resolved, JSON.stringify({ version: PACKAGE_VERSION }))
  const catalog = install('catalog:tools')
  assert.equal(catalog.status, 0, catalog.stdout)
  assert.equal(JSON.parse(read(directory, 'package.json')).devDependencies[PACKAGE_NAME], 'catalog:tools')
})

test('init catches invalid destinations before changing the manifest or other files', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', '{"name":"fixture"}\n')
  write(directory, 'oxfmt.config.mts/nested', 'existing file\n')
  const before = snapshot(directory)
  for (const args of [['init', '--dry-run'], ['init']]) {
    const result = run(directory, [...args, '--format', 'json'])
    assert.equal(result.status, 2, result.stdout)
    assert.equal(jsonResult(result).findings[0].file, 'oxfmt.config.mts')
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
  const first = run(directory, ['init', '--format', 'json'])
  assert.equal(first.status, 0, first.stderr || first.stdout)
  assert.match(jsonResult(first).notes.join('\n'), /pnpm exec agent-lint doctor\s+pnpm run check/)
  assert.doesNotMatch(first.stdout, /Before removing/)
  // A checkout can change line endings without changing the factory options.
  write(directory, 'oxfmt.config.ts', read(directory, 'oxfmt.config.ts').replaceAll('\n', '\r\n'))
  const firstSnapshot = snapshot(directory)
  const second = run(directory, ['init', '--format', 'json'])
  assert.equal(second.status, 0, second.stderr || second.stdout)
  assert.doesNotMatch(second.stdout, /agent-lint doctor|preserved customized/)
  assert.deepEqual(snapshot(directory), firstSnapshot)
  assert.deepEqual(Object.keys(firstSnapshot).sort(), ['oxfmt.config.ts', 'oxlint.config.ts', 'package.json'])
  assert.match(read(directory, 'oxlint.config.ts'), /environment: 'universal'/)
  assert.match(read(directory, 'oxlint.config.ts'), /framework: 'next'/)
  assert.match(read(directory, 'oxlint.config.ts'), /testRunner: 'jest'/)
  const packageJson = JSON.parse(read(directory, 'package.json'))
  assert.equal(packageJson.devDependencies[PACKAGE_NAME], PACKAGE_VERSION)
  assert.deepEqual(packageJson.scripts, {
    check: 'agent-lint check',
    fix: 'agent-lint fix',
    deadcode: 'agent-lint deadcode'
  })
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
  assert.equal(packageJson.scripts.fix, 'custom-fix')
  assert.equal(packageJson.scripts['agent:fix'], 'agent-lint fix')

  packageJson.scripts.typecheck = 'tsc --noEmit'
  write(directory, 'package.json', JSON.stringify(packageJson))
  const updated = run(directory, ['init'])
  assert.equal(updated.status, 0, updated.stderr || updated.stdout)
  const { scripts } = JSON.parse(read(directory, 'package.json'))
  assert.equal(scripts.check, 'custom-check')
  assert.equal(scripts['agent:check'], 'agent-lint check --typecheck')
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
})

test('init preserves dependency policies, package layout and previously generated files', (t) => {
  for (const [section, name, spec] of [
    ['dependencies', PACKAGE_NAME, '1.0.3'],
    ['devDependencies', PACKAGE_NAME, 'catalog:'],
    ['devDependencies', PACKAGE_NAME, 'workspace:*'],
    ['optionalDependencies', PACKAGE_NAME, 'file:../agent-lint'],
    ['peerDependencies', PACKAGE_NAME, '^1.0.0'],
    ['devDependencies', '@internal/lint', `npm:${PACKAGE_NAME}@1.1.0`]
  ]) {
    const directory = temporaryDirectory(t)
    const manifest = {
      private: true,
      name: 'fixture',
      [section]: { [name]: spec },
      scripts: { lint: 'agent-lint lint', build: 'legacy-build' }
    }
    const serialize = () => JSON.stringify(manifest, null, 4).replaceAll('\n', '\r\n')
    write(directory, 'package.json', serialize())
    const files = {
      'AGENTS.md': '<!-- agent-lint:start -->\nOld checks\n<!-- agent-lint:end -->\n',
      'CLAUDE.md': 'Project policy\n',
      '.gitattributes': '*.cmd text eol=crlf\n'
    }
    for (const [file, contents] of Object.entries(files)) write(directory, file, contents)
    const preview = run(directory, ['init', '--dry-run', '--format', 'json'])
    assert.doesNotMatch(preview.stdout, /npm install/)
    const result = run(directory, ['init', '--format', 'json'], { env: { PATH: directory } })
    assert.equal(result.status, 0, result.stdout)
    const notes = jsonResult(preview).notes
    assert.deepEqual(notes.slice(1), jsonResult(result).notes.slice(1, notes.length))
    Object.assign(manifest.scripts, {
      check: 'agent-lint check',
      fix: 'agent-lint fix',
      deadcode: 'agent-lint deadcode'
    })
    assert.equal(read(directory, 'package.json'), serialize())
    for (const [file, contents] of Object.entries(files)) assert.equal(read(directory, file), contents)
    for (const tool of ['oxlint', 'oxfmt']) {
      const config = read(directory, `${tool}.config.mts`)
      assert.ok(config.startsWith(`// Generated by ${PACKAGE_NAME}.`))
      assert.ok(config.includes(`from '${name}'\r\n`))
    }
  }
})

test('init enables typechecking for a local compiler and project config', (t) => {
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
  assert.equal(packageJson.scripts.test, 'node --test')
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
    `import { createOxlintConfig } from '${PACKAGE_NAME}'\nexport default createOxlintConfig()\n`
  )
  const nested = preview()
  assert.equal(nested.status, 2, nested.stdout)
  assert.match(jsonResult(nested).findings[0].message, /oxlint\.config\.ts.*one root preset/)
  write(app, '.git', 'gitdir: ../../.git/modules/web\n')
  assert.equal(preview().status, 0)
})
