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

The next release is Devbox `0.2.17`. The latest published release and tag are `v0.2.16`.
The release number must advance from the latest published tag, not be chosen by blindly
incrementing or trusting `package.json`.

Before changing version metadata, verify the publication boundary with authenticated
GitHub state:

```sh
gh release view --repo Exowatt-Labs/devbox --json tagName --jq .tagName
```

For this cut it must report `v0.2.16`. If it reports a newer tag, stop and recalculate
the next version from that tag. Only after that check set both `package.json` and
`src/cli/version.ts` to `0.2.17`; the package value alone is not enough because the
binary's `--version` output reads `DEVBOX_VERSION`.

Devbox `0.2.17` stops passing a default `--max-staging-file-size` (formerly 100 MB) when
creating Mutagen sessions. Mutagen does not skip over-cap files; it aborted their staging
and retried the full transfer every cycle, so any large artifact in a sync root never
converged and stretched every cycle. Sessions created by `<= 0.2.16` keep the cap until
the profile is disabled and paired again.

Release from a clean `main` checkout after the normal CI checks are green:

1. Set `version` in `package.json` and `DEVBOX_VERSION` in `src/cli/version.ts` to
   `0.2.17`; update `pnpm-lock.yaml` only if package metadata requires it.
2. Install with `pnpm install --frozen-lockfile`, then run the local validation and
   current-platform SEA smoke check described below.
3. Commit the version bump and merge it to `main` through the repository's normal
   review process.
4. From the merged `main`, create the matching semantic-version tag and push it:

   ```sh
   git checkout main
   git pull --ff-only origin main
   git tag v0.2.17
   git push origin v0.2.17
   ```

The release workflow rejects a tag unless it matches `^v\d+\.\d+\.\d+$` and exactly
matches both `v${package.json.version}` and the `DEVBOX_VERSION` constant. A tag push
starts verification, the three-platform build matrix, artifact uploads, and the final
GitHub Release creation with generated notes.

For a local preflight, use:

```sh
bash -n scripts/devbox-install.sh
node config/scripts/check-release-tag.mjs v0.2.17
pnpm bundle
pnpm build:sea
```

Before promotion, manually verify a v0.2.17 shell on a tmux 3.4 host: the private
`devbox-<sha256(profile-id UTF-8).hex.slice(0,12)>` socket is used for a new session,
status/mouse/clipboard defaults are present, an existing default-socket session remains
attachable, and repeated `shell rm --all` removes only owned canonical and validated
v0.1.5 sessions on both sockets. Verify `shell rm this` requires the inherited current
session and removes only that exact owned session; verify `shell rm --unattached` removes
only sessions observed detached (`session_attached=0`) and skips attached/unknown races.
Capture the local OSC 9998 attach and detach frames in a TTY, verify
`DEVBOX_TERMINAL_MARKERS=0` suppresses them, exercise human output in a TTY plus
`NO_COLOR=1` and `TERM=dumb`, and verify both `devbox --version` and `db --version`
report `0.2.17`. Also kill the SSH transport of an attached shell from another terminal
(for example, `pkill -f 'ssh -t.*devbox'`) and confirm the in-place reconnect prompt
successfully re-attaches to the same session. Run `devbox shell reconnect --all --dry-run`
and confirm detached sessions appear with the correct action column. Never use
`kill-server` or a wildcard as a release cleanup step.

## Rollback

Releases are immutable and the installer accepts an explicit version. Roll back by
pointing users or automation at a prior release tag, then verify that prior archive's
checksum before installing it:

```sh
gh release download vX.Y.Z --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | DEVBOX_VERSION=vX.Y.Z sh
```

With GitHub CLI unavailable, use an authenticated GitHub browser/API client to download
the private `devbox-install.sh` asset for `vX.Y.Z` and save it as
`./devbox-install.sh`. A bare private-release URL, including one sent with a token
header, returns 404. Then run it with the release-read token:

```sh
export GH_TOKEN='<release-read-token>'
DEVBOX_VERSION=vX.Y.Z sh ./devbox-install.sh
```

Rollback does not remove Devbox state; profiles, generations, Mutagen state, journals,
and remote state remain available for the selected binary to recover. Do not delete
state as part of a release rollback.
