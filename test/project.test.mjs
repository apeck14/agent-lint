import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import test from 'node:test'

import { PACKAGE_NAME } from '../dist/package-metadata.js'
import { runProcess } from '../dist/process.js'
import { createProject, git, jsonResult, read, root, run, snapshot, temporaryDirectory, write } from './helpers.mjs'

test(
  'Windows runs native Bun executables without requiring a cmd shim',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const directory = temporaryDirectory(t)
    copyFileSync(process.execPath, join(directory, 'bun.exe'))
    const previousPath = process.env.PATH
    process.env.PATH = `${directory}${delimiter}${previousPath ?? ''}`
    try {
      const result = await runProcess('bun', ['--version'], directory)
      assert.equal(result.exitCode, 0, result.error?.message || result.stderr)
      assert.equal(result.stdout.trim(), process.version)
    } finally {
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
  }
)

function initializeRepository(directory) {
  git(directory, ['init', '-b', 'main'])
  git(directory, ['config', 'core.autocrlf', 'false'])
  git(directory, ['config', 'user.name', 'Test'])
  git(directory, ['config', 'user.email', 'test@example.invalid'])
  git(directory, ['add', '.'])
  git(directory, ['commit', '--allow-empty', '-m', 'base'])
}

test('fix --changed treats a leading ! as part of the filename, never a formatter exclusion', (t) => {
  const directory = createProject(t)
  const source = 'export const value=1;\n'
  write(directory, 'untouched.ts', source)
  initializeRepository(directory)
  write(directory, '!urgent.ts', source)

  const result = run(directory, ['fix', '--changed'])
  assert.equal(result.status, 0, result.stdout)
  assert.equal(read(directory, 'untouched.ts'), source)
  assert.equal(read(directory, '!urgent.ts'), 'export const value = 1\n')
})

test('fix --changed skips tracked files under newly ignored directories', (t) => {
  const directory = createProject(t)
  write(directory, 'src/cache/data.ts', 'export const value = 0\n')
  initializeRepository(directory)
  write(directory, 'src/.gitignore', 'cache/\n')
  const source = 'export let value=1;\n'
  write(directory, 'src/cache/data.ts', source)
  write(directory, 'src/main.ts', source)

  const result = run(directory, ['fix', '--changed'])
  assert.equal(result.status, 0, result.stdout)
  assert.equal(read(directory, 'src/cache/data.ts'), source)
  assert.equal(read(directory, 'src/main.ts'), 'export const value = 1\n')
})

test('fix --changed does not descend into an untracked repository', (t) => {
  const directory = createProject(t)
  initializeRepository(directory)
  const source = 'export let value=1;\n'
  write(directory, 'embedded/index.ts', source)
  initializeRepository(join(directory, 'embedded'))

  const result = run(directory, ['fix', '--changed', '--format', 'json'])
  assert.equal(result.status, 0, result.stdout)
  assert.ok(jsonResult(result).notes.includes('no changed files'))
  assert.equal(read(directory, 'embedded/index.ts'), source)
})

test('changed mode includes staged and untracked files', (t) => {
  const directory = createProject(t)
  write(directory, 'src/tracked.ts', 'export const tracked = true\n')
  write(directory, 'src/unstaged.ts', 'export const unstaged = true\n')
  write(directory, 'src/rename-me.ts', 'export const renamed = true\n')
  initializeRepository(directory)

  write(directory, 'src/tracked.ts', 'debugger\n')
  git(directory, ['add', 'src/tracked.ts'])
  write(directory, 'src/unstaged.ts', 'debugger\n')
  git(directory, ['mv', 'src/rename-me.ts', 'src/space name.ts'])
  write(directory, 'src/space name.ts', 'debugger\n')
  write(directory, 'src/naïve.ts', 'debugger\n')
  const result = run(directory, ['check', '--changed', '--format', 'json'])
  const files = jsonResult(result)
    .findings.filter((finding) => finding.rule === 'eslint/no-debugger')
    .map((finding) => finding.file)
  assert.equal(result.status, 1)
  assert.deepEqual(new Set(files), new Set(['src/naïve.ts', 'src/space name.ts', 'src/tracked.ts', 'src/unstaged.ts']))
})

