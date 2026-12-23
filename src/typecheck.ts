import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import type { CommandResult, Finding, RunResult } from './cli-types.js'
import { runProcess } from './process.js'
import type { PackageJson, PackageManager } from './project.js'
import { detectPackageManager, readPackageJson } from './project.js'

const TYPESCRIPT_DIAGNOSTIC = /^(?:(.+)\((\d+),(\d+)\):\s+)?(error|warning)\s+(TS\d+):\s+(.+)$/
const PRETTY_DIAGNOSTIC = /^(.+):(\d+):(\d+) - (error|warning)\s+(TS\d+):\s+(.+)$/

function typecheckFailure(cwd: string, rule: string, message: string, file = 'package.json'): CommandResult {
  return {
    exitCode: 2,
    findings: [
      {
        blocking: true,
        column: 1,
        file: join(cwd, file),
        line: 1,
        message,
        rule,
        severity: 'error',
        tool: 'typescript'
      }
    ]
  }
}

function parseOutput(result: RunResult, cwd: string, config = 'tsconfig.json'): CommandResult {
  if (result.exitCode === 0) return { exitCode: 0, findings: [] }

  const lines = stripVTControlCharacters(`${result.stderr}\n\n${result.stdout}`).split(/\r?\n/)
  const findings: Finding[] = []
  let current: Finding | undefined
  for (const raw of lines) {
    const line = raw.trim()
    const match = TYPESCRIPT_DIAGNOSTIC.exec(line) ?? PRETTY_DIAGNOSTIC.exec(line)
    if (!match) {
      if (current && line && /^\s/.test(raw)) current.message += ` ${line}`
      else current = undefined
      continue
    }

    const file = match[1] ?? config
    const configError =
      match[4] === 'error' && (!match[1] || /(?:^|[/\\])(?:ts|js)config(?:\.[^/\\]+)?\.json$/i.test(file))
    current = {
      ...(configError ? { blocking: true } : {}),
      column: Number(match[3] ?? 1),
      file: isAbsolute(file) ? file : join(cwd, file),
      line: Number(match[2] ?? 1),
      message: match[6] ?? line,
      rule: match[5] ?? 'typescript',
      severity: match[4] === 'warning' ? 'warning' : 'error',
      tool: 'typescript'
    }
    findings.push(current)
  }

  if (result.error || findings.length === 0) {
    const reason = lines
      .map((line) => line.trim())
      .find((line) => line && !/^(?:\$ |> |\[?ELIFECYCLE\b|npm (?:error|warn) )/.test(line))
    return typecheckFailure(
      cwd,
      'typescript/execution',
      result.error?.message ?? reason ?? `Typecheck exited with code ${result.exitCode} without diagnostics`
    )
  }
  return { exitCode: 1, findings }
}

type Compiler = { binary: string; supportsNoCheck: boolean }

function resolveTypeScript(cwd: string, forScript: boolean): Compiler | undefined {
  try {
    const require = createRequire(join(cwd, 'package.json'))
    // TypeScript 7 exports its manifest but hides the compiler subpath.
    const manifest = require.resolve('typescript/package.json')
    const { name, version } = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string; version: string }
    const [major = 0, minor = 0] = version.split('.').map(Number)
    const supportsNoCheck = major > 5 || (major === 5 && minor >= 6)
    // Leave older compilers and replacement packages to the project's own script.
    if (forScript && (name !== 'typescript' || !supportsNoCheck)) return
    const binary = join(dirname(manifest), 'bin/tsc')
    return statSync(binary).isFile() ? { binary, supportsNoCheck } : undefined
  } catch {
    return undefined
  }
}

