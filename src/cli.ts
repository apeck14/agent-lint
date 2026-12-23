#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parseArgs } from 'node:util'

import type { CommandResult, Finding, SharedOptions } from './cli-types.js'
import { runDoctor } from './doctor.js'
import { changedFiles } from './git-files.js'
import { initialize } from './init.js'
import { writeResult } from './output.js'
import { PACKAGE_VERSION } from './package-metadata.js'
import { runNodePackageBin } from './process.js'
import { mergeResults, parseKnip, parseOxfmt, parseOxlint } from './tool-results.js'
import { runTypecheck } from './typecheck.js'

const DEFAULT_DIAGNOSTIC_LIMIT = 50
const SHARED_FLAGS = new Set(['format', 'max-diagnostics', 'no-diagnostic-limit', 'help'])
const COMMAND_FLAGS: Record<string, Set<string>> = {
  check: new Set(['changed', 'since', 'typecheck']),
  deadcode: new Set(['production']),
  doctor: new Set(),
  fix: new Set(['changed', 'since']),
  format: new Set(['check', 'write']),
  init: new Set(['dry-run']),
  lint: new Set(['fix'])
}

const HELP = `agent-lint ${PACKAGE_VERSION}

Usage:
  agent-lint check [paths] [--changed | --since <ref>] [--typecheck]
  agent-lint fix [paths] [--changed | --since <ref>]
  agent-lint lint [paths] [--fix]
  agent-lint format [paths] [--check | --write]
  agent-lint deadcode [--production]
  agent-lint init [--dry-run]
  agent-lint doctor

Paths: files, directories, or positive file globs (e.g. "src/**/*.ts"). No ! exclusions.

Output:
  --format agent|human|json
  --max-diagnostics <number>       Default: ${DEFAULT_DIAGNOSTIC_LIMIT}. Setup failures are always shown.
  --no-diagnostic-limit
`

interface CliOptions {
  changed: boolean
  command: string
  dryRun: boolean
  fix: boolean
  help: boolean
  paths: string[]
  production: boolean
  shared: SharedOptions
  since?: string
  typecheck: boolean
  write: boolean
}

function parseCli(argv: string[]): CliOptions | 'help' | 'version' {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') return 'help'
  if (argv[0] === '--version' || argv[0] === '-V') return 'version'
  const command = argv[0] ?? ''
  if (!Object.hasOwn(COMMAND_FLAGS, command)) throw new Error(`Unknown command: ${command || '(missing)'}`)
  const parsed = parseArgs({
    allowPositionals: true,
    args: argv.slice(1),
    options: {
      changed: { type: 'boolean' },
      check: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      fix: { type: 'boolean' },
      format: { type: 'string' },
      help: { short: 'h', type: 'boolean' },
      'max-diagnostics': { type: 'string' },
      'no-diagnostic-limit': { type: 'boolean' },
      production: { type: 'boolean' },
      since: { type: 'string' },
      typecheck: { type: 'boolean' },
      write: { type: 'boolean' }
    },
    strict: true
  })

  for (const flag of Object.keys(parsed.values)) {
    if (!SHARED_FLAGS.has(flag) && !COMMAND_FLAGS[command]?.has(flag)) {
      throw new Error(`--${flag} is not valid for ${command}`)
    }
  }

  const changed = parsed.values.changed ?? false
  const since = parsed.values.since
  if (since !== undefined && since.trim() === '') throw new Error('--since requires a non-empty Git ref')
  if (['deadcode', 'doctor', 'init'].includes(command) && parsed.positionals.length > 0)
    throw new Error(`${command} does not accept paths`)
  if (changed && since) throw new Error('--changed and --since are mutually exclusive')
  if ((changed || since) && parsed.positionals.length > 0)
    throw new Error('Paths cannot be combined with --changed or --since')
  if (command === 'format' && parsed.values.check && parsed.values.write)
    throw new Error('--check and --write are mutually exclusive')

  const maxDiagnostics = Number(parsed.values['max-diagnostics'] ?? DEFAULT_DIAGNOSTIC_LIMIT)
  if (!Number.isInteger(maxDiagnostics) || maxDiagnostics < 1)
    throw new Error('--max-diagnostics must be a positive integer')
  const { format } = parsed.values
  if (format !== undefined && format !== 'agent' && format !== 'human' && format !== 'json')
    throw new Error(`Invalid output format: ${format}. Expected agent, human, or json.`)

  return {
    changed,
    command,
    dryRun: parsed.values['dry-run'] ?? false,
    fix: parsed.values.fix ?? false,
    help: parsed.values.help ?? false,
    paths: parsed.positionals,
    production: parsed.values.production ?? false,
    shared: { format, maxDiagnostics: parsed.values['no-diagnostic-limit'] ? Infinity : maxDiagnostics },
    ...(since ? { since } : {}),
    typecheck: parsed.values.typecheck ?? false,
    write: parsed.values.write ?? false
  }
}