test('changed mode fails outside Git and invalid refs fail clearly', (t) => {
  const directory = temporaryDirectory(t)
  const changed = run(directory, ['check', '--changed', '--format', 'json'])
  assert.equal(changed.status, 2)
  assert.match(jsonResult(changed).findings[0].message, /require a Git repository/)

  initializeRepository(directory)
  const since = run(directory, ['check', '--since', 'not-a-ref', '--format', 'json'])
  assert.equal(since.status, 2)
  const [failure] = jsonResult(since).findings
  assert.equal(failure.tool, 'agent-lint')
  assert.match(failure.message, /not-a-ref|merge base/i)
  assert.match(failure.message, /fetch more history/)
})

test('CI explains why --changed skips commits even with local artifacts', (t) => {
  const directory = temporaryDirectory(t)
  initializeRepository(directory)

  const options = { env: { CI: 'true' } }
  const changed = run(directory, ['check', '--changed', '--format', 'json'], options)
  assert.equal(changed.status, 0, changed.stdout)
  assert.match(jsonResult(changed).notes.join('\n'), /--since <ref>/)

  const since = run(directory, ['check', '--since', 'HEAD', '--format', 'json'], options)
  assert.equal(since.status, 0, since.stdout)
  assert.deepEqual(jsonResult(since).notes, ['no changed files'])

  write(directory, 'build.log', 'done\n')
  const withArtifact = run(directory, ['check', '--changed', '--format', 'json'], options)
  assert.equal(withArtifact.status, 0, withArtifact.stdout)
  assert.match(jsonResult(withArtifact).notes.join('\n'), /--since <ref>/)
})

test('since mode unions branch commits with working-tree changes', (t) => {
  const directory = createProject(t)
  write(directory, 'src/committed.ts', 'export const committed = true\n')
  initializeRepository(directory)
  git(directory, ['tag', 'base'])
  write(directory, 'src/committed.ts', 'debugger\n')
  git(directory, ['add', 'src/committed.ts'])
  git(directory, ['commit', '-m', 'branch change'])
  write(directory, 'src/current.ts', 'debugger\n')

  const result = run(directory, ['check', '--since', 'base', '--format', 'json'])
  const files = jsonResult(result)
    .findings.filter((finding) => finding.rule === 'eslint/no-debugger')
    .map((finding) => finding.file)
  assert.equal(result.status, 1)
  assert.deepEqual(new Set(files), new Set(['src/committed.ts', 'src/current.ts']))
})

test('Git selection from a nested package includes every change and excludes siblings', (t) => {
  const directory = createProject(t)
  const nested = join(directory, 'packages', 'app')
  for (const name of ['committed', 'staged', 'unstaged']) {
    write(directory, `packages/app/${name}.ts`, `export const ${name} = true\n`)
  }
  write(directory, 'packages/other/index.ts', 'export const ready = true\n')
  initializeRepository(directory)
  git(directory, ['tag', 'base'])
  write(nested, 'committed.ts', 'debugger\n')
  git(directory, ['add', '.'])
  git(directory, ['commit', '-m', 'branch'])
  write(nested, 'staged.ts', 'debugger\n')
  git(directory, ['add', '.'])
  write(nested, 'unstaged.ts', 'debugger\n')
  write(nested, 'untracked.ts', 'debugger\n')
  write(directory, 'packages/other/index.ts', 'debugger\n')
  write(directory, 'packages/other/untracked.ts', 'debugger\n')

  for (const [flags, expected] of [
    [['--changed'], ['staged.ts', 'unstaged.ts', 'untracked.ts']],
    [
      ['--since', 'base'],
      ['committed.ts', 'staged.ts', 'unstaged.ts', 'untracked.ts']
    ]
  ]) {
    const result = run(nested, ['check', ...flags, '--format', 'json'])
    assert.equal(result.status, 1, result.stdout)
    assert.deepEqual(
      jsonResult(result)
        .findings.filter((finding) => finding.rule === 'eslint/no-debugger')
        .map((finding) => finding.file),
      expected
    )
  }
})

const typecheckArgs = ['check', 'src', '--typecheck', '--format', 'json']

function linkTypeScript(directory) {
  mkdirSync(join(directory, 'node_modules'))
  symlinkSync(join(root, 'node_modules/typescript'), join(directory, 'node_modules/typescript'), 'junction')
}

