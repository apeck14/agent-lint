# ⚡ agent-lint

[![npm version](https://img.shields.io/npm/v/@apeck14/agent-lint)](https://www.npmjs.com/package/@apeck14/agent-lint)
[![CI](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@apeck14/agent-lint)](https://github.com/apeck14/agent-lint/blob/main/LICENSE)

**Fast linting and formatting for JavaScript and TypeScript.**

`agent-lint` gives developers, AI coding agents, and CI one `check` script.
It runs Oxlint, Oxfmt, and your configured type checker in parallel.

> In [Oxc's benchmarks](https://oxc.rs/docs/guide/benchmarks#linter), Oxlint ran **up to 100× faster than ESLint**
> and Oxfmt ran **35× faster than Prettier**.

- 🛡️ **Catch bugs before review.** Flag circular imports, missing React Hook dependencies, and stray `test.only` calls in Jest or Vitest.
- 🎯 **Keep diffs focused.** `fix --changed` applies lint fixes and formatting only to locally changed files.
- 🤖 **Save agent context.** `AGENTS.md` lists your repo's commands. The CLI shows up to 50 one-line findings by default.
- 🧹 **Clean up after refactors.** `deadcode` finds unused files, exports, and dependencies.

## 🚀 Get started

Run at the project or workspace root with **Node.js 22.18+**. Add `--dry-run` to preview changes.

```sh
npx --yes @apeck14/agent-lint@latest init
```

`init` detects **npm, pnpm, Yarn, or Bun**, pins the dev dependency, and adds typed configs and scripts.
It preserves custom scripts and configs, then shows how to run `doctor` and your first check.

<details>
<summary>🛠️ Migrating an existing project or workspace</summary>

- Before removing ESLint or Prettier, compare rules and ignores, then verify CI and Git hooks.
- If a script name is taken, use the name `init` reports, such as `agent:check`.
- `init` detects React, Next.js, Jest, and Vitest at the root. Verify settings for tools declared only in child packages.
- With TypeScript project references, use a root `typecheck` script that covers every project. `tsc --noEmit` can miss referenced projects.
- `init` creates missing `.gitattributes` and `CLAUDE.md` files. Put `<!-- agent-lint:preserve -->` in `AGENTS.md` to keep it unchanged.

</details>

## 🔁 From local edits to CI

| Task              | npm                                      | pnpm                                   |
| ----------------- | ---------------------------------------- | -------------------------------------- |
| Check local edits | `npm exec -- agent-lint check --changed` | `pnpm exec agent-lint check --changed` |
| Fix local edits   | `npm run fix -- --changed`               | `pnpm run fix --changed`               |
| Check the project | `npm run check`                          | `pnpm run check`                       |
| Find unused code  | `npm run deadcode`                       | `pnpm run deadcode`                    |

`--changed` includes staged, unstaged, and untracked files. Pass paths instead to exclude unrelated work.

> **Formatting sorts imports by default.** If startup depends on import order, set
> `createOxfmtConfig({ format: { sortImports: false } })` in your Oxfmt config before running `fix`.

Use the full project check in CI. Run tests separately. GitHub Actions displays findings as annotations.

<details>
<summary>🦊 GitLab CI</summary>

```yaml
agent-lint:
  image: node:24-bookworm-slim
  script:
    - npm ci
    - npm run check
```

`--changed` skips commits. To lint and check formatting on a merge request diff, use
`npm exec -- agent-lint check --since "$CI_MERGE_REQUEST_DIFF_BASE_SHA"`.
The job needs Git and [enough history](https://docs.gitlab.com/ci/runners/configure_runners/#shallow-cloning) to find the merge base.

</details>
