import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

import { createProject, jsonResult, read, run, snapshot, write } from './helpers.mjs'

test('check is clean and format defaults to check mode', (t) => {
  const directory = createProject(t)
  write(directory, 'src/good.ts', 'export const answer = 42\n')

  const clean = run(directory, ['check', 'src', '--format', 'json'])
  assert.equal(clean.status, 0, clean.stderr || clean.stdout)
  assert.equal(jsonResult(clean).total, 0)

  write(directory, 'src/bad.ts', 'export const message="hello";\n')
  const format = run(directory, ['format', 'src/bad.ts', '--format', 'json'])
  assert.equal(format.status, 1)
  assert.equal(jsonResult(format).findings[0].rule, 'format')
  assert.equal(read(directory, 'src/bad.ts'), 'export const message="hello";\n')
})

test('invalid path selections fail before either tool writes', (t) => {
  const directory = createProject(t)
  write(directory, 'src/main.ts', 'export let value=1;\n')
  write(directory, 'other.ts', 'export let other=2;\n')
  const before = snapshot(directory)

  for (const args of [
    ['check', 'src/missing.ts'],
    ['check', 'missing/**/*.ts'],
    ['fix', 'src', 'src/missing.ts'],
    ['fix', 'src/*.ts', 'missing/**/*.ts'],
    ['fix', 'src', '!src/main.ts'],
    ['format', '--write', '!missing.ts']
  ]) {
    const result = run(directory, [...args, '--format', 'json'])
    assert.equal(result.status, 2, result.stdout)
    assert.match(jsonResult(result).findings[0].message, /missing|exclusion/i)
    assert.deepEqual(snapshot(directory), before)
  }
})

test('lint and formatting share glob matches and respect ignored files and literal routes', (t) => {
  const directory = createProject(t)
  const file = 'src/(shop)/[id]/page.tsx'
  const source = 'export let value=1;\n'
  write(directory, 'src/.gitignore', 'cache/\n')
  for (const path of [file, 'src/cache/ignored.tsx', 'src/(shop)/i/page.tsx', 'src/other.js']) {
    write(directory, path, source)
  }
  const result = run(directory, ['check', 'src/**/*.{ts,tsx}', file, '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule }) => [file, rule]),
    [
      [file, 'format'],
      [file, 'eslint/prefer-const'],
      ['src/(shop)/i/page.tsx', 'format'],
      ['src/(shop)/i/page.tsx', 'eslint/prefer-const']
    ]
  )
  const fixed = run(directory, ['fix', 'src/(shop)/[id]/*.tsx'])
  assert.equal(fixed.status, 0, fixed.stdout)
  assert.equal(read(directory, file), 'export const value = 1\n')
  assert.equal(read(directory, 'src/(shop)/i/page.tsx'), source)
})

test('glob fixes respect directory ignores independently for lint and format', (t) => {
  const directory = createProject(t)
  const source = 'export let value=1;\n'
  write(directory, '.eslintignore', 'src/cache/\nsrc/legacy/\n')
  write(directory, '.prettierignore', 'src/cache/\n')
  for (const path of ['src/cache/data.ts', 'src/legacy/index.ts', 'src/main.ts']) write(directory, path, source)

  const result = run(directory, ['fix', 'src/**/*.ts'])
  assert.equal(result.status, 0, result.stdout)
  assert.equal(read(directory, 'src/cache/data.ts'), source)
  assert.equal(read(directory, 'src/legacy/index.ts'), 'export let value = 1\n')
  assert.equal(read(directory, 'src/main.ts'), 'export const value = 1\n')
})

test('format write and safe lint fixes modify files', (t) => {
  const directory = createProject(t)
  write(directory, 'src/format.ts', 'export const message="hello";\n')
  const formatted = run(directory, ['format', 'src/format.ts', '--write'])
  assert.equal(formatted.status, 0, formatted.stderr || formatted.stdout)
  assert.equal(read(directory, 'src/format.ts'), "export const message = 'hello'\n")

  write(directory, 'src/fix.ts', 'export let value = 1\n')
  const fixed = run(directory, ['lint', 'src/fix.ts', '--fix'])
  assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout)
  assert.equal(read(directory, 'src/fix.ts'), 'export const value = 1\n')
})

