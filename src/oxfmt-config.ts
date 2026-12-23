import type { Oxfmtrc } from 'oxfmt'

import { COMMON_IGNORE_PATTERNS, FORMAT_ONLY_IGNORE_PATTERNS } from './ignore-patterns.js'
import type { OxfmtPresetOptions } from './types.js'

export function createOxfmtConfig(options: OxfmtPresetOptions = {}): Oxfmtrc {
  return {
    endOfLine: 'lf',
    ignorePatterns: [
      ...COMMON_IGNORE_PATTERNS,
      ...FORMAT_ONLY_IGNORE_PATTERNS,
      // Oxfmt 0.84 formats Svelte even with svelte: false. Preserve the preset's opt-in behavior.
      ...(options.format?.svelte ? [] : ['**/*.svelte']),
      ...(options.ignores ?? [])
    ],
    jsxSingleQuote: true,
    printWidth: 120,
    semi: false,
    singleQuote: true,
    // Even named imports can depend on module initialization order.
    sortImports: false,
    sortPackageJson: { sortScripts: false },
    sortTailwindcss: options.tailwind ?? false,
    tabWidth: 2,
    trailingComma: 'none',
    useTabs: false,
    ...(options.format ?? {}),
    overrides: options.overrides ?? []
  }
}
