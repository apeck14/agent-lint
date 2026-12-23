# Releasing

Use an unpublished stable version in `package.json`. Wait for [CI](workflows/ci.yml) on the exact `main` commit
to pass, then publish a GitHub Release at that commit with the matching `vX.Y.Z` tag. Only `main` runs the full
compatibility matrix. A tag push or prerelease skips npm publication.

If you release early, rerun the failed Publish job after CI passes. Keep the original tag and release.

The npm trusted publisher is tied to `apeck14/agent-lint` and [publish.yml](workflows/publish.yml).
Keep that mapping in sync if either name changes.