// Oxlint accepts paths while Oxfmt also expands globs. Resolve the entire selection before either can write.
async function explicitPaths(inputs: string[], cwd: string): Promise<string[]> {
  if (!inputs.length) return ['.']
  const paths = new Set<string>()
  const patterns: string[] = []
  for (const input of inputs) {
    if (existsSync(input)) {
      paths.add(input)
      continue
    }
    if (input.startsWith('!')) {
      throw new Error('Exclusions are unsupported. Pass only the paths to include or configure ignores.')
    }
    if (!/[*?]|\{[^}]*,[^}]*\}/.test(input)) throw new Error(`Path not found: ${JSON.stringify(input)}`)
    patterns.push(input)
  }
  if (!patterns.length) return [...paths]

  // Explicit files bypass the tools' Git ignores, so apply them during expansion.
  const { createGitignore, GlobWalker } = await import('globster')
  const walker = new GlobWalker()
  const gitignore = createGitignore(cwd, { exclude: (_, name) => name === 'node_modules' || name === '.git' })
  for (const input of patterns) {
    // Keep framework route segments such as (shop)/[id] literal.
    const pattern = input.replaceAll(sep, '/').replace(/[()[\]]/g, '\\$&')
    const matches = await walker.glob([pattern], { cwd, gitignore, followSymbolicLinks: false })
    if (!matches.size) throw new Error(`No files matched: ${JSON.stringify(input)}`)
    for (const file of matches) paths.add(file)
  }
  return [...paths].sort()
}

async function selectedPaths(options: CliOptions, cwd: string): Promise<{ notes: string[]; paths: string[] }> {
  if (options.changed || options.since) {
    const paths = await changedFiles(cwd, options.since)
    const notes = paths.length === 0 ? ['no changed files'] : []
    const ci = process.env.CI === 'true' || process.env.CI === '1' || process.env.GITLAB_CI === 'true'
    if (options.changed && ci) {
      notes.push('--changed checks local edits only. Run the full check or use --since <ref> to include commits.')
    }
    return { notes, paths }
  }
  return { notes: [], paths: await explicitPaths(options.paths, cwd) }
}

async function lint(cwd: string, paths: string[], fix: boolean): Promise<CommandResult> {
  // Oxlint skips ignored directories during traversal but misses their children passed as files.
  const ignoreFile = join(cwd, '.eslintignore')
  if (paths.some((path) => path !== '.') && existsSync(ignoreFile)) {
    const { default: ignore } = await import('ignore')
    const rules = ignore({ ignorecase: false }).add(readFileSync(ignoreFile, 'utf8'))
    paths = paths.filter((path) => {
      const file = relative(cwd, path)
      return !ignore.isPathValid(file) || !rules.ignores(file)
    })
  }
  if (paths.length === 0) return { exitCode: 0, findings: [] }
  const args = ['--format', 'json', '--no-error-on-unmatched-pattern', ...(fix ? ['--fix'] : []), '--', ...paths]
  return parseOxlint(await runNodePackageBin('oxlint', args, cwd), cwd)
}

