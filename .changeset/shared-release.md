---
'mirakl-bridge': patch
---

The Docker image is built for `linux/arm64` as well as `linux/amd64`, and gets an `X.Y` tag next to `X.Y.Z` and
`latest`. It is now signed by the release workflow the bridge servers share, so `cosign verify` needs other options: see
"Docker" in the self-hosting guide. GitHub Releases carry an SBOM and the provenance bundle.
