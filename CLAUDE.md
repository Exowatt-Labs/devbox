# Agent notes

## CI/CD

This repo runs its CI and its releases on **Roadrunner** (Exowatt's Woodpecker + Dagger CI, `.woodpecker/`): `ci.yaml` checks every PR and push to main; `release.yaml` builds the four SEA executables and publishes the GitHub Release when a `v*` tag is pushed (docs/RELEASE.md). Never use GitHub Actions here. Check builds with `gh rr status`, `gh rr watch`, `gh rr logs`, `gh rr rerun` (install: `gh extension install Exowatt-Labs/gh-roadrunner && gh alias set rr roadrunner --clobber`) — `gh run` only sees GitHub Actions. Console: https://cicd.apps.exowatt.com.
