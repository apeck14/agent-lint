import { isAbsolute, relative } from 'node:path'

import type { CommandResult, Finding, OutputFormat, SharedOptions } from './cli-types.js'

function normalizedFile(cwd: string, file: string): string {
  const path = isAbsolute(file) ? relative(cwd, file) || file : file
  return path.replaceAll('\\', '/')
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (left, right) =>
      compareText(left.file, right.file) ||
      left.line - right.line ||
      left.column - right.column ||
      compareText(left.rule, right.rule) ||
      compareText(fullMessage(left), fullMessage(right))
  )
}

function fullMessage(finding: Finding): string {
  return finding.help ? `${finding.message} ${finding.help}` : finding.message
}

function publicFinding(finding: Finding): Finding {
  const { help: _help, blocking: _blocking, ...fields } = finding
  return { ...fields, message: fullMessage(finding) }
}

function groupKey(finding: Finding): string {
  return `${finding.file}\0${finding.rule}\0${finding.severity}`
}

function selectFindings(findings: Finding[], limit: number): Finding[] {
  if (findings.length <= limit) return findings

  const errors = findings.filter((finding) => finding.severity === 'error')
  if (errors.length >= limit) return selectLocations(errors, limit)
  const warnings = findings.filter((finding) => finding.severity === 'warning')
  return [...errors, ...selectLocations(warnings, limit - errors.length)]
}

function selectLocations(findings: Finding[], limit: number): Finding[] {
  const selected = new Set<Finding>()
  const files = new Set<string>()
  const rules = new Set<string>()
  function take(finding: Finding) {
    selected.add(finding)
    files.add(finding.file)
    rules.add(finding.rule)
  }

  // Never hide a failed check. Reserve the next slot for a compiler error.
  for (const finding of findings) {
    if (finding.blocking) take(finding)
  }
  const compilerError = findings.find(
    (finding) => finding.tool === 'typescript' && finding.severity === 'error' && !finding.blocking
  )
  if (compilerError && selected.size < limit) take(compilerError)

  // Prefer locations that introduce both a new file and a new rule, then either one.
  for (const finding of findings) {
    if (selected.size >= limit) break
    if (!files.has(finding.file) && !rules.has(finding.rule)) take(finding)
  }
  for (const finding of findings) {
    if (selected.size >= limit) break
    if (!rules.has(finding.rule) || !files.has(finding.file)) take(finding)
  }
  if (selected.size < limit) {
    // Round-robin the remaining locations so one noisy file or rule can't fill the preview.
    const groups = Map.groupBy(
      findings.filter((f) => !selected.has(f)),
      groupKey
    )
    for (let i = 0; groups.size && selected.size < limit; i++) {
      for (const [key, group] of groups) {
        const finding = group[i]
        if (finding) selected.add(finding)
        else groups.delete(key)
        if (selected.size >= limit) break
      }
    }
  }
  return findings.filter((finding) => selected.has(finding))
}

function oneLine(message: string): string {
  return message.replaceAll(/\s+/g, ' ').trim()
}

function agentMessage({ message, rule, help }: Finding, seenHelp: Set<string>): string {
  // Oxlint embeds the project's naming policy in the message, separate from its help.
  let policy: string | undefined
  if (rule === 'eslint/no-unused-vars') {
    const unused =
      /^(Identifier|Variable|Parameter|Function|Class) ('[^']+') is (imported|declared) but never used\.(?: (Unused .+))?$/.exec(
        message
      )
    if (unused) {
      const kind = unused[3] === 'imported' ? 'import' : unused[1]?.toLowerCase()
      message = `Unused ${kind} ${unused[2]}.`
      policy = unused[4]
    }
  }
  for (const hint of [policy, help]) {
    if (!hint) continue
    const key = `${rule}\0${hint}`
    if (seenHelp.has(key)) continue
    seenHelp.add(key)
    message += ` ${hint}`
  }
  return oneLine(message)
}