test('fix formats package.json in place and respects project line endings by file type', (t) => {
  const directory = createProject(t)
  const manifest = {
    private: true,
    name: 'fixture',
    type: 'module',
    scripts: { test: 'node --test', build: 'tsc' },
    dependencies: { zod: '4', chalk: '5' }
  }
  write(directory, '.editorconfig', 'root = true\n[*]\nend_of_line = crlf\n[*.ts]\nend_of_line = lf\n')
  write(directory, 'package.json', JSON.stringify(manifest))
  write(directory, 'src/app.ts', 'export const ready=true;\r\n')
  const files = ['package.json', 'src/app.ts']
  const fixed = run(directory, ['fix', ...files])
  assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout)
  assert.equal(read(directory, 'package.json'), JSON.stringify(manifest, null, 2).replaceAll('\n', '\r\n') + '\r\n')
  assert.equal(read(directory, 'src/app.ts'), 'export const ready = true\n')
  const check = run(directory, ['check', ...files])
  assert.equal(check.status, 0, check.stderr || check.stdout)
})

test('Svelte formatting stays opt-in and native formatting is idempotent', (t) => {
  const file = 'src/App.svelte'
  const source = '<script lang="ts">const answer:number=42;</script><p>{answer}</p>\n'
  for (const format of [{}, { svelte: false }]) {
    const directory = createProject(t, { oxfmt: { format } })
    write(directory, file, source)
    const result = run(directory, ['format', file, '--write'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(read(directory, file), source)
  }

  const directory = createProject(t, { oxfmt: { format: { svelte: true } } })
  write(directory, file, source)
  const check = run(directory, ['format', 'src', '--format', 'json'])
  assert.equal(check.status, 1, check.stdout)
  assert.equal(jsonResult(check).findings[0].file, file)
  const formatted = run(directory, ['format', file, '--write'])
  assert.equal(formatted.status, 0, formatted.stderr || formatted.stdout)
  assert.match(read(directory, file), /const answer: number = 42\n/)
  const clean = run(directory, ['format', file, '--check'])
  assert.equal(clean.status, 0, clean.stderr || clean.stdout)
})

test('unused directives warn and fixes preserve ESLint and active Oxlint suppressions', (t) => {
  const directory = createProject(t)
  const directive = '// oxlint-disable-next-line no-debugger\n'
  const source = `export const ready = true\n${directive}debugger\n`
  const legacy = "// eslint-disable-next-line no-console\nconsole.log('ready')\n"
  write(directory, 'src/index.ts', directive + source)
  write(directory, 'src/legacy.js', legacy)
  const lint = run(directory, ['lint', 'src', '--format', 'json'])
  assert.equal(lint.status, 0, lint.stdout)
  assert.deepEqual(
    jsonResult(lint).findings.map(({ file, rule, severity }) => [file, rule, severity]),
    [
      ['src/index.ts', 'oxlint/unused-disable', 'warning'],
      ['src/legacy.js', 'oxlint/unused-disable', 'warning']
    ]
  )

  const result = run(directory, ['lint', 'src', '--fix'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(read(directory, 'src/index.ts'), source)
  assert.equal(read(directory, 'src/legacy.js'), legacy)
})

test('only literal null comparisons are exempt from strict equality', (t) => {
  const directory = createProject(t)
  const source =
    [
      'export const present = (v: unknown) => v != null',
      'export const missing = (v: unknown) => v == null',
      'export const cleared = (v: unknown) => v === null',
      'export const loose = (v: unknown) => v == 0',
      'export const ambiguous = (v: unknown) => v != undefined'
    ].join('\n') + '\n'
  write(directory, 'src/check.ts', source)
  const result = run(directory, ['lint', '--fix', 'src', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ line, rule }) => [line, rule]),
    [
      [4, 'eslint/eqeqeq'],
      [5, 'eslint/eqeqeq']
    ]
  )
  assert.equal(read(directory, 'src/check.ts'), source)
})

test('fix preserves CommonJS built-in mocks that a node: prefix would bypass', (t) => {
  const directory = createProject(t)
  write(directory, 'mock.cjs', "require.cache.fs = { exports: { mocked: true } }\nconsole.log(require('fs').mocked)\n")
  const result = run(directory, ['fix', 'mock.cjs'])
  assert.equal(result.status, 0, result.stdout)
  assert.equal(execFileSync(process.execPath, ['mock.cjs'], { cwd: directory, encoding: 'utf8' }).trim(), 'true')
})

test('lint --fix and fix report ambiguous expressions without changing their meaning', (t) => {
  const directory = createProject(t)
  const source = "export const missing = (obj: object) => !'id' in obj\nexport const check = (x: number) => x === NaN\n"
  write(directory, 'src/index.ts', source)

  // Formatting can clarify the existing precedence. Negating the whole comparison would change it.
  const parenthesized = source.replace("!'id'", "(!'id')")
  for (const [args, allowed] of [
    [['lint', '--fix'], [source]],
    [['fix'], [source, parenthesized]]
  ]) {
    const result = run(directory, [...args, 'src', '--format', 'json'])
    assert.equal(result.status, 1, result.stderr || result.stdout)
    assert.deepEqual(
      jsonResult(result).findings.map(({ rule }) => rule),
      ['eslint/no-unsafe-negation', 'eslint/use-isnan']
    )

    const output = read(directory, 'src/index.ts')
    assert.ok(allowed.includes(output), output)
  }
})

test('fix preserves side-effect import order and is idempotent', (t) => {
  const directory = createProject(t)
  write(directory, 'src/z-polyfill.js', "console.log('polyfill')\n")
  write(directory, 'src/a-bootstrap.js', "console.log('bootstrap')\n")
  write(directory, 'src/index.ts', 'import "./z-polyfill.js";\nimport "./a-bootstrap.js";\nexport let ready=true;\n')

  const first = run(directory, ['fix', 'src'])
  assert.equal(first.status, 0, first.stderr || first.stdout)
  assert.equal(
    read(directory, 'src/index.ts'),
    "import './z-polyfill.js'\nimport './a-bootstrap.js'\nexport const ready = true\n"
  )
  const afterFirst = snapshot(directory)
  const second = run(directory, ['fix', 'src'])
  assert.equal(second.status, 0, second.stderr || second.stdout)
  assert.deepEqual(snapshot(directory), afterFirst)
})

test('fix preserves module initialization order unless import sorting is requested', (t) => {
  const entry =
    "import { configured } from './configure.js'\nimport { ready } from './boot.js'\nconsole.log(configured, ready)\n"
  for (const sortImports of [undefined, true]) {
    const cwd = createProject(t, { oxfmt: { format: { sortImports } } })
    write(cwd, 'src/configure.js', 'globalThis.session = { ready: true }\nexport const configured = true\n')
    write(cwd, 'src/boot.js', 'export const ready = globalThis.session.ready\n')
    write(cwd, 'src/start.js', entry)
    const fixed = run(cwd, ['fix', 'src'])
    assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout)
    if (!sortImports) {
      assert.equal(read(cwd, 'src/start.js'), entry)
      assert.equal(execFileSync(process.execPath, ['src/start.js'], { cwd, encoding: 'utf8' }).trim(), 'true true')
    } else {
      assert.match(read(cwd, 'src/start.js'), /^import \{ ready \}/)
    }
  }
})

test('Tailwind sorting requires opt-in and leaves order-sensitive function arguments alone', (t) => {
  const source =
    "import { twMerge } from 'tailwind-merge'\nexport const style = twMerge('flex block')\nexport const el = <div className='flex block' />\n"
  for (const tailwind of [undefined, true]) {
    const directory = createProject(t, {
      oxfmt: { tailwind },
      packageJson: { devDependencies: { tailwindcss: '4.3.3' } }
    })
    write(directory, 'src/style.tsx', source)
    const result = run(directory, ['fix', 'src/style.tsx'])
    assert.equal(result.status, 0, result.stdout)
    assert.equal(
      read(directory, 'src/style.tsx'),
      tailwind ? source.replace("className='flex block'", "className='block flex'") : source
    )
  }
})

test('fix skips generated outputs, checks nested source and honors explicit re-inclusion', (t) => {
  const ignores = ['!coverage/**']
  const directory = createProject(t, { oxlint: { ignores }, oxfmt: { ignores } })
  const generated = [
    'src/client.generated.ts',
    'src/routes.gen.ts',
    'src/generated/schema.ts',
    'src/__generated__/queries.ts',
    'apps/web/next-env.d.ts',
    'output/page.ts',
    'apps/web/build/app.ts',
    'packages/lib/dist/index.ts',
    ...['.next', '.nuxt', '.svelte-kit', '.astro', '.react-router', '.vercel', '.netlify', '.wrangler'].map(
      (dir) => `apps/web/${dir}/server.ts`
    ),
    ...['.turbo', '.nx', '.vite', '.parcel-cache', 'playwright-report', 'test-results'].map(
      (dir) => `packages/lib/${dir}/data.js`
    )
  ]
  const checked = ['src/output/renderer.ts', 'scripts/build/job.ts', 'src/coverage/index.ts', 'coverage/model.ts']
  const source = 'export let value=1;\n'
  for (const file of [...generated, ...checked]) write(directory, file, source)

  const result = run(directory, ['fix', ...checked, ...generated])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  for (const file of checked) assert.equal(read(directory, file), 'export const value = 1\n', file)
  for (const file of generated) assert.equal(read(directory, file), source, file)
})

test('truncated results include distinct rules and share space across files', (t) => {
  const directory = createProject(t)
  write(directory, 'src/a.ts', 'debugger\n'.repeat(100) + 'const unused = 1\n')
  write(directory, 'src/b.ts', 'debugger\n'.repeat(100))
  write(directory, 'src/z.ts', 'debugger\n')
  const result = run(directory, ['lint', 'src', '--format', 'json', '--max-diagnostics', '6'])
  const output = jsonResult(result)
  assert.equal(result.status, 1)
  assert.equal(output.omitted, 196)
  assert.equal(output.total, 202)
  assert.match(output.rerun, /--no-diagnostic-limit$/)
  assert.deepEqual(
    output.findings.map(({ file, line }) => [file, line]),
    [
      ['src/a.ts', 1],
      ['src/a.ts', 2],
      ['src/a.ts', 101],
      ['src/b.ts', 1],
      ['src/b.ts', 2],
      ['src/z.ts', 1]
    ]
  )
  const unlimited = jsonResult(run(directory, output.rerun.split(' ').slice(1)))
  assert.equal(unlimited.findings.length, 202)
  assert.equal(unlimited.omitted, 0)
})

test('agent output groups repeated messages without losing distinct names, locations or help', (t) => {
  const directory = createProject(t)
  write(directory, 'src/a.ts', "debugger\ndebugger\nconst one = 1\nconst two = 2\nimport { x } from 'lib'\n")
  const agent = run(directory, ['lint', 'src', '--format', 'agent'])
  assert.equal(agent.status, 1, agent.stdout)
  assert.match(agent.stdout, /src\/a\.ts \[eslint\/no-debugger\]\n  1:1, 2:1 /)
  assert.match(agent.stdout, /3:7 Unused variable 'one'/)
  assert.match(agent.stdout, /4:7 Unused variable 'two'/)
  assert.match(agent.stdout, /5:10 Unused import 'x'. Consider removing this import/)
  assert.equal(agent.stdout.split("Unused variables should start with a '_'").length, 2)
  const help = 'Consider removing this declaration.'
  assert.equal(agent.stdout.split(help).length, 2)

  const json = jsonResult(run(directory, ['lint', 'src', '--format', 'json']))
  assert.equal(json.findings.length, 5)
  assert.ok(json.findings.slice(2, 4).every((f) => f.message.includes(help) && !('help' in f)))
  assert.match(json.findings[4].message, /Identifier 'x' is imported but never used/)
  const human = run(directory, ['lint', 'src', '--format', 'human'])
  assert.match(human.stdout, /src\/a\.ts:2:1 \[eslint\/no-debugger\]/)
  assert.equal(human.stdout.split(help).length, 3)
})

test('parse failures are findings and usage failures exit 2', (t) => {
  const directory = createProject(t)
  write(directory, 'src/parse.ts', 'const = broken\n')
  const parse = run(directory, ['lint', 'src/parse.ts', '--format', 'json'])
  assert.equal(parse.status, 1)
  assert.equal(jsonResult(parse).total, 1)

  const usage = run(directory, ['check', 'src', '--changed'])
  assert.equal(usage.status, 2)
  assert.match(usage.stdout, /Paths cannot be combined/)
  for (const args of [
    ['check', '--format', 'json', 'src', '--changed'],
    ['fix', '--bad-flag', '--format=json']
  ]) {
    const result = run(directory, args)
    assert.equal(result.status, 2)
    assert.equal(jsonResult(result).findings[0].rule, 'agent-lint/usage')
  }

  for (const args of [
    ['fix', '--since', ''],
    ['deadcode', 'src'],
    ['doctor', 'src'],
    ['init', 'src']
  ]) {
    const invalid = run(directory, args)
    assert.equal(invalid.status, 2, invalid.stdout)
  }
})

test('warnings stay visible and follow native Oxlint thresholds', (t) => {
  const rules = { 'no-debugger': 'warn' }
  const directory = createProject(t, { oxlint: { rules } })
  write(directory, 'a.ts', 'debugger\n')
  const result = run(directory, ['check', 'a.ts', '--format', 'agent'])
  assert.equal(result.status, 0, result.stdout)
  assert.match(result.stdout, /warning \[eslint\/no-debugger\]/)

  for (const [options, status] of [
    [{ maxWarnings: 1 }, 0],
    [{ maxWarnings: 0 }, 1],
    [{ denyWarnings: true }, 1]
  ]) {
    write(directory, 'oxlint.config.ts', 'export default ' + JSON.stringify({ options, rules }))
    const lint = run(directory, ['lint', 'a.ts', '--format', 'json'])
    assert.equal(lint.status, status, lint.stdout)
    assert.equal(jsonResult(lint).findings[0].severity, 'warning')
  }
})

test('config logs neither hide Oxlint warnings nor appear as formatting findings', (t) => {
  const directory = createProject(t)
  write(
    directory,
    'oxlint.config.ts',
    "console.log({ loading: 'lint' })\nexport default { rules: { 'no-debugger': 'warn' } }\n"
  )
  write(
    directory,
    'oxfmt.config.ts',
    "console.log('Loading formatter')\nconsole.log(process.cwd())\nexport default { semi: false }\n"
  )
  write(directory, 'src/index.js', 'debugger;\ndebugger;\n')
  const result = run(directory, ['check', 'src', '--format', 'json'])
  assert.equal(result.status, 1, result.stderr || result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule, severity }) => [file, rule, severity]),
    [
      ['src/index.js', 'eslint/no-debugger', 'warning'],
      ['src/index.js', 'format', 'error'],
      ['src/index.js', 'eslint/no-debugger', 'warning']
    ]
  )
  const limited = run(directory, ['check', 'src', '--format', 'json', '--max-diagnostics', '1'])
  assert.equal(jsonResult(limited).findings[0].rule, 'format')
})