function recursiveTypecheck(
  scripts: Record<string, string>,
  manager: string,
  name = 'typecheck',
  active = new Set<string>()
): boolean {
  if (active.has(name)) return true
  if (!scripts[name]) return false

  const steps = manager === 'npm' ? [`pre${name}`, name, `post${name}`] : [name]
  const next = new Set(active).add(name)
  for (const step of steps) {
    const script = scripts[step]
    if (!script) continue
    // Lint-only steps are safe, including when run from a typecheck hook.
    if (/\bagent-lint(?:\.cmd|[/\\]dist[/\\]cli\.js|@[\w.-]+)?["']?\s+check\b[^;&|]*\s--typecheck\b/.test(script))
      return true
    const matcher = /\b(bun|npm|pnpm|yarn)\s+(?:run(?:-script)?\s+)?([\w:-]+)/g
    for (const [, runner, reference] of script.matchAll(matcher)) {
      if (runner && reference && recursiveTypecheck(scripts, runner, reference, next)) return true
    }
  }
  return false
}

export async function prepareTypecheck(
  cwd: string,
  packageJson: PackageJson,
  doctor?: { manager: PackageManager; notes: string[] }
): Promise<CommandResult | { manager: PackageManager } | (Compiler & { config: string })> {
  const { scripts } = packageJson
  const config = ['tsconfig.json', 'jsconfig.json'].find((name) => existsSync(join(cwd, name)))
  let manager: PackageManager | undefined
  if (scripts?.typecheck) {
    manager = doctor?.manager ?? detectPackageManager(cwd, packageJson)
    if ((!doctor && process.env.AGENT_LINT_TYPECHECK_CWD === cwd) || recursiveTypecheck(scripts, manager)) {
      return typecheckFailure(
        cwd,
        'typescript/recursive-script',
        'The typecheck script would recurse directly or through another package script'
      )
    }
    // Only bypass the package manager for plain root checks, including doctor's suggested fix.
    if (
      !/^tsc --noEmit(?: --pretty false)?(?: --noCheck false)?$/.test(scripts.typecheck.trim()) ||
      scripts.pretypecheck ||
      scripts.posttypecheck ||
      config !== 'tsconfig.json' ||
      !(packageJson.dependencies?.typescript || packageJson.devDependencies?.typescript)
    )
      return { manager }
  }

  if (!config) {
    return typecheckFailure(
      cwd,
      'typescript/config-missing',
      'No typecheck script, tsconfig.json, or jsconfig.json was found'
    )
  }

  const compiler = resolveTypeScript(cwd, Boolean(manager))
  if (!compiler) {
    if (manager) return { manager }
    return typecheckFailure(cwd, 'typescript/not-installed', 'TypeScript is not installed in this repository', config)
  }

  // Resolve JSONC and inherited options with the project's compiler, off the normal check path.
  if (doctor || readFileSync(join(cwd, config), 'utf8').includes('references')) {
    const result = await runProcess(
      process.execPath,
      [compiler.binary, '--showConfig', '--pretty', 'false', '-p', config],
      cwd
    )
    if (result.exitCode !== 0) return parseOutput(result, cwd, config)
    const { references, files, compilerOptions } = JSON.parse(result.stdout) as {
      references?: unknown[]
      files?: string[]
      compilerOptions?: { noCheck?: boolean }
    }
    if (doctor && manager && compilerOptions?.noCheck && !scripts?.typecheck?.includes('--noCheck')) {
      doctor.notes.push(
        `advice: ${manager} run typecheck skips type errors because noCheck is enabled. Append --noCheck false to the script or use agent-lint check --typecheck.`
      )
    }
    if (references?.length && !files?.length) {
      return typecheckFailure(
        cwd,
        'typescript/project-references',
        `${config} references other projects but has no input files. Use a typecheck script that checks the referenced projects.`,
        config
      )
    }
  }
  return { ...compiler, config }
}

export async function runTypecheck(cwd: string): Promise<CommandResult> {
  const prepared = await prepareTypecheck(cwd, readPackageJson(cwd))
  if ('findings' in prepared) return prepared
  if ('manager' in prepared) {
    // Wrappers and forwarded flags can re-enter the CLI without appearing in package.json.
    const result = await runProcess(prepared.manager, ['run', 'typecheck'], cwd, { AGENT_LINT_TYPECHECK_CWD: cwd })
    return parseOutput(result, cwd)
  }
  const { binary, config, supportsNoCheck } = prepared
  const args = [binary, '--noEmit', '--pretty', 'false', '-p', config]
  if (supportsNoCheck) args.push('--noCheck', 'false')
  return parseOutput(await runProcess(process.execPath, args, cwd), cwd, config)
}
