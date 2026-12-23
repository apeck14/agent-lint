import { existsSync, readFileSync } from 'node:fs'
import path, { dirname, join } from 'node:path'

import { COMPETING_CONFIG_NAMES } from './config-files.js'
import { PACKAGE_NAME } from './package-metadata.js'
import { runProcess } from './process.js'

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

export interface PackageJson {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  name?: string
  optionalDependencies?: Record<string, string>
  packageManager?: string
  peerDependencies?: Record<string, string>
  scripts?: Record<string, string>
  type?: string
  version?: string
  workspaces?: string[] | { packages?: string[] }
  [key: string]: unknown
}

const LOCKFILES: Record<PackageManager, string[]> = {
  bun: ['bun.lock', 'bun.lockb'],
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock']
}

export function readPackageJson(cwd: string): PackageJson {
  const manifest = join(cwd, 'package.json')
  if (!existsSync(manifest)) throw new Error(`No package.json found in ${cwd}`)

  try {
    const value = JSON.parse(readFileSync(manifest, 'utf8')) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('the root value must be an object')
    }
    return value as PackageJson
  } catch (error) {
    throw new Error(`Could not parse package.json: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error
    })
  }
}

export function projectDependencies(packageJson: PackageJson): Record<string, string> {
  return {
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
    ...packageJson.optionalDependencies,
    ...packageJson.peerDependencies
  }
}

export function agentLintDependency(dependencies: Record<string, string>): string | undefined {
  if (Object.hasOwn(dependencies, PACKAGE_NAME)) return PACKAGE_NAME
  const target = `npm:${PACKAGE_NAME}`
  return Object.keys(dependencies).find(
    (name) => dependencies[name] === target || dependencies[name]?.startsWith(`${target}@`)
  )
}

export function migrationAdvice(cwd: string, dependencies: Record<string, string>): string | undefined {
  const competing = [
    ...Object.keys(dependencies).filter(
      (name) =>
        name === 'eslint' ||
        name === 'prettier' ||
        name.startsWith('@eslint/') ||
        name.includes('eslint-') ||
        name.includes('prettier-')
    ),
    ...COMPETING_CONFIG_NAMES.filter((name) => existsSync(join(cwd, name)))
  ]
  return competing.length
    ? `Before removing ${competing.join(', ')}, compare custom rules and ignores, verify the new checks, and update affected CI jobs and Git hooks.`
    : undefined
}

function hasPnpmWorkspace(cwd: string): boolean {
  return existsSync(join(cwd, 'pnpm-workspace.yaml'))
}

function workspaceIncludes(directory: string, cwd: string): boolean {
  if (hasPnpmWorkspace(directory)) return true
  if (!existsSync(join(directory, 'package.json'))) return false
  let workspaces: PackageJson['workspaces']
  try {
    workspaces = readPackageJson(directory).workspaces
  } catch {
    return false
  }
  const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages
  if (!Array.isArray(patterns)) return false
  const member = path.relative(directory, cwd)
  let included = false
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue
    const glob = pattern.replace(/^!?(?:\.\/)?/, '').replace(/\/$/, '')
    // A named matchesGlob import would fail before the CLI's Node version check on older runtimes.
    if (path.matchesGlob(member, glob)) included = !pattern.startsWith('!')
  }
  return included
}

export function assertInitBoundary(cwd: string, packageJson: PackageJson): void {
  const independent =
    packageJson.workspaces ||
    hasPnpmWorkspace(cwd) ||
    Object.values(LOCKFILES)
      .flat()
      .some((file) => existsSync(join(cwd, file)))
  let directory = cwd
  while (!existsSync(join(directory, '.git'))) {
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
    for (const name of ['oxlint.config.ts', 'oxlint.config.mts']) {
      const config = join(directory, name)
      if (existsSync(config) && readFileSync(config, 'utf8').includes(PACKAGE_NAME)) {
        throw new Error(
          `${config} already uses ${PACKAGE_NAME}. Keep one root preset and use overrides for this package.`
        )
      }
    }
    if (!independent && workspaceIncludes(directory, cwd)) {
      throw new Error(`Run agent-lint init at the workspace root (${directory}) to use one preset and lockfile.`)
    }
  }
}

export function detectPackageManager(cwd: string, packageJson: PackageJson): PackageManager {
  const matches = (Object.entries(LOCKFILES) as [PackageManager, string[]][]).filter(([, files]) =>
    files.some((file) => existsSync(join(cwd, file)))
  )

  if (matches.length > 1) {
    throw new Error(`Multiple package-manager lockfiles found: ${matches.map(([name]) => name).join(', ')}`)
  }

  if (packageJson.packageManager) {
    const name = packageJson.packageManager.split('@')[0]
    if (name === 'pnpm' || name === 'npm' || name === 'yarn' || name === 'bun') {
      const lockfileManager = matches[0]?.[0]
      if (lockfileManager && lockfileManager !== name) {
        throw new Error(`packageManager declares ${name}, but the repository has a ${lockfileManager} lockfile`)
      }
      return name
    }
    throw new Error(`Unsupported package manager: ${packageJson.packageManager}`)
  }

  return matches[0]?.[0] ?? (hasPnpmWorkspace(cwd) ? 'pnpm' : 'npm')
}

export function packageManagerAddArgs(manager: PackageManager, specifier: string): string[] {
  if (manager === 'yarn' || manager === 'bun') return ['add', '--dev', '--exact', specifier]
  return [manager === 'npm' ? 'install' : 'add', '--save-dev', '--save-exact', specifier]
}

export async function isGitRepository(cwd: string): Promise<boolean> {
  const result = await runProcess('git', ['rev-parse', '--is-inside-work-tree'], cwd)
  return result.exitCode === 0 && result.stdout.trim() === 'true'
}