test('doctor and check locate invalid configs without dumping runtime stacks', (t) => {
  const directory = createProject(t)
  write(directory, 'src/index.ts', 'export const ok = true\n')
  write(
    directory,
    'oxlint.config.ts',
    "console.warn('Loading Oxlint')\nexport default { rules: { 'no-such-rule': 'error' } }\n"
  )
  write(
    directory,
    'oxfmt.config.ts',
    "console.log('Loading Oxfmt')\nawait import('./missing-config.mjs')\nexport default {}\n"
  )
  for (const args of [['doctor'], ['check', 'src']]) {
    const result = run(directory, [...args, '--max-diagnostics', '1', '--format', 'json'], { env: { PATH: directory } })
    assert.equal(result.status, args[0] === 'doctor' ? 1 : 2, result.stdout)
    const { findings } = jsonResult(result)
    if (args[0] === 'doctor') {
      assert.ok(findings.some(({ rule }) => rule === 'doctor/package-manager'))
      assert.ok(findings.some(({ rule }) => rule === 'doctor/dependency'))
    }
    assert.ok(findings.every((finding) => !('blocking' in finding)))
    const messages = Object.fromEntries(findings.map(({ file, message }) => [file, message]))
    assert.match(messages['oxlint.config.ts'], /no-such-rule/)
    assert.match(messages['oxfmt.config.ts'], /missing-config/)
    assert.ok(!findings.some(({ rule }) => rule === 'format'))
    for (const message of Object.values(messages)) {
      assert.ok(!message.includes('\u001b'))
      assert.doesNotMatch(message, /node:internal/)
    }
  }
})

