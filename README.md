# ⚡ agent-lint

[![npm version](https://img.shields.io/npm/v/@apeck14/agent-lint)](https://www.npmjs.com/package/@apeck14/agent-lint)
[![CI](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml)

One `check` script for Oxlint, Oxfmt, and optional project-wide type checking. Run `deadcode` separately
after changing modules or dependencies to find unused files, exports, and packages with Knip.

## Set up or migrate

From the project or workspace root with **Node.js 22.18+**, use `npx @apeck14/agent-lint@latest init --dry-run`
to preview setup. For a centrally approved version, install it first and run the local CLI instead.

```sh
pnpm add -D -E @apeck14/agent-lint@1.1.0
pnpm exec agent-lint init --dry-run
```

Remove `--dry-run` to apply. `init` adds missing Oxlint and Oxfmt configs and three scripts
(`check`, `fix`, `deadcode`). It preserves custom scripts and may use names like `agent:check`.
It requests an exact dev dependency only when absent. **Upgrade existing installs through your package manager.**

- Compare existing rules and ignores before retiring old tools. Verify framework and test settings in workspaces.
- Unused disable comments warn because ESLint may still need them. To phase in other rules, use
  `createOxlintConfig({ rules: { 'typescript/no-explicit-any': 'warn' } })`. Warnings pass unless
  Oxlint's `options.denyWarnings` or `options.maxWarnings` makes them fail.
- Check for newly included source paths. Directories named `build`, `coverage`, `dist`, `out`, `output` and `vendor`
  are skipped at the root and directly inside `apps/*` and `packages/*`. Use `ignores` in both factories for other
  generated paths or to restore source, for example `ignores: ['!coverage/**']`.

## Keep fixes scoped

`init` leaves Git settings and agent instructions alone. For agents, consider this short workflow.

> Check edited files together with `agent-lint check <paths>`. Only run `agent-lint fix <paths>` where needed,
> then recheck. Finish with the full check script and relevant tests.

Strict equality is required except against literal `null`. Use `value != null` to check for presence or
`value ?? fallback` to supply a default. Both preserve `0`, `false` and `''`. Use strict checks to distinguish
`null` from `undefined`.

`fix --changed` rewrites **whole files** with staged, unstaged or untracked edits. For a narrower selection,
pass paths or quoted globs such as `"src/**/*.{ts,tsx}"`. Route segments like `[id]` are literal.
Missing paths, unmatched globs and `!` exclusions fail before writes.

Formatting preserves `package.json` key order. To restore sorting while keeping script order, set
`format: { sortPackageJson: { sortScripts: false } }` in `createOxfmtConfig`.
Oxfmt follows `.editorconfig` line endings and otherwise uses LF. For CRLF, set `end_of_line = crlf`
in `.editorconfig` or override it with `format: { endOfLine: 'crlf' }`.

Even named imports can depend on initialization order. To opt back into sorting, use
`createOxfmtConfig({ format: { sortImports: { sortSideEffects: false } } })`.
Use `tailwind: true` for class attributes or list functions explicitly with `tailwind: { functions: ['cx'] }`.
Avoid sorting arguments to order-sensitive helpers such as `twMerge`. Svelte formatting uses `format: { svelte: true }`.

## TypeScript

`check --typecheck` runs your project's custom `typecheck` script through its package manager.
For plain `tsc --noEmit` without hooks, it runs declared local TypeScript **5.6+** directly against
the root `tsconfig.json`. Appending `--pretty false` or `--noCheck false` keeps this shortcut.
Without a script, direct checks also support older compilers (tested with 5.5.4) and `jsconfig.json`.
They disable emit and override `noCheck` where supported. Run `doctor` to spot a script that skips type errors.

Paths and Git filters only narrow linting and formatting. For project references, provide a root
`typecheck` script that checks every project. A root `tsc --noEmit` can miss referenced projects.

For [type-aware lint rules](https://oxc.rs/docs/guide/usage/linter/type-aware) such as
`typescript/no-floating-promises`, install `oxlint-tsgolint@7.1.2000` as a root dev dependency and add
`typeAware: true` to your existing `createOxlintConfig` options. Keep `--typecheck` for compiler errors.

To review redundant guards in strict projects, try `rules: { 'typescript/no-unnecessary-condition': 'warn' }`.
Without `noUncheckedIndexedAccess`, this can flag necessary checks on missing array or dictionary entries.

## CI and automation

Run the full `check` script in CI. `--changed` skips commits. For a targeted check, use
`agent-lint check --since <ref>` with enough Git history to find the merge base. This includes local edits.

Exit code `1` means a failed check and `2` means a usage or execution error. The default preview spreads 50 findings
across files and rules, prioritizing errors over warnings. Setup failures stay visible even if they exceed
`--max-diagnostics`. Agent text groups repeated findings. Use `--format json --no-diagnostic-limit` for every
location with its full message.
