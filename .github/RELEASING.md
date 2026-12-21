# Releasing

Use an unpublished stable version in `package.json`. Once the commit is on `main`, publish a GitHub Release at that
commit with the matching `vX.Y.Z` tag. Pushing a tag alone or marking the release as a prerelease skips npm publication.

The npm trusted publisher is tied to `apeck14/agent-lint` and [publish.yml](workflows/publish.yml).
Keep that mapping in sync if either name changes.