test('check attributes malformed nested JSONC to the failing configs', (t) => {
  const directory = createProject(t)
  write(directory, 'src/index.js', 'export const ok = true\n')
  write(directory, 'src/.oxlintrc.jsonc', '{"rules":\n')
  write(directory, 'src/.oxfmtrc.jsonc', '{"printWidth":\n')
  const result = run(directory, ['check', 'src/index.js', '--format', 'json'])
  assert.equal(result.status, 2, result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file }) => file),
    ['src/.oxfmtrc.jsonc', 'src/.oxlintrc.jsonc']
  )
})

test('paths beginning with a dash remain filenames through check and fix', (t) => {
  const directory = createProject(t)
  write(directory, '-input.ts', 'export const value=1;\n')
  const check = run(directory, ['check', '--format', 'json', '--', '-input.ts'])
  assert.equal(check.status, 1, check.stdout)
  assert.equal(jsonResult(check).findings[0].rule, 'format')
  const fixed = run(directory, ['fix', '--', '-input.ts'])
  assert.equal(fixed.status, 0, fixed.stdout)
  assert.equal(read(directory, '-input.ts'), 'export const value = 1\n')
})

test('truncated diagnostics put the unlimited rerun flag before the path separator', (t) => {
  const directory = createProject(t)
  write(directory, '-input.ts', 'debugger\ndebugger\n')
  const result = run(directory, ['lint', '--max-diagnostics', '1', '--format', 'json', '--', '-input.ts'])
  const rerun = jsonResult(result).rerun
  assert.match(rerun, /--no-diagnostic-limit -- -input\.ts$/)
  const unlimited = run(directory, rerun.split(' ').slice(1))
  assert.equal(unlimited.status, 1, unlimited.stdout)
  assert.equal(jsonResult(unlimited).total, 2)
  assert.equal(jsonResult(unlimited).omitted, 0)
})

