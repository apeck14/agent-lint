import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import type { RunResult } from './cli-types.js'

const fromPackage = createRequire(import.meta.url)
export const TOOL_NAMES = ['oxlint', 'oxfmt', 'knip'] as const
type ToolName = (typeof TOOL_NAMES)[number]

export function runProcess(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    const isWindowsCommand = process.platform === 'win32' && /^(?:npm|pnpm|yarn)$/.test(command)
    const executable = isWindowsCommand ? (process.env.ComSpec ?? 'cmd.exe') : command
    const processArgs = isWindowsCommand ? ['/d', '/s', '/c', `${command}.cmd`, ...args] : args
    const child = spawn(executable, processArgs, {
      cwd,
      env: {
        ...process.env,
        ...env,
        FORCE_COLOR: '0',
        NO_COLOR: '1'
      },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', (error) => {
      resolve({ error, exitCode: 2, stderr: '', stdout: '' })
    })
    child.on('close', (code) => {
      resolve({
        exitCode: code ?? 2,
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdout: Buffer.concat(stdout).toString('utf8')
      })
    })
  })
}

function resolvePackageBin(name: ToolName): string {
  // All three pinned tools export dist/index.js. Knip does not export its package.json.
  const dist = dirname(fromPackage.resolve(name))
  return fromPackage.resolve(join(dist, '..', 'bin', name === 'knip' ? 'knip.js' : name))
}

export function runNodePackageBin(name: ToolName, args: string[], cwd: string): Promise<RunResult> {
  return runProcess(process.execPath, [resolvePackageBin(name), ...args], cwd)
}

export async function probeTool(name: ToolName, cwd: string, config?: string): Promise<RunResult | undefined> {
  if (name === 'knip') {
    // Knip's --version skips its native parser and resolver.
    resolvePackageBin(name)
    await import('knip')
    return
  }
  if (!config) return runNodePackageBin(name, ['--version'], cwd)
  // Load the actual config without scanning the project. Oxfmt reads empty stdin.
  const probe = name === 'oxlint' ? '--print-config' : '--stdin-filepath=agent-lint-doctor.js'
  return runNodePackageBin(name, [probe, '--config', config], cwd)
}
