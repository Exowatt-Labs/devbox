# Devbox releases

Devbox uses a tag-driven GitHub Releases workflow in the private
`Exowatt-Labs/devbox` repository. GitHub Actions validates the repository, builds a
Node 24 SEA executable on each supported runner, packages each executable, writes a
checksum manifest, and publishes one release for the tag.

## Artifact contract

Every release contains exactly these distribution files:

- `devbox-darwin-arm64.tar.gz`
- `devbox-darwin-x64.tar.gz`
- `devbox-linux-x64.tar.gz`
- `SHA256SUMS`
- `devbox-install.sh`

Each target archive contains exactly a `devbox` executable and a `README.md`. Mutagen
v0.18.1 is an external managed dependency and is never bundled in a Devbox archive.
The executable is built from the current platform's Node 24 binary with the bundled
CLI injected as a Node SEA blob; macOS artifacts receive an ad-hoc signature unless
`MAC_SIGN_IDENTITY` is supplied to the build.

## Cut a release

The terminal UX release is Devbox `0.2.4`. It adds deterministic private profile tmux
servers while retaining default-socket transition discovery and cleanup for sessions
created by older binaries. The release does not require a user tmux-config migration;
new servers use `-f /dev/null`, and existing shared servers are not rewritten.

Release from a clean `main` checkout after the normal CI checks are green:

1. Bump `version` in `package.json` and update `pnpm-lock.yaml` if the package metadata
   requires it.
2. Install with `pnpm install --frozen-lockfile`, then run the local validation and
   current-platform SEA smoke check described below.
3. Commit the version bump and merge it to `main` through the repository's normal
   review process.
4. From the merged `main`, create the matching semantic-version tag and push it:

   ```sh
   git checkout main
   git pull --ff-only origin main
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

The release workflow rejects a tag unless it matches `^v\d+\.\d+\.\d+$` and exactly
matches `v${package.json.version}`. A tag push starts verification, the three-platform
build matrix, artifact uploads, and the final GitHub Release creation with generated
notes.

For a local preflight, use:

```sh
bash -n scripts/devbox-install.sh
node config/scripts/check-release-tag.mjs v0.2.4
pnpm bundle
pnpm build:sea
```

Before promotion, manually verify a v0.2.4 shell on a tmux 3.4 host: the private
`devbox-<sha256(profile-id UTF-8).hex.slice(0,12)>` socket is used for a new session,
status/mouse/clipboard defaults are present, an existing default-socket session remains
attachable, and repeated `shell rm --all` removes only canonical and validated v0.1.5
sessions on both sockets. Never use `kill-server` or a wildcard as a release cleanup
step.

## Rollback

Releases are immutable and the installer accepts an explicit version. Roll back by
pointing users or automation at a prior release tag, then verify that prior archive's
checksum before installing it:

```sh
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/Exowatt-Labs/devbox/releases/download/vX.Y.Z/devbox-install.sh | DEVBOX_VERSION=vX.Y.Z sh
```

For a private release, authenticate with `gh auth login` or provide `GH_TOKEN` so the
installer can send the GitHub bearer header. Rollback does not remove Devbox state;
profiles, generations, Mutagen state, journals, and remote state remain available for
the selected binary to recover. Do not delete state as part of a release rollback.
