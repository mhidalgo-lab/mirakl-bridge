# Changesets

Every pull request that changes the published `mirakl-bridge` package adds a changeset:

```sh
pnpm changeset
```

See [docs/dev/releasing.md](../docs/dev/releasing.md).

Runtime dependency updates (Renovate merges them without a changeset) need none: once the current version is released,
the release workflow opens the version PR for them and lists them in the changelog (see "Dependency updates release
themselves" in the releasing guide). Write one by hand only for a change to a transitive dependency that users should
know about.