test('format reports filenames that resemble progress output verbatim', (t) => {
  const directory = createProject(t)
  const files = ['  leading.ts', 'Checking code.ts', 'Finished in time.ts', 'Found it.ts', 'two files checked.ts']
  for (const file of files) write(directory, file, 'export const value=1;\n')
  const result = run(directory, ['format', '--format', 'json', ...files])
  assert.equal(result.status, 1, result.stderr || result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file }) => file),
    files
  )
})

test('formatter failures remain visible alongside files needing formatting', (t) => {
  const directory = createProject(t)
  write(directory, 'src/style.ts', 'export const value="hello";\n')
  write(directory, 'src/broken.ts', 'const = broken\n')
  const result = run(directory, ['format', 'src', '--format', 'json'])
  assert.equal(result.status, 2, result.stdout)
  const findings = jsonResult(result).findings
  assert.ok(findings.some((finding) => finding.rule === 'format' && finding.file === 'src/style.ts'))
  assert.ok(findings.some((finding) => finding.rule === 'oxfmt/execution' && finding.message.includes('src/broken.ts')))
})

test('Promise executors cannot silently discard returned values', (t) => {
  const directory = createProject(t)
  write(directory, 'src/promise.ts', 'export const value = new Promise(() => { return 42 })\n')
  const result = run(directory, ['lint', 'src/promise.ts', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  assert.ok(jsonResult(result).findings.some((finding) => finding.rule === 'eslint/no-promise-executor-return'))
  write(directory, 'src/promise.ts', 'export const value = new Promise((resolve) => { resolve(42) })\n')
  const valid = run(directory, ['lint', 'src/promise.ts', '--format', 'json'])
  assert.equal(valid.status, 0, valid.stdout)
})

test('GitHub annotations are automatic, escaped, and explicitly overridable', (t) => {
  const directory = createProject(t)
  write(directory, 'src/comma,name.ts', 'debugger\ndebugger\n')

  const automatic = run(directory, ['lint', 'src/comma,name.ts'], { env: { GITHUB_ACTIONS: 'true' } })
  assert.equal(automatic.status, 1)
  assert.match(automatic.stdout, /^::error file=src\/comma%2Cname\.ts,/)
  assert.match(automatic.stdout, /::error file=src\/comma%2Cname\.ts,line=2,.*Remove the debugger statement/)

  const explicit = run(directory, ['lint', 'src/comma,name.ts', '--format', 'agent'], {
    env: { GITHUB_ACTIONS: 'true' }
  })
  assert.equal(explicit.status, 1)
  assert.doesNotMatch(explicit.stdout, /^::error /)
  assert.match(explicit.stdout, /^src\/comma,name\.ts \[eslint\/no-debugger\]\n  1:1, 2:1 /)
})

test('consumer-installed tools cannot override the package engines', (t) => {
  const directory = createProject(t)
  write(directory, 'src/index.ts', 'export const value = true\n')
  write(
    directory,
    'node_modules/oxlint/package.json',
    '{"name":"oxlint","version":"0.0.0","exports":{"./package.json":"./package.json"}}\n'
  )
  write(directory, 'node_modules/oxlint/bin/oxlint', 'process.exit(99)\n')
  const result = run(directory, ['lint', 'src/index.ts', '--format', 'json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('unused bindings are reported in JavaScript and TypeScript unless prefixed with an underscore', (t) => {
  const directory = createProject(t)
  const source = 'const _ignored = 1\nconst unused = 2\n'
  write(directory, 'src/main.js', source)
  write(directory, 'src/module.ts', source)
  const result = run(directory, ['lint', 'src', '--format', 'json'])
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, line, rule }) => [file, line, rule]),
    [
      ['src/main.js', 2, 'eslint/no-unused-vars'],
      ['src/module.ts', 2, 'eslint/no-unused-vars']
    ]
  )
})