test('a flood of lint findings cannot hide a setup failure or the first compiler error', (t) => {
  const directory = createProject(t)
  write(directory, 'alpha.ts', 'debugger\n'.repeat(60))
  write(directory, 'z.ts', "export const x: number = 'oops'\n")
  const args = ['check', 'alpha.ts', 'z.ts', '--typecheck']
  const missing = run(directory, [...args, '--format', 'agent', '--max-diagnostics', '1'])
  assert.equal(missing.status, 2, missing.stdout)
  assert.match(missing.stdout, /typescript\/config-missing/)
  assert.match(missing.stdout, /60 more \(60 oxlint\).*--no-diagnostic-limit/)

  linkTypeScript(directory)
  write(directory, 'tsconfig.json', '{"include":["z.ts"]}\n')
  const result = run(directory, [...args, '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  const { findings, omitted, total } = jsonResult(result)
  assert.equal(total, 61)
  assert.equal(omitted, 11)
  assert.equal(findings.length, 50)
  assert.ok(findings.some(({ file, rule }) => file === 'z.ts' && rule === 'TS2322'))
})

test('doctor and truncated checks surface compiler option failures', (t) => {
  const directory = createProject(t, { packageJson: { scripts: { check: 'agent-lint check --typecheck' } } })
  linkTypeScript(directory)
  write(directory, 'a.ts', 'export const flag: boolean = 1\n')
  write(directory, 'tsconfig.json', '{"compilerOptions":{"badOption":true,"unknownOption":true},"include":["a.ts"]}\n')
  const result = run(directory, ['check', 'a.ts', '--typecheck', '--format', 'json', '--max-diagnostics', '1'])
  const { findings, omitted } = jsonResult(result)
  assert.equal(omitted, 1)
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ['TS5023', 'TS5023']
  )
  const doctor = run(directory, ['doctor', '--format', 'json'])
  assert.ok(
    jsonResult(doctor).findings.some(({ rule }) => rule === 'TS5023'),
    doctor.stdout
  )
})

test('direct checking catches errors with inherited noCheck and TypeScript 7.1 import attributes', (t) => {
  const directory = createProject(t)
  linkTypeScript(directory)
  write(directory, 'base.json', '{"compilerOptions":{"module":"nodenext","noCheck":true}}\n')
  write(directory, 'tsconfig.json', '{"extends":"./base.json","include":["src"]}\n')
  write(
    directory,
    'src/assets.d.ts',
    "declare module '*' with { type: 'text' } {\n  const text: string\n  export default text\n}\n"
  )
  write(
    directory,
    'src/index.ts',
    "import text from './notes.txt' with { type: 'text' }\nexport const size: number = text\n"
  )
  const result = run(directory, typecheckArgs)
  assert.equal(result.status, 1, result.stderr || result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule }) => [file, rule]),
    [['src/index.ts', 'TS2322']]
  )
  assert.equal(existsSync(join(directory, 'src/index.js')), false)
})

test('plain typecheck scripts skip the package manager and override inherited noCheck', (t) => {
  const directory = createProject(t, {
    packageJson: { devDependencies: { typescript: '*' }, scripts: { typecheck: 'tsc --noEmit --pretty false' } }
  })
  linkTypeScript(directory)
  write(directory, 'base.json', '{"compilerOptions":{"noCheck":true}}\n')
  write(directory, 'tsconfig.json', '{"extends":"./base.json","include":["src"]}\n')
  write(directory, 'src/index.ts', 'export const value: string = 1\n')
  const check = () => {
    const result = run(directory, typecheckArgs, { env: { PATH: directory } })
    assert.equal(result.status, 1, result.stdout)
    assert.equal(jsonResult(result).findings[0].rule, 'TS2322')
  }
  const advice = () => jsonResult(run(directory, ['doctor', '--format', 'json'])).notes.join('\n')
  check()
  assert.match(advice(), /npm run typecheck.*--noCheck false/)

  const manifest = JSON.parse(read(directory, 'package.json'))
  manifest.scripts.typecheck += ' --noCheck false'
  write(directory, 'package.json', JSON.stringify(manifest))
  check()
  assert.doesNotMatch(advice(), /noCheck/)
})

