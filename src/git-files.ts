import { lstatSync } from 'node:fs'
import { resolve, sep } from 'node:path'

import { runProcess } from './process.js'

async function gitNames(cwd: string, args: string[]): Promise<string[]> {
  const result = await runProcess('git', args, cwd)
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `Git command failed: git ${args.join(' ')}`)
  return result.stdout.split('\0').filter(Boolean)
}

export async function changedFiles(cwd: string, since?: string): Promise<string[]> {
  const repo = await runProcess('git', ['rev-parse', '--is-inside-work-tree'], cwd)
  if (repo.exitCode !== 0 || repo.stdout.trim() !== 'true')
    throw new Error('--changed and --since require a Git repository')

  let base: string | undefined
  if (since) {
    const mergeBase = await runProcess('git', ['merge-base', '--', since, 'HEAD'], cwd)
    base = mergeBase.stdout.trim()
    if (mergeBase.exitCode !== 0 || !base) {
      const reason = mergeBase.stderr.trim() || `Could not find a merge base for ${since}`
      throw new Error(`${reason}\nCheck the ref and fetch more history if this is a shallow clone.`)
    }
  }

  const diff = (...args: string[]) =>
    gitNames(cwd, ['diff', '--relative', '--name-only', '--diff-filter=ACMR', '-z', ...args, '--', '.'])
  const files = await Promise.all([
    base ? diff(base, 'HEAD') : [],
    diff(),
    diff('--cached'),
    gitNames(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  ])

  const paths = new Set(files.flat())
  if (!paths.size) return []
  // Git still lists tracked files under ignored directories. Explicit file arguments bypass both tools' Git ignores.
  const { createGitignore } = await import('globster')
  const gitignore = createGitignore(cwd)
  return [...paths]
    .filter((path) => {
      const file = resolve(cwd, path)
      return (
        lstatSync(file, { throwIfNoEntry: false })?.isFile() && !gitignore.isIgnored(file.replaceAll(sep, '/'), false)
      )
    })
    .sort()
}
