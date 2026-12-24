# Changesets

A changeset names the packages that a change affects and how their versions move. The release workflow turns the pending changesets into a release pull request.

Add one by hand with `bun run changeset`. On a pull request, the Generate Changeset workflow writes one from the commits that start with `feat:`, `fix:`, `perf:` or `refactor:`.

The native bundler and its platform packages are one fixed group, so they always share a version. [packages.mjs](../packages/bundler/native/packages.mjs) writes that group into `config.json`.