async function format(cwd: string, paths: string[], write: boolean): Promise<CommandResult> {
  if (paths.length === 0) return { exitCode: 0, findings: [] }
  // Oxfmt treats a leading ! as an exclusion even after -- and can then format the entire project.
  const inputs = paths.map((path) => (path.startsWith('!') ? './' + path : path))
  const args = [write ? '--write' : '--list-different', '--no-error-on-unmatched-pattern', '--', ...inputs]
  return parseOxfmt(await runNodePackageBin('oxfmt', args, cwd), cwd, write)
}

async function deadcode(cwd: string, production: boolean): Promise<CommandResult> {
  const args = ['--reporter', 'json', '--no-progress', '--exclude', 'cycles', ...(production ? ['--production'] : [])]
  return parseKnip(await runNodePackageBin('knip', args, cwd), cwd)
}

async function execute(options: CliOptions, cwd: string): Promise<CommandResult> {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if ((major ?? 0) < 22 || (major === 22 && (minor ?? 0) < 18)) {
    return errorResult(
      cwd,
      `Node ${process.versions.node} is unsupported. Use Node 22.18 or newer.`,
      'agent-lint/node-version'
    )
  }

  if (options.command === 'init') return initialize(cwd, options.dryRun)
  if (options.command === 'doctor') return runDoctor(cwd)
  if (options.command === 'deadcode') return deadcode(cwd, options.production)

  const selected = await selectedPaths(options, cwd)
  if (options.command === 'lint') return lint(cwd, selected.paths, options.fix)
  if (options.command === 'format') return format(cwd, selected.paths, options.write)
  if (options.command === 'fix') {
    const lintResult = await lint(cwd, selected.paths, true)
    if (lintResult.exitCode === 2) return { ...lintResult, notes: selected.notes }
    const formatResult = await format(cwd, selected.paths, true)
    return mergeResults([lintResult, formatResult], selected.notes)
  }

  const operations: Array<Promise<CommandResult>> = [
    lint(cwd, selected.paths, false),
    format(cwd, selected.paths, false)
  ]
  if (options.typecheck) operations.push(runTypecheck(cwd))
  return mergeResults(await Promise.all(operations), selected.notes)
}

function errorResult(cwd: string, message: string, rule = 'agent-lint/execution'): CommandResult {
  const finding: Finding = {
    column: 1,
    file: join(cwd, 'package.json'),
    line: 1,
    message,
    rule,
    severity: 'error',
    tool: 'agent-lint'
  }
  return { exitCode: 2, findings: [finding] }
}

async function main(): Promise<void> {
  const cwd = process.cwd()
  const argv = process.argv.slice(2)
  let options: ReturnType<typeof parseCli>

  try {
    options = parseCli(argv)
  } catch (error) {
    const result = errorResult(cwd, error instanceof Error ? error.message : String(error), 'agent-lint/usage')
    const flags = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv
    const json = flags.some(
      (flag, index) => flag === '--format=json' || (flag === '--format' && flags[index + 1] === 'json')
    )
    writeResult(
      'agent-lint',
      result,
      { format: json ? 'json' : undefined, maxDiagnostics: DEFAULT_DIAGNOSTIC_LIMIT },
      cwd
    )
    process.exitCode = result.exitCode
    return
  }

  if (options === 'version') {
    process.stdout.write(`${PACKAGE_VERSION}\n`)
    return
  }
  if (options === 'help' || options.help) {
    process.stdout.write(HELP)
    return
  }

  try {
    const result = await execute(options, cwd)
    writeResult(options.command, result, options.shared, cwd)
    process.exitCode = result.exitCode
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const message =
      code === 'ENAMETOOLONG' || code === 'E2BIG'
        ? 'The file list is too long for this system. Pass a directory or run agent-lint check for the full project.'
        : error instanceof Error
          ? error.message
          : String(error)
    const result = errorResult(cwd, message)
    writeResult(options.command, result, options.shared, cwd)
    process.exitCode = result.exitCode
  }
}

await main()
