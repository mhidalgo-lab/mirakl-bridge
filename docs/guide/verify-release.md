# Verify a release

How to check that what you downloaded was built from this repository's source by its release workflow. The commands
below were run on 2026-12-23 against the published 0.8.0 and 0.8.1, with `npm` 11.16, `gh` 2.105 (signed in) and
`cosign` 3.1.7.

Releases are built by GitHub Actions. From 0.8.1 the workflow is the one the bridge servers share,
[`mhidalgo-lab/bridge-release`](https://github.com/mhidalgo-lab/bridge-release). Up to 0.8.0 it was this repository's
own. That changes who signs, so some commands differ by version.

## What exists for which version

| Check | Versions |
|---|---|
| npm registry signature | all |
| npm provenance | 0.1.0 and later |
| `SHA256SUMS` on the GitHub Release | 0.1.0 and later |
| GitHub attestation of the npm tarball | 0.1.0 and later |
| GitHub attestations of every release file, provenance bundle, SBOM file | 0.8.1 and later |
| Image signed with cosign | every published image: 0.3.0 to 0.5.0, and 0.8.0 and later |
| Image GitHub attestations (provenance and SBOM) | 0.8.1 and later |
| `linux/arm64` image | 0.8.1 and later |
| MCP Registry entry | 0.1.0 and later |

There is no image for 0.1.0, 0.2.0, 0.6.0 or 0.7.0.

The examples use two variables: the version you want, and the commit its tag points at.

```sh
VERSION=0.8.1
COMMIT=$(gh api "repos/mhidalgo-lab/mirakl-bridge/commits/v$VERSION" --jq .sha)
echo "$COMMIT"
```

Without `gh`: `git ls-remote https://github.com/mhidalgo-lab/mirakl-bridge "refs/tags/v$VERSION*"` (take the line
ending in `^{}` if there is one).

The checks below require the build to have run on `refs/heads/main` at that commit. A backport of an older minor runs
on its own branch: replace `refs/heads/main` with `refs/heads/release/x.y` (no backport has been released yet). If an
interrupted release was finished by a later run, its attestations name that run's commit, not the tag's: the check
then fails, and the run's history tells why. None of 0.1.0 to 0.8.1 needs that for npm or the release files.

## npm package

`npm audit signatures` checks the registry signature and the provenance attestation of every package installed in a
project. It checks what the registry published: it does not compare the files in `node_modules` with it, and it does
not tell you which repository or workflow built a package (the next step does). Run it in the project that installs mirakl-bridge, or in an empty one:

```sh
mkdir verify-npm && cd verify-npm
npm init -y
npm install --ignore-scripts --save-exact "mirakl-bridge@$VERSION"
npm audit signatures
cd ..
```

Expected for 0.8.0 and 0.8.1: `8 packages have verified registry signatures` and `7 packages have verified
attestations` (one dependency publishes no provenance). The exit code is 0. It does not cover a copy that `npx` keeps
in its own cache.

Then check that npm's provenance names this repository, its release workflow, `main` and the tag's commit. The command
fails (exit code not 0) if any of them differs:

```sh
curl -fsS "https://registry.npmjs.org/-/npm/v1/attestations/mirakl-bridge@$VERSION" |
  jq -e --arg commit "$COMMIT" '[.attestations[].bundle.dsseEnvelope.payload | @base64d | fromjson
    | .predicate.buildDefinition // empty]
    | length > 0 and all(.[];
      .externalParameters.workflow.repository == "https://github.com/mhidalgo-lab/mirakl-bridge"
      and .externalParameters.workflow.path == ".github/workflows/release.yml"
      and .externalParameters.workflow.ref == "refs/heads/main"
      and .resolvedDependencies[0].digest.gitCommit == $commit)'
```

It prints `true`. This reads the attestation; `npm audit signatures` is what verifies its signature.

## GitHub Release files

Download them and check the checksums:

```sh
mkdir "release-$VERSION" && cd "release-$VERSION"
gh release download "v$VERSION" --repo mhidalgo-lab/mirakl-bridge
sha256sum -c --strict SHA256SUMS
```

A checksum file on the same release only detects a damaged download. The attestation is what ties a file to the
build.

**0.8.1 and later.** Every file except the provenance bundle is attested:

```sh
failed=0
for f in "mirakl-bridge-$VERSION.tgz" "mirakl-bridge-$VERSION.cdx.json" server.json SHA256SUMS; do
  gh attestation verify "$f" --repo mhidalgo-lab/mirakl-bridge \
    --signer-workflow mhidalgo-lab/bridge-release/.github/workflows/release.yml \
    --source-ref refs/heads/main --source-digest "$COMMIT" || { echo "FAILED: $f"; failed=1; }
done
test "$failed" = 0
```

`gh` prints nothing on success when its output is not a terminal: the exit code is the answer, and the last line makes
it fail if any file did. `--signer-workflow` is
required. Without it, `gh` expects this repository to have signed and fails with
`Error: verifying with issuer "sigstore.dev"`.

The same check with the bundle from the release, instead of asking GitHub's attestation API:

```sh
gh attestation verify "mirakl-bridge-$VERSION.tgz" --bundle "mirakl-bridge-$VERSION.intoto.jsonl" \
  --repo mhidalgo-lab/mirakl-bridge --signer-workflow mhidalgo-lab/bridge-release/.github/workflows/release.yml \
  --source-ref refs/heads/main --source-digest "$COMMIT"
```

`mirakl-bridge-<version>.cdx.json` is the SBOM of the package (CycloneDX 1.7). In 0.8.1 it is covered as a file, by the
loop above. There is no separate SBOM attestation for the tarball in 0.8.1.

**Up to 0.8.0.** Only the tarball is attested, signed by this repository:

```sh
gh attestation verify "mirakl-bridge-$VERSION.tgz" --repo mhidalgo-lab/mirakl-bridge \
  --signer-workflow mhidalgo-lab/mirakl-bridge/.github/workflows/release.yml \
  --source-ref refs/heads/main --source-digest "$COMMIT"
```

The tarball is the same bytes as the one on npm. This prints the npm integrity of the downloaded file; compare it with
`npm view "mirakl-bridge@$VERSION" dist.integrity`:

```sh
echo "sha512-$(openssl dgst -sha512 -binary "mirakl-bridge-$VERSION.tgz" | base64 -w0)"
```

## Docker image

The image is `ghcr.io/mhidalgo-lab/mirakl-bridge`. It is public: `cosign` and `docker` need no login.

### Signature

**0.8.1 and later:**

```sh
cosign verify "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mhidalgo-lab/bridge-release/\.github/workflows/release\.yml@' \
  --certificate-github-workflow-repository mhidalgo-lab/mirakl-bridge \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-sha "$COMMIT"
```

The repository option matters: the shared workflow also signs other servers' images.

**0.3.0 to 0.8.0:**

```sh
cosign verify "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity https://github.com/mhidalgo-lab/mirakl-bridge/.github/workflows/docker.yml@refs/heads/main \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-sha "$COMMIT"
```

These images were built by a manual run on `main`, after the release, and the certificate names the commit of that run.
It is the tag's commit for 0.3.0, 0.4.0 and 0.8.0. For 0.5.0 it is not: use `COMMIT=4d863df2190b7c467b093737ab2334c58de31b6c`
(its BuildKit provenance names the tag's commit as the source).

Without cosign installed, run its official image, pinned by digest, in place of `cosign`:

```sh
docker run --rm ghcr.io/sigstore/cosign/cosign:v3.1.7@sha256:14c59b6bf8c81a92558aef3628978860e0ca4997797cff8d1bb363d61266134d \
  verify "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mhidalgo-lab/bridge-release/\.github/workflows/release\.yml@' \
  --certificate-github-workflow-repository mhidalgo-lab/mirakl-bridge \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-sha "$COMMIT"
```

If the container cannot reach the registry (`TLS handshake timeout`), Docker's network MTU may be larger than the
host's. On Linux, `docker run --rm --network host ...` avoids it.

### Build attestations (0.8.1 and later)

```sh
gh attestation verify "oci://ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" --repo mhidalgo-lab/mirakl-bridge \
  --signer-workflow mhidalgo-lab/bridge-release/.github/workflows/release.yml \
  --source-ref refs/heads/main --source-digest "$COMMIT"
gh attestation verify "oci://ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" --repo mhidalgo-lab/mirakl-bridge \
  --signer-workflow mhidalgo-lab/bridge-release/.github/workflows/release.yml \
  --source-ref refs/heads/main --source-digest "$COMMIT" \
  --predicate-type https://cyclonedx.org/bom
```

The first checks the SLSA provenance, the second the SBOM.

Images up to 0.8.0 have no GitHub attestation (`gh` answers `HTTP 404`). They carry BuildKit provenance and an SPDX
SBOM inside the signed image index, so the cosign signature covers their digests. Read them with:

```sh
docker buildx imagetools inspect "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" --format '{{json .Provenance}}'
docker buildx imagetools inspect "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" --format '{{json .SBOM}}'
```

For 0.8.1 and later these two print `{}`: the attestations are the GitHub ones above.

### Pin the digest

A tag can be moved; a digest cannot. Read the digest, verify it, and run that:

```sh
DIGEST=$(docker buildx imagetools inspect "ghcr.io/mhidalgo-lab/mirakl-bridge:$VERSION" --format '{{.Manifest.Digest}}')
echo "$DIGEST"
```

Then use `ghcr.io/mhidalgo-lab/mirakl-bridge@$DIGEST` in the `cosign verify` command above and in your deployment.
`X.Y` and `latest` move with releases.

## MCP Registry

The registry stores no signature of ours. The `io.github.mhidalgo-lab/*` namespace belongs to the GitHub owner
`mhidalgo-lab`: a workflow of any repository of that owner can publish to it, not only this one. Check that the entry
points at the npm package and version you verified. The command fails if there is no entry or it names something else:

```sh
curl -fsS "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mhidalgo-lab%2Fmirakl-bridge/versions/$VERSION" |
  jq -e --arg v "$VERSION" '.server | .name == "io.github.mhidalgo-lab/mirakl-bridge" and .version == $v
    and (.packages | length) > 0
    and all(.packages[]; .registryType == "npm" and .identifier == "mirakl-bridge" and .version == $v)'
```

It prints `true`.

Backports of older minors are not listed there.

## What these checks do not show

They show where an artifact was built and from which commit. They do not show that the code is safe. The GitHub
Releases are not immutable (`gh release verify` finds no release attestation), so rely on the attestations, not on the
release page. The Cloudflare Worker is deployed from source and is not a published artifact.