function writeAgent(findings: Finding[]): void {
  const seenHelp = new Set<string>()
  for (const group of Map.groupBy(findings, groupKey).values()) {
    const first = group[0]
    if (!first) continue
    const label = `${first.severity === 'warning' ? 'warning ' : ''}[${first.rule}]`
    if (group.length > 1) process.stdout.write(`${first.file} ${label}\n`)
    for (const matches of Map.groupBy(group, fullMessage).values()) {
      const finding = matches[0]
      if (!finding) continue
      const locations = matches.map(({ line, column }) => `${line}:${column}`).join(', ')
      const prefix = group.length === 1 ? `${first.file}:${locations} ${label}` : `  ${locations}`
      process.stdout.write(`${prefix} ${agentMessage(finding, seenHelp)}\n`)
    }
  }
}

function omittedSummary(all: Finding[], shown: Finding[]): string {
  const visible = new Set(shown)
  const counts = new Map<string, number>()
  for (const finding of all) {
    if (!visible.has(finding)) counts.set(finding.tool, (counts.get(finding.tool) ?? 0) + 1)
  }
  return [...counts].map(([tool, count]) => `${count} ${tool}`).join(', ')
}

function githubProperty(value: string): string {
  return value
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
    .replaceAll(':', '%3A')
    .replaceAll(',', '%2C')
}

function githubLine(finding: Finding): string {
  const command = finding.severity === 'warning' ? 'warning' : 'error'
  const escaped = fullMessage(finding).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
  return `::${command} file=${githubProperty(finding.file)},line=${finding.line},col=${finding.column},title=${githubProperty(finding.rule)}::${escaped}`
}

function rerunCommand(): string {
  const args = process.argv.slice(2)
  const separator = args.indexOf('--')
  args.splice(separator < 0 ? args.length : separator, 0, '--no-diagnostic-limit')
  const rendered = args.map((value) => (/^[\w./:@=-]+$/.test(value) ? value : JSON.stringify(value)))
  return `agent-lint ${rendered.join(' ')}`
}

export function writeResult(
  command: string,
  result: CommandResult,
  options: SharedOptions,
  cwd: string,
  githubActions = process.env.GITHUB_ACTIONS === 'true'
): void {
  const normalized = sortFindings(
    result.findings.map((finding) => ({
      ...finding,
      file: normalizedFile(cwd, finding.file)
    }))
  )
  const limit = options.noDiagnosticLimit ? normalized.length : options.maxDiagnostics
  const shown = selectFindings(normalized, limit)
  const omitted = normalized.length - shown.length

  if (options.format === 'json') {
    process.stdout.write(
      `${JSON.stringify({
        command,
        exitCode: result.exitCode,
        findings: shown.map(publicFinding),
        notes: result.notes ?? [],
        omitted,
        ...(omitted > 0 ? { rerun: rerunCommand() } : {}),
        total: normalized.length
      })}\n`
    )
    return
  }

  const annotations = githubActions && !options.formatExplicit
  if (annotations) {
    for (const finding of shown) process.stdout.write(`${githubLine(finding)}\n`)
  } else if (options.format === 'human') {
    if (shown.length > 0)
      process.stdout.write(`${command}: ${normalized.length} finding${normalized.length === 1 ? '' : 's'}\n`)
    for (const finding of shown) {
      process.stdout.write(
        `${finding.file}:${finding.line}:${finding.column} [${finding.rule}] ${oneLine(fullMessage(finding))} (${finding.severity}, ${finding.tool})\n`
      )
    }
  } else {
    writeAgent(shown)
  }

  for (const note of result.notes ?? []) process.stdout.write(`${note}\n`)
  if (omitted > 0) {
    const hint =
      annotations || options.format === 'human'
        ? `; rerun: ${rerunCommand()}`
        : ` (${omittedSummary(normalized, shown)}). Add --no-diagnostic-limit to see all.`
    process.stdout.write(`... ${omitted} more${hint}\n`)
  }
  if (shown.length === 0 && (result.notes?.length ?? 0) === 0) {
    process.stdout.write(`${command}: clean\n`)
  }
}

export function outputFormat(value: string | undefined): OutputFormat {
  if (value === undefined) return 'agent'
  if (value === 'agent' || value === 'human' || value === 'json') return value
  throw new Error(`Invalid output format: ${value}. Expected agent, human, or json.`)
}