test('a plain compiler command with a pretypecheck hook still runs through the package manager', (t) => {
  const scripts = { pretypecheck: 'node generate.cjs', typecheck: 'tsc --noEmit' }
  const directory = createProject(t, { packageJson: { devDependencies: { typescript: '*' }, scripts } })
  linkTypeScript(directory)
  write(directory, 'tsconfig.json', '{"include":["src"]}\n')
  write(directory, 'src/index.ts', 'export const ready = true\n')
  write(directory, 'generate.cjs', "console.error('Generation failed')\nprocess.exitCode = 1\n")
  const result = run(directory, typecheckArgs)
  assert.equal(result.status, 2, result.stdout)
  assert.match(jsonResult(result).findings[0].message, /Generation failed/)
})

test('project references require a typecheck script only when the root has no inputs', (t) => {
  const scripts = { check: 'agent-lint check --typecheck' }
  const directory = createProject(t, { packageJson: { scripts } })
  linkTypeScript(directory)
  write(directory, 'src/App.tsx', 'export const message: string = 123\n')
  write(directory, 'tsconfig.app.json', '{"compilerOptions":{"composite":true},"include":["src"]}\n')
  write(directory, 'root.ts', 'export const value: number = false\n')
  write(directory, 'tsconfig.json', '{"files":["root.ts"],"references":[{"path":"./tsconfig.app.json"}]}\n')
  const mixed = run(directory, typecheckArgs)
  assert.equal(mixed.status, 1, mixed.stdout)
  assert.deepEqual(
    jsonResult(mixed).findings.map(({ file, rule }) => [file, rule]),
    [['root.ts', 'TS2322']]
  )

  write(
    directory,
    'tsconfig.json',
    '{ // Vite solution\n"files": [], "references": [{"path":"./tsconfig.app.json"}],\n}\n'
  )

  const empty = run(directory, typecheckArgs)
  assert.equal(empty.status, 2, empty.stdout)
  const [issue] = jsonResult(empty).findings
  assert.equal(issue.rule, 'typescript/project-references')
  assert.equal(issue.file, 'tsconfig.json')
  assert.match(issue.message, /typecheck script/)
  const doctor = run(directory, ['doctor', '--format', 'json'])
  assert.ok(
    jsonResult(doctor).findings.some((entry) => entry.rule === issue.rule),
    doctor.stdout
  )

  scripts.typecheck = 'node node_modules/typescript/bin/tsc --noEmit --pretty -p tsconfig.app.json'
  write(directory, 'package.json', JSON.stringify({ type: 'module', scripts }))
  const checked = run(directory, typecheckArgs)
  assert.equal(checked.status, 1, checked.stdout)
  const [error] = jsonResult(checked).findings
  assert.equal(error.file, 'src/App.tsx')
  assert.equal(error.rule, 'TS2322')
  assert.deepEqual([error.line, error.column], [1, 14])
  assert.equal(existsSync(join(directory, 'src/App.js')), false)
})

test('a typecheck script warning cannot take the last slot from a compiler error', (t) => {
  const directory = createProject(t, { packageJson: { scripts: { typecheck: 'node typecheck.cjs' } } })
  write(directory, 'src/index.ts', 'export const ready = true\n')
  write(
    directory,
    'typecheck.cjs',
    `console.log('tsconfig.json(1,1): warning TS5101: Deprecated option')
console.log('src/a.ts(1,1): warning TS1234: Warning')
console.log('src/b.ts(2,3): error TS2322: Type mismatch')
process.exitCode = 1\n`
  )
  const result = run(directory, [...typecheckArgs, '--max-diagnostics', '1'])
  assert.deepEqual(
    jsonResult(result).findings.map(({ rule }) => rule),
    ['TS2322']
  )
})

test('failed typecheck scripts without compiler diagnostics report one execution error', (t) => {
  const directory = createProject(t, { packageJson: { scripts: { typecheck: 'node typecheck.cjs' } } })
  write(directory, 'src/index.ts', 'export const ready = true\n')
  for (const [output, expected] of [
    ['', /without diagnostics/],
    ["console.log('Checking project')\nconsole.error('Build process unavailable')", /^Build process unavailable$/]
  ]) {
    write(directory, 'typecheck.cjs', `${output}\nprocess.exitCode = 2\n`)
    const result = run(directory, typecheckArgs)
    assert.equal(result.status, 2, result.stdout)
    const { findings } = jsonResult(result)
    assert.equal(findings.length, 1)
    assert.equal(findings[0].rule, 'typescript/execution')
    assert.equal(findings[0].file, 'package.json')
    assert.match(findings[0].message, expected)
  }
})

