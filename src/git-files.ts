import { lstatSync } from 'node:fs'
import { resolve, sep } from 'node:path'

import { runProcess } from './process.js'
import { isGitRepository } from './project.js'

function splitNull(value: string): string[] {
  return value.split('\0').filter(Boolean)
}

async function gitNames(cwd: string, args: string[]): Promise<string[]> {
  const result = await runProcess('git', args, cwd)
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `Git command failed: git ${args.join(' ')}`)
  return splitNull(result.stdout)
}

export async function changedFiles(cwd: string, since?: string): Promise<string[]> {
  if (!(await isGitRepository(cwd))) throw new Error('--changed and --since require a Git repository')

  let branchFiles: string[] = []
  if (since) {
    const mergeBase = await runProcess('git', ['merge-base', '--', since, 'HEAD'], cwd)
    if (mergeBase.exitCode !== 0 || !mergeBase.stdout.trim()) {
      const reason = mergeBase.stderr.trim() || `Could not find a merge base for ${since}`
      throw new Error(`${reason}\nCheck the ref and fetch more history if this is a shallow clone.`)
    }
    branchFiles = await gitNames(cwd, [
      'diff',
      '--relative',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
      mergeBase.stdout.trim(),
      'HEAD',
      '--',
      '.'
    ])
  }

  const [unstagedFiles, stagedFiles, untrackedFiles] = await Promise.all([
    gitNames(cwd, ['diff', '--relative', '--name-only', '--diff-filter=ACMR', '-z', '--', '.']),
    gitNames(cwd, ['diff', '--relative', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--', '.']),
    gitNames(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  ])

  const paths = new Set([...branchFiles, ...unstagedFiles, ...stagedFiles, ...untrackedFiles])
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