test('undeclared names are errors in JavaScript and JSX while TypeScript handles its own globals', (t) => {
  const directory = createProject(t, { oxlint: { environment: 'browser', framework: 'react' } })
  write(directory, 'src/main.js', 'export const title = document.title + suffix\n')
  write(directory, 'src/view.jsx', 'export const View = () => <p>{missing}</p>\n')
  write(directory, 'src/view.tsx', 'export const TypedView = () => <p>{ambient}</p>\n')
  write(directory, 'tools.config.js', 'export default process.env\n')

  const result = run(directory, ['lint', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule }) => [file, rule]),
    [
      ['src/main.js', 'eslint/no-undef'],
      ['src/view.jsx', 'eslint/no-undef']
    ]
  )
})

test('only configured test globals are available and only in tests', (t) => {
  for (const [testRunner, missing] of [
    ['jest', [2]],
    ['vitest', [1]],
    ['both', []],
    ['none', [1, 2]]
  ]) {
    const directory = createProject(t, { oxlint: { testRunner } })
    write(directory, 'src/main.js', 'export const leaked = test\n')
    write(directory, 'src/main.test.js', 'jest.fn()\nvi.fn()\n')
    const result = run(directory, ['lint', 'src', '--format', 'json'])
    assert.deepEqual(
      jsonResult(result).findings.map(({ file, line, rule }) => [file, line, rule]),
      [['src/main.js', 1, 'eslint/no-undef'], ...missing.map((line) => ['src/main.test.js', line, 'eslint/no-undef'])],
      result.stdout
    )
  }
})