test('typecheck prefers the project script over a config and rejects recursion', (t) => {
  const clean = createProject(t)
  const scripts = { typecheck: `node "${join(clean, 'agent-lint/compiler.cjs')}"` }
  write(clean, 'package.json', JSON.stringify({ type: 'module', scripts }))
  write(clean, 'agent-lint/compiler.cjs', 'process.exitCode = 0\n')
  write(clean, 'src/index.ts', 'export const value = true\n')
  write(clean, 'tsconfig.json', '{}\n')
  const result = run(clean, typecheckArgs)
  assert.equal(result.status, 0, result.stderr || result.stdout)

  const recursive = createProject(t, {
    packageJson: { scripts: { typecheck: 'agent-lint check --typecheck' } }
  })
  write(recursive, 'src/index.ts', 'export const value = true\n')
  const failed = run(recursive, typecheckArgs)
  assert.equal(failed.status, 2)
  assert.match(jsonResult(failed).findings[0].rule, /recursive-script/)

  const indirect = createProject(t, {
    packageJson: { scripts: { check: 'agent-lint check --typecheck', typecheck: 'npm run check' } }
  })
  write(indirect, 'src/index.ts', 'export const value = true\n')
  const indirectFailure = run(indirect, typecheckArgs)
  assert.equal(indirectFailure.status, 2)
  assert.match(jsonResult(indirectFailure).findings[0].rule, /recursive-script/)
})

test('typecheck permits a lint step but detects npm hooks that call back into typechecking', (t) => {
  const scripts = { typecheck: 'npm run lint && tsc --noEmit', lint: 'agent-lint lint src' }
  const directory = createProject(t, { packageJson: { scripts } })
  write(directory, `node_modules/${PACKAGE_NAME}/index.js`, 'module.exports = {}\n')
  const doctor = () => run(directory, ['doctor', '--format', 'json'])
  const valid = doctor()
  assert.equal(valid.status, 0, valid.stdout)

  scripts.pretypecheck = 'npm run check'
  scripts.check = 'agent-lint check --typecheck'
  write(directory, 'package.json', JSON.stringify({ scripts }))
  const loop = doctor()
  assert.equal(loop.status, 1, loop.stdout)
  assert.equal(jsonResult(loop).findings[0].rule, 'typescript/recursive-script')
})

test('a wrapper cannot start the same project typecheck a second time', (t) => {
  const directory = createProject(t, { packageJson: { scripts: { typecheck: 'node wrapper.mjs' } } })
  write(directory, 'src/index.ts', 'export const value = true\n')
  write(
    directory,
    'wrapper.mjs',
    `import { writeFileSync } from 'node:fs'
writeFileSync('started', '', { flag: 'wx' })
process.argv.push('check', 'src', '--typecheck')
await import('${new URL('../dist/cli.js', import.meta.url)}')
`
  )
  const result = run(directory, typecheckArgs)
  assert.equal(result.status, 2, result.stdout)
  assert.match(jsonResult(result).findings[0].message, /recursive-script/)
})

