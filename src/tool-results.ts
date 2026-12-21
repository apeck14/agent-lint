import { existsSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import type { JSONReport, JSONReportItem } from 'knip'

import type { CommandResult, Finding, RunResult } from './cli-types.js'
import { OXFMT_CONFIG_NAMES, OXLINT_CONFIG_NAMES } from './config-files.js'

const TOOL_CONFIG_NAMES = new Set<string>([...OXFMT_CONFIG_NAMES, ...OXLINT_CONFIG_NAMES])
const CONFIG_FAILURE = /Failed to (?:load|parse|build) (?:oxlint )?config/i

interface OxlintDiagnostic {
  code?: string
  filename?: string
  help?: string
  labels?: Array<{ span?: { column?: number; line?: number } }>
  message?: string
  severity?: string
}

interface OxlintJson {
  diagnostics?: OxlintDiagnostic[]
}

function absolute(cwd: string, path: string | undefined): string {
  if (!path) return join(cwd, 'package.json')
  return isAbsolute(path) ? path : join(cwd, path)
}

function oxlintRule(code: string | undefined, message: string | undefined): string {
  if (!code) {
    return /^Unused (?:eslint|oxlint)-disable directive\b/.test(message ?? '') ? 'oxlint/unused-disable' : 'oxlint'
  }
  return code.replace(/^([^()]+)\(([^()]+)\)$/, '$1/$2')
}

export function toolStartupMessage(tool: string): string {
  return `${tool} could not start on ${process.platform}-${process.arch} (Node ${process.versions.node}). Reinstall with optional dependencies on this platform and check your registry mirror for native packages.`
}

export function configError(
  tool: string,
  cwd: string,
  result: RunResult,
  config?: string
): { file: string; message: string } | undefined {
  if (tool !== 'oxfmt' && tool !== 'oxlint') return
  // Oxlint reports config errors on stdout and Oxfmt on stderr. Configs can log on either stream.
  const output = [result.stderr, result.stdout].find((stream) => CONFIG_FAILURE.test(stream))
  if (!output) return
  const text = stripVTControlCharacters(output)
  // Nested Oxlint failures identify the file. Oxfmt can give just its directory.
  const reported = /Failed to (?:load config: |parse oxlint config |build configuration from )(.+?)\.?$/m.exec(
    text
  )?.[1]
  const nested = /^Failed to load config in (.+?): /m.exec(text)
  const names = tool === 'oxfmt' ? OXFMT_CONFIG_NAMES : OXLINT_CONFIG_NAMES
  const file =
    config ??
    (reported && isAbsolute(reported) ? reported : names.map((name) => join(nested?.[1] ?? cwd, name)).find(existsSync))
  if (!file) return
  const lines = (nested ? text.replace(nested[0], '') : text)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s+[x×|│]\s*/, '').trim())
  const reason =
    lines.find((line) => /^(?:\w*Error(?: \[\w+\])?:|note:|expected |invalid type:|cannot find )/i.test(line)) ??
    lines.find(
      (line) => line && !line.includes(file) && !CONFIG_FAILURE.test(line) && !/^(?:at |Ensure the file)/i.test(line)
    )
  return { file, message: reason ?? 'Unable to load configuration. Check the syntax and default export.' }
}

function executionFailure(tool: Finding['tool'], cwd: string, result: RunResult): CommandResult {
  const message =
    result.error?.message ||
    result.stderr.trim() ||
    result.stdout.trim() ||
    `${tool} exited with code ${result.exitCode}`
  const config = configError(tool, cwd, result)
  return {
    exitCode: 2,
    findings: [
      {
        column: 1,
        file: absolute(cwd, config?.file),
        line: 1,
        message: message.includes('Error: Cannot find native binding')
          ? toolStartupMessage(tool)
          : (config?.message ?? message),
        rule: `${tool}/execution`,
        severity: 'error',
        tool
      }
    ]
  }
}

export function parseOxlint(result: RunResult, cwd: string): CommandResult {
  let parsed: OxlintJson
  try {
    parsed = JSON.parse(result.stdout) as OxlintJson
  } catch {
    return result.exitCode === 0 ? { exitCode: 0, findings: [] } : executionFailure('oxlint', cwd, result)
  }

  const findings: Finding[] = (parsed.diagnostics ?? []).map((diagnostic) => {
    const span = diagnostic.labels?.find((label) => label.span)?.span
    const message = diagnostic.message ?? 'Unknown lint violation'
    const help = diagnostic.help?.trim()
    return {
      column: span?.column ?? 1,
      file: absolute(cwd, diagnostic.filename),
      line: span?.line ?? 1,
      message: help && !message.includes(help) ? `${message} ${help}` : message,
      rule: oxlintRule(diagnostic.code, diagnostic.message),
      severity: diagnostic.severity === 'warning' ? 'warning' : 'error',
      tool: 'oxlint'
    }
  })

  if (result.exitCode !== 0 && findings.length === 0) return executionFailure('oxlint', cwd, result)
  return { exitCode: findings.length > 0 ? 1 : 0, findings }
}

export function parseOxfmt(result: RunResult, cwd: string, write: boolean): CommandResult {
  // An unmatched glob can print a timing summary even with --list-different.
  if (result.exitCode === 0) return { exitCode: 0, findings: [] }
  if (write || CONFIG_FAILURE.test(result.stderr)) return executionFailure('oxfmt', cwd, result)

  const files = result.stdout.split(/\r?\n/).filter(Boolean)
  const findings: Finding[] = files.map((file) => ({
    column: 1,
    file: absolute(cwd, file),
    line: 1,
    message: 'File is not formatted',
    rule: 'format',
    severity: 'error',
    tool: 'oxfmt'
  }))

  if (findings.length === 0) return executionFailure('oxfmt', cwd, result)
  const differences: CommandResult = { exitCode: 1, findings }
  return result.exitCode === 1 ? differences : mergeResults([differences, executionFailure('oxfmt', cwd, result)])
}

function knipFindings(issues: JSONReport['issues'], cwd: string): Finding[] {
  const findings: Finding[] = []
  for (const { file, owners: _owners, ...groups } of issues) {
    for (const [issueType, entries] of Object.entries(groups)) {
      if (issueType === 'files' && TOOL_CONFIG_NAMES.has(basename(file))) continue
      for (const entry of entries) {
        const detail: JSONReportItem | undefined = Array.isArray(entry) ? entry[0] : entry
        if (!detail) continue
        const name = Array.isArray(entry) ? entry.map((item) => item.name).join(', ') : entry.name
        findings.push({
          column: detail.col ?? 1,
          file: absolute(cwd, file),
          line: detail.line ?? 1,
          message: `${issueType}: ${name}`,
          rule: `knip/${issueType}`,
          severity: 'error',
          tool: 'knip'
        })
      }
    }
  }
  return findings
}

export function parseKnip(result: RunResult, cwd: string): CommandResult {
  try {
    const { issues } = JSON.parse(result.stdout) as JSONReport
    if (!Array.isArray(issues)) return executionFailure('knip', cwd, result)
    const findings = knipFindings(issues, cwd)
    return { exitCode: findings.length > 0 ? 1 : 0, findings }
  } catch {
    return executionFailure('knip', cwd, result)
  }
}

export function mergeResults(results: CommandResult[], notes: string[] = []): CommandResult {
  const exitCode = results.some((result) => result.exitCode === 2)
    ? 2
    : results.some((result) => result.exitCode === 1)
      ? 1
      : 0
  return {
    exitCode,
    findings: results.flatMap((result) => result.findings),
    notes
  }
}
