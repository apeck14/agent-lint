import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import type { CommandResult, Finding } from './cli-types.js'
import { OXFMT_CONFIG_NAMES, OXLINT_CONFIG_NAMES } from './config-files.js'
import { PACKAGE_NAME } from './package-metadata.js'
import { probeTool, runNodePackageBin, runProcess, TOOL_NAMES } from './process.js'
import { agentLintDependency, detectPackageManager, projectDependencies, readPackageJson } from './project.js'
import { configError, parseOxlint, toolStartupMessage, usesTypeAwareLinting } from './tool-results.js'
import { prepareTypecheck } from './typecheck.js'

function finding(cwd: string, rule: string, message: string, file = 'package.json'): Finding {
  return {
    blocking: true,
    column: 1,
    file: join(cwd, file),
    line: 1,
    message,
    rule: `doctor/${rule}`,
    severity: 'error',
    tool: 'doctor'
  }
}

function existing(cwd: string, names: readonly string[]): string[] {
  return names.filter((name) => existsSync(join(cwd, name)))
}

export async function runDoctor(cwd: string): Promise<CommandResult> {
  const findings: Finding[] = []
  const notes: string[] = []

  let packageJson: ReturnType<typeof readPackageJson>
  let manager: ReturnType<typeof detectPackageManager>
  try {
    packageJson = readPackageJson(cwd)
    manager = detectPackageManager(cwd, packageJson)
    notes.push(`package manager: ${manager}`)
  } catch (error) {
    return {
      exitCode: 2,
      findings: [finding(cwd, 'project', error instanceof Error ? error.message : String(error))]
    }
  }

  const managerVersion = await runProcess(manager, ['--version'], cwd)
  if (managerVersion.exitCode !== 0) {
    findings.push(finding(cwd, 'package-manager', `${manager} is unavailable`))
  } else {
    const declaredVersion = packageJson.packageManager?.split('@').slice(1).join('@').split('+')[0]
    if (declaredVersion && managerVersion.stdout.trim() !== declaredVersion) {
      notes.push(
        `advice: packageManager declares ${manager}@${declaredVersion}, current executable is ${managerVersion.stdout.trim()}`
      )
    }
  }

  const dependency = agentLintDependency(projectDependencies(packageJson)) ?? PACKAGE_NAME
  try {
    createRequire(join(cwd, 'package.json')).resolve(dependency)
  } catch {
    findings.push(finding(cwd, 'dependency', `Cannot resolve ${dependency} from this project. Check the installation.`))
  }

  for (const name of TOOL_NAMES) {
    const configs = name === 'knip' ? [] : existing(cwd, name === 'oxlint' ? OXLINT_CONFIG_NAMES : OXFMT_CONFIG_NAMES)
    const label = name === 'oxlint' ? 'Oxlint' : 'Oxfmt'
    if (name !== 'knip' && configs.length === 0)
      findings.push(finding(cwd, 'config-missing', `${label} configuration is missing`))
    if (configs.length > 1)
      findings.push(finding(cwd, 'config-duplicate', `Multiple ${label} configurations found: ${configs.join(', ')}`))
    const config = configs.length === 1 ? configs[0] : undefined
    try {
      const result = await probeTool(name, cwd, config)
      if (result && result.exitCode !== 0) {
        const problem = configError(name, cwd, result, config)
        if (problem) findings.push(finding(cwd, 'config-invalid', problem.message, problem.file))
        else findings.push(finding(cwd, 'binary', toolStartupMessage(name)))
      } else if (name === 'oxlint' && config && (await usesTypeAwareLinting(cwd, result))) {
        // --print-config never starts the backend. Lint only our empty types module.
        const args = [
          '--format',
          'json',
          '--config',
          config,
          '--disable-nested-config',
          '--no-ignore',
          '--',
          join(import.meta.dirname, 'cli-types.js')
        ]
        const probe = parseOxlint(await runNodePackageBin(name, args, cwd), cwd)
        if (probe.exitCode === 2) {
          findings.push(finding(cwd, 'binary', probe.findings[0]?.message ?? toolStartupMessage(name)))
        }
      }
    } catch {
      findings.push(finding(cwd, 'binary', toolStartupMessage(name)))
    }
  }

  const scripts = packageJson.scripts ?? {}
  const checksTypes = [scripts.check, scripts['agent:check']].some(
    (script) => script?.includes('agent-lint check') && script.includes('--typecheck')
  )
  if (scripts.typecheck || checksTypes) {
    const prepared = await prepareTypecheck(cwd, packageJson, { manager, notes })
    if ('findings' in prepared) findings.push(...prepared.findings)
  }

  return { exitCode: findings.length > 0 ? 1 : 0, findings, notes }
}