test('direct typecheck uses the full jsconfig project even with a narrower lint path', (t) => {
  const directory = createProject(t)
  write(directory, 'jsconfig.json', '{"compilerOptions":{"checkJs":true,"noCheck":true},"include":["src"]}\n')
  write(
    directory,
    'src/index.js',
    'const source = { value: 1 }\n/** @type {{ value: string }} */\nexport const data = source\n'
  )
  write(directory, 'src/clean.js', 'export const clean = true\n')
  linkTypeScript(directory)
  const result = run(directory, ['check', 'src/clean.js', '--typecheck', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  const { findings } = jsonResult(result)
  assert.equal(findings.length, 1, result.stdout)
  const [sourceError] = findings
  assert.equal(sourceError.rule, 'TS2322')
  assert.equal(sourceError.file, 'src/index.js')
  assert.equal(sourceError.line, 3)
  assert.match(sourceError.message, /Type 'number' is not assignable to type 'string'/)

  write(directory, 'jsconfig.json', '{"include":["missing"]}\n')
  const noInputs = run(directory, typecheckArgs)
  assert.equal(noInputs.status, 1, noInputs.stdout)
  const [configError] = jsonResult(noInputs).findings
  assert.equal(configError.rule, 'TS18003')
  assert.equal(configError.file, 'jsconfig.json')
})

test('typecheck reports missing configuration and missing local TypeScript', (t) => {
  const directory = createProject(t)
  write(directory, 'src/index.ts', 'export const value = true\n')
  const configResult = run(directory, typecheckArgs)
  assert.equal(configResult.status, 2)
  assert.ok(jsonResult(configResult).findings.some((finding) => finding.rule === 'typescript/config-missing'))

  write(directory, 'tsconfig.json', '{"include":["src"]}\n')
  const compilerResult = run(directory, typecheckArgs)
  assert.equal(compilerResult.status, 2)
  assert.ok(jsonResult(compilerResult).findings.some((finding) => finding.rule === 'typescript/not-installed'))
})

test('deadcode reports unused files without treating native configs or CODEOWNERS as issues', (t) => {
  const directory = createProject(t, {
    packageJson: { knip: { entry: ['src/index.js'], project: ['**/*.{js,ts}'] } }
  })
  write(directory, 'src/index.js', "console.log('entry')\n")
  write(directory, '.github/CODEOWNERS', '* @example-owner\n')
  const clean = run(directory, ['deadcode', '--format', 'json'])
  assert.equal(clean.status, 0, clean.stderr || clean.stdout)

  write(directory, 'src/unused.js', 'export const unused = true\n')
  const result = run(directory, ['deadcode', '--format', 'json'])
  assert.equal(result.status, 1, result.stderr || result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule }) => [file, rule]),
    [['src/unused.js', 'knip/files']]
  )
  assert.equal(existsSync(join(directory, 'src/unused.js')), true)
})

test('deadcode reports duplicate exports together at the first declaration', (t) => {
  const directory = createProject(t, {
    packageJson: { knip: { entry: ['src/index.js'], project: ['src/**/*.js'] } }
  })
  write(directory, 'src/index.js', "import { value } from './used.js'\nconsole.log(value)\n")
  write(directory, 'src/used.js', 'export const value = 1\nexport default value\n')
  const result = run(directory, ['deadcode', '--format', 'json'])
  assert.equal(result.status, 1, result.stderr || result.stdout)
  const duplicates = jsonResult(result).findings.filter(({ rule }) => rule === 'knip/duplicates')
  assert.equal(duplicates.length, 1, result.stdout)
  assert.equal(duplicates[0].message, 'duplicates: value, default')
  assert.equal(duplicates[0].line, 1)
  assert.equal(duplicates[0].column, 14)
})

test('doctor verifies local resolution without prescribing scripts, config imports or repository policy', (t) => {
  const directory = createProject(t, {
    packageJson: {
      packageManager: undefined,
      devDependencies: { [PACKAGE_NAME]: 'catalog:' },
      scripts: { check: 'agent-lint check' }
    }
  })
  const doctor = () => run(directory, ['doctor', '--format', 'json'])
  const missing = doctor()
  assert.equal(missing.status, 1, missing.stdout)
  assert.deepEqual(
    jsonResult(missing).findings.map(({ rule }) => rule),
    ['doctor/dependency']
  )

  write(directory, `node_modules/${PACKAGE_NAME}/index.js`, 'module.exports = {}\n')
  write(directory, 'src/broken.ts', 'const = invalid\n')
  write(directory, 'CLAUDE.md', '@AGENTS.md\n')
  const before = snapshot(directory)
  const result = doctor()
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.deepEqual(jsonResult(result).notes, ['package manager: npm'])
  assert.deepEqual(snapshot(directory), before)
})

test('doctor reports an invalid package manifest as an execution failure', (t) => {
  const directory = temporaryDirectory(t)
  write(directory, 'package.json', 'null\n')
  const result = run(directory, ['doctor', '--format', 'json'])
  assert.equal(result.status, 2)
  assert.match(jsonResult(result).findings[0].message, /root value must be an object/)
})