test('React hook checks cover ordinary TypeScript and respect consumer overrides', (t) => {
  const directory = createProject(t, { oxlint: { framework: 'react' } })
  const conditionalHook =
    'export function useValue(enabled: boolean) {\n  if (enabled) return useState(0)\n  return null\n}\n'
  write(directory, 'src/hooks.ts', conditionalHook)
  const invalid = run(directory, ['lint', 'src/hooks.ts', '--format', 'json'])
  assert.ok(
    jsonResult(invalid).findings.some((finding) => finding.rule === 'react-hooks/rules-of-hooks'),
    invalid.stdout
  )

  write(directory, 'src/hooks.ts', 'export function useValue() {\n  return useState(0)\n}\n')
  const valid = run(directory, ['lint', 'src/hooks.ts', '--format', 'json'])
  assert.equal(valid.status, 0, valid.stdout)

  const customized = createProject(t, { oxlint: { framework: 'react', rules: { 'react/rules-of-hooks': 'off' } } })
  write(customized, 'src/hooks.tsx', conditionalHook)
  const overridden = run(customized, ['lint', 'src/hooks.tsx', '--format', 'json'])
  assert.equal(overridden.status, 0, overridden.stdout)
})

test('repository import restrictions retain actionable repair messages', (t) => {
  const message = 'Use node:fs/promises for asynchronous filesystem access.'
  const directory = createProject(t, {
    oxlint: { rules: { 'no-restricted-imports': ['error', { paths: [{ name: 'node:fs', message }] }] } }
  })
  write(directory, 'src/files.ts', "export { readFileSync } from 'node:fs'\n")
  const result = run(directory, ['lint', 'src/files.ts', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  const finding = jsonResult(result).findings.find((entry) => entry.rule === 'eslint/no-restricted-imports')
  assert.ok(finding, result.stdout)
  assert.ok(finding.message.includes(message), result.stdout)
  const agent = run(directory, ['lint', 'src/files.ts', '--format', 'agent'])
  assert.ok(agent.stdout.includes(message), agent.stdout)
  assert.equal(agent.stdout.trim().split('\n').length, 1)
})

test('non-null assertions are restricted in production and allowed in tests', (t) => {
  const directory = createProject(t, { oxlint: { testRunner: 'jest' } })
  const source = 'export function length(value: string | undefined) {\n  return value!.length\n}\n'
  write(directory, 'src/assertion.ts', source)
  write(directory, 'tests/assertion.test.ts', source)
  const result = run(directory, ['lint', 'src', 'tests', '--format', 'json'])
  assert.equal(result.status, 1, result.stdout)
  assert.deepEqual(
    jsonResult(result).findings.map(({ file, rule }) => [file, rule]),
    [['src/assertion.ts', 'typescript/no-non-null-assertion']]
  )
})

test('fix reports focused and commented-out tests without changing which tests run', (t) => {
  const source = "// test('later', () => {})\ntest.only('focused', () => {})\n"
  for (const testRunner of ['jest', 'vitest']) {
    const directory = createProject(t, { oxlint: { testRunner } })
    write(directory, 'src/example.test.ts', source)
    const result = run(directory, ['fix', 'src', '--format', 'json'])
    assert.equal(result.status, 1, result.stdout)
    assert.deepEqual(
      jsonResult(result).findings.map(({ rule }) => rule),
      [`${testRunner}/no-commented-out-tests`, `${testRunner}/no-focused-tests`]
    )
    assert.equal(read(directory, 'src/example.test.ts'), source)
  }
})
