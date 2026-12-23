# ⚡ agent-lint

[![npm version](https://img.shields.io/npm/v/@apeck14/agent-lint)](https://www.npmjs.com/package/@apeck14/agent-lint)
[![CI](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml)

One `check` script for Oxlint, Oxfmt, and optional project-wide type checking. Run `deadcode` separately
after changing modules or dependencies to find unused files, exports, and packages with Knip.

## Install or upgrade

Run from the project or workspace root with **Node.js 22.18+**. Append `--dry-run` to preview changes.

```sh
npx --yes @apeck14/agent-lint@latest init
```

`init` pins an exact dev dependency using your package manager. It preserves custom configs and scripts.
Use the script names it reports, such as `agent:check` when `check` is taken. In workspaces, verify framework
and test runner settings for tools declared only in child packages.

`init` can create `.gitattributes` and `CLAUDE.md`. To manage `AGENTS.md` yourself, put
`<!-- agent-lint:preserve -->` anywhere in it before running `init`.

## Keep fixes scoped

Check edited files together, for example `pnpm exec agent-lint check src/a.ts src/b.ts`. Fix only affected
files and recheck them. The full `check` script can also run project-wide TypeScript checks.

`fix --changed` rewrites **whole files** with staged, unstaged or untracked edits. For a narrower selection,
pass paths or quoted globs such as `"src/**/*.{ts,tsx}"`. Route segments like `[id]` are literal.
Missing paths, unmatched globs and `!` exclusions fail before writes.

Even named imports can depend on initialization order. To opt back into sorting, use
`createOxfmtConfig({ format: { sortImports: { sortSideEffects: false } } })`.
Svelte formatting is opt-in via `format: { svelte: true }`.

## TypeScript

`check --typecheck` runs your project's custom `typecheck` script through its package manager.
For plain `tsc --noEmit` without hooks, it runs declared local TypeScript **5.6+** directly against
the root `tsconfig.json`. Appending `--pretty false` or `--noCheck false` keeps this shortcut.
With no script it also supports `jsconfig.json`.
Direct checks override `noCheck` and disable emit. Run `doctor` to spot a standalone script that skips type errors.

Paths and Git filters only narrow linting and formatting. For project references, provide a root
`typecheck` script that checks every project. A root `tsc --noEmit` can miss referenced projects.

For [type-aware lint rules](https://oxc.rs/docs/guide/usage/linter/type-aware) such as
`typescript/no-floating-promises`, install `oxlint-tsgolint@7.1.2000` as a root dev dependency and add
`typeAware: true` to your existing `createOxlintConfig` options. Keep `--typecheck` for compiler errors.

## CI and automation

Run the full `check` script in CI. `--changed` skips commits. For a targeted check, use
`agent-lint check --since <ref>` with enough Git history to find the merge base. This includes local edits.

Exit code `1` means findings and `2` means a usage or execution error. The default preview spreads 50 findings
across files and rules, reserving space for compiler errors. Setup failures stay visible even if they exceed
`--max-diagnostics`. Agent text groups repeated findings. Use `--format json --no-diagnostic-limit` for every
location with its full message.
