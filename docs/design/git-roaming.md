# Git roaming for the standalone Devbox CLI

**Status:** decision-complete design and implementation plan
**Target repository:** `Exowatt-Labs/devbox`
**Baseline:** `main` at `v0.1.8` (`ebf0792`)
**Scope of this change:** design documentation only. This document does not change the
product, profile schema, or version.

## Executive decision

Git roaming will use a **working-tree-only Mutagen profile** rooted at the entire
`~/exowatt` tree and two already-real clone sets:

- Mac: `/Users/felipearce/exowatt`;
- VM: `/home/felipe/exowatt`.

Every repository's `.git` metadata remains private to the clone set where it was
created. It is never included in the ordinary two-way sync. The profile has one
whole-profile Git mutation authority, initially `local`. The authority side has its
`.git` directories unparked and may run Git mutations. The passive side has each
`.git` directory atomically renamed to `.git.devbox-parked`; normal Git therefore fails
closed, while a Devbox-managed read-only Git proxy can still run reads against the
parked directory. Handoff moves the private metadata state, not the metadata bytes,
from one side to the other.

This is intentionally not a claim that two independent `.git` stores become one
replicated Git store. The current branch/commit required for a handoff is published to
the repository's configured `origin`; the passive clone fetches it and reconstructs its
private branch and index. Local-only branches, reflogs, stashes, and unpushed objects
remain private to the side that created them. Handoff refuses to proceed when the
current branch cannot be fetched from `origin`.

The existing epoch/witness module supplies the crash-resumable state machine. The
existing sync supervisor supplies the flush, pause, verify, and resume barriers. Phase 1
wires those two pieces to a concrete park/unpark controller and to the currently blocked
`devbox handoff` command. It does not attempt unsupervised `.git` replication.

## Problem and scope

Today the standalone CLI creates a safe hot working-file session with VCS ignored. A
mirror can therefore contain source files but no `.git`, making it impossible to commit,
branch, pull, or push from the mirror. Felipe's actual workspace is not a small project:
it is the full `/Users/felipearce/exowatt` superrepo (111 top-level directories, 92
independent Git repositories, approximately 235,000 files and 20 GB with tuned
ignores). Felipe edits on the Mac and runs many agents on the VM; those agents must be
able to commit, push, and create branches.

The requested roaming behavior is profile-style, Mutagen two-way-safe working-file sync
between the two existing clone sets. The profile must preserve the safety properties
that caused `.git` to be excluded in the first place:

1. an interrupted handoff cannot leave both sides believing they own Git mutation;
2. a branch switch or commit on one side cannot silently turn the other side's unrelated
   private index into authoritative state;
3. conflicts remain visible rather than being resolved by timestamps or last-writer
   wins; and
4. credentials, caches, generated artifacts, databases, sockets, worktrees, and other
   unsuitable data do not enter the hot working-file channel.

The design is for the standalone Devbox CLI and its current local-control/remote-host
shape. `devbox handoff` is invoked from the paired control machine; the remote side's
agents use the ordinary Git binary when the VM owns the profile. A future bidirectional
control-plane mode is not a Phase 1 dependency.

## Measured constraints and facts

The scale probe at
`/Users/felipearce/exowatt/reports/partials/2026-08-30/devbox-extraction/scale-probe.md`
measured Mutagen 0.18.1 against the superrepo with `--ignore-vcs`:

| Measurement | Result | Design consequence |
| --- | --- | --- |
| Files | 235k | A full-tree profile is within the tested entry scale; do not multiply it into 92 sync sessions. |
| Propagation | p50 174 ms, p95 275 ms | Working-file edits can remain hot; handoff must wait for a barrier, not sleep a fixed interval. |
| Churn | 200/200 files delivered, zero conflicts | Two-way-safe is appropriate for the portable working tree, but Git metadata still needs authority fencing. |
| Resident memory | approximately 0.7 GB | One root session is preferable to per-repository supervisors. |
| Initial seed | approximately 55 minutes | This is an adoption/first-seed cost only. A normal handoff must not reseed the workspace. |
| VM storage | +150 GB expansion in progress | Profile creation must check free space and retain a reserve; do not start until the expansion is visible. |

The VM already has the important prerequisite: a real clone set at
`/home/felipe/exowatt`, with 92 repositories and per-repository `.git` directories,
refreshed additively by `~/exowatt/sync-exowatt-workspace.sh`. That script is useful for
repairing a missing clone set before profile creation, but it is not the roaming
protocol: it is additive, one-way, uses a tracked-file restore pass, and repairs
relocated pointers. It must not run concurrently with Mutagen two-way sync.

## Studied prior art and current implementation boundary

### The authority module in this repository

`src/core/authority/` is an extracted authority contract, not a working Git-roaming
feature:

- `devbox-authority-witness.ts` defines checksummed `host-local` and `peer-observed`
  witnesses, the `prepared` → `quiesced` → `checkpointed` → `reconciled` → `verified`
  → `committed` stages, split/corrupt witness errors, and operation-envelope helpers.
- `devbox-authority-epoch.ts` defines `DevboxAuthorityEpochManager`. It creates a
  monotonic sequence and a candidate owner, journals each stage, asks registered
  managed writers to quiesce, verifies an optional state fingerprint, writes both
  witnesses, and recovers an interrupted transition by either completing an already
  committed witness or rolling back an earlier stage.
- The manager explicitly documents **cooperative fencing**, not an OS lock. A same-user
  shell can still write files or run Git. A stale managed epoch is rejected; an
  unmanaged write is detected as drift only when a later fingerprint or inventory sees
  it.
- `devbox-git-inventory.ts`, `devbox-git-shadow.ts`, and
  `devbox-git-reconciler.ts` contain extracted inventory/checkpoint/shadow/reconcile
  contracts and unit tests. They are not called by the current CLI and do not make a
  two-way `.git` sync safe by themselves.
- `DevboxAuthorityEpochManager.recover()` currently reasons about journals and witness
  records, not filesystem parking. Phase 1 must add an idempotent Git-roaming recovery
  adapter around it; it must not assume that a `committed` witness automatically means
  that a `.git` rename or sync resume completed.

### Historical extraction lineage

The read-only extraction history confirms the intent and boundary:

- `8cc373a0cf` (`feat(devbox): T-001..T-004 slice-1 devbox contracts, provisioning,
  sync, credentials, authority epochs`) introduced the epoch and witness contracts and
  tests under `src/main/devbox/authority/`.
- `1f0dea880e` (`feat(devbox): complete T-004 authority handoff; split 5 files that
  suppressed max-lines`) split the Git inventory, shadow, and reconciler contracts into
  separately testable files. The code describes checkpoint/reconcile evidence; it does
  not copy `.git` in a hot sync.
- `31a5095af1` (`Decouple Devbox and retain interop contracts`) retained those modules
  as interop contracts when Devbox became standalone. It did not add a handoff IPC
  implementation.
- The lineage operator reference at `8e1593ae22` states that
  `.git` is excluded from ordinary hot sync, that authority is cooperative, and that
  handoff is intended to run `prepare -> quiesce -> checkpoint -> reconcile -> verify
  -> commit-epoch -> resume`. It also explicitly says the current CLI has no handoff,
  witness, or conflict-resolution surface.

The current standalone repository preserves that boundary. In particular:

- `src/shared/devbox-ipc.ts` has status/start/disable/execution channels but no
  `devbox:handoff` channel.
- `src/cli/specs.ts` registers `handoff` as blocked, and `src/cli/operations.ts` maps it
  to `DEVBOX_BLOCKED_OPERATIONS`.
- `src/cli/handlers.ts` routes `devbox git` to a remote terminal with `git` argv; it
  does not inspect authority and does not provide a passive-side read proxy.
- `src/core/devbox-orchestrator-actions.ts` turns only `portable-working` and
  `portable-declarative` classes into hot sync requests. The Git-durable class is not
  a hot request.
- `src/sync/devbox-sync-exclusions.ts` excludes `.git`, common VCS metadata, secrets,
  caches, generated output, databases, and sockets. The Mutagen request combines the
  profile exclusions with each portable class's exclusions.
- `src/sync/devbox-sync-supervisor-runtime.ts` already exposes `flush`, `pause`,
  `verify`, and `resume`. The disable path in
  `src/sync/devbox-sync-supervisor-disable.ts` demonstrates the required flush → pause
  ownership check, then terminates sessions. Handoff must use flush → pause and **must
  not** terminate the session.
- `docs/devbox.md` is the current public contract: profile state is under
  `$HOME/.local/state/devbox`, remote durable state is under the remote Devbox state
  root, `devbox sync` starts/resumes supervision, `devbox disable` flushes and pauses
  before termination, and the current `devbox handoff` name is blocked.

This design fills that explicit gap. It does not reinterpret the extracted shadow or
reconciler tests as proof that `.git` can be replicated unsupervised.

## Decision 1: topology — sync working trees into two real clone sets

### Decision

Use one Mutagen `two-way-safe` profile session rooted at the whole superrepo. Its
logical root is the portable working tree; every `.git` and `.git.devbox-parked`
directory is excluded. The Mac and VM each retain the clone-set metadata they already
own. The profile is separate from existing Devbox profiles and from the old additive
workspace script.

The unit of authority is the profile, not an individual repository. The unit of
inventory is each repository discovered recursively under the root, including
initialized nested repositories and submodules that pass the Phase 1 preflight.

### Why this wins over two-way `.git` sync

Two-way `.git` sync is explicitly rejected. Git metadata is a database of refs,
objects, index state, locks, worktree administration, reflogs, hooks, alternates, and
host-specific configuration. Mutagen can preserve file conflicts, but it cannot merge
or serialize two Git databases. A two-way `.git` session would make simultaneous
commits, ref locks, index writes, garbage collection, and branch switches ordinary file
conflicts; a conflict resolver cannot safely infer a Git operation. A last-writer
choice can lose commits or leave an index referring to an object absent on the winning
side. No future phase may turn `.git` into an unsupervised hot sync.

The real-clone-set topology has a bounded, explicit failure mode: the passive clone's
metadata is stale/private until a controlled handoff. Working-tree bytes are still
live, and the handoff adopts the current branch/commit only after a clean-tree and
origin-availability check. This is safer than pretending the private indexes and refs
are one object.

### Concrete topology failure modes and handling

| Event | What actually happens | Phase 1 response |
| --- | --- | --- |
| Branch switch on side A | The switch changes A's working-tree bytes. B's private `.git` still names its old branch, so the synced B tree appears massively dirty or inconsistent. | B is passive and parked, so no normal Git mutation can act on that mismatch. Handoff requires A's current branch to be named, clean, published, and fetchable; it updates B's private ref/index to that exact commit and verifies the tree without a destructive checkout. |
| Simultaneous commits | Only the unparked authority side can use ordinary Git. The passive side's normal Git fails because there is no `.git`; a same-user `--git-dir=.git.devbox-parked` bypass remains possible. | Managed writers carry the epoch and are rejected when stale. A raw bypass is not OS-fenced; the next inventory/fingerprint blocks handoff and preserves both private stores. A split witness blocks rather than choosing a winner. |
| Index drift | The index is private and is never synced. Staged state on A cannot become staged state on B by copying working files. | Default handoff policy is strict: every included repository must have no staged, unstaged, untracked, conflict, active operation, or detached-HEAD state. Commit or stash before handoff. The target index is rebuilt from the published target commit; Phase 2 may preserve staged state. |
| Untracked/ignored asymmetry | `.gitignore` affects Git status, not Mutagen. A gitignored file is still synced unless the profile excludes it; a globally excluded path is not synced even if Git tracks it. | The profile overlay is authoritative and listed below. There is no tracked-file restore pass. Tracked files under a roaming exclusion are a preflight error, not a hidden exception. `.gitignore` files themselves are portable tracked files and must be clean at handoff. |
| `.worktrees/` | Linked worktrees have `.git` files and private admin pointers whose absolute paths differ between Mac and VM. Their contents are not part of the portable main clone-set contract. | Exclude every `.worktrees/` directory and reject any included repository with a non-prunable linked worktree other than its primary worktree. Agents must run from the primary clone for roaming work. Worktree replication is Phase 2+ only. |
| Submodules | A parent repository records a gitlink while each initialized submodule has its own private `.git` and potentially its own branch/index. An uninitialized submodule has no content to roam. | Preflight recursively inventories `.gitmodules`. Phase 1 requires initialized submodules to appear as repo units on both sides and requires parent gitlinks and child HEADs to be clean/consistent. An uninitialized submodule blocks a roaming profile; it is never silently treated as an ordinary directory. The observed `EMS` checkout has nine configured submodules and currently reports them uninitialized, so it must be initialized or excluded before adoption. |

The strict clean policy is deliberate. It sacrifices handing off a half-staged edit in
exchange for never claiming that an index survived when only working-tree bytes moved.
A user can commit the work, push the current branch, and hand off; a stash remains
safe on its originating private clone and is available when authority returns to that
side.

## Decision 2: authority scope, state, display, and enforcement

### Scope: one epoch for the whole profile

Phase 1 has exactly one authority state for `exowatt-roam`, with owner `local` or
`remote`. It gates all Git metadata mutations and all Devbox-managed destructive
reconciliation across the 92-repository manifest. Reads are free on either side: a
passive-side read is served by `devbox git` against the parked private store (the
parking mechanism changes the invocation, not the read authorization). A plain raw
`git status` on the parked side is intentionally unavailable because that is the cheap
mutation boundary; it is not an authority denial of `status`/`log`/`diff` semantics.

Per-repository authority is deferred. Ninety-two independently changing epochs would
need a manifest, 92 handoff decisions, cross-repository ordering, submodule parent/child
coordination, and a UI that explains a mixed state. It would still not solve a branch
switch that changes several repositories together. Whole-profile authority is one
manageable witness pair and matches the user's handoff intent. Phase 2 can add
per-repository leases after observing real usage; it must not silently mix scopes in
Phase 1.

The mutation set includes `add`, `commit`, `checkout`, `switch`, `restore` when it
writes, `reset`, `merge`, `rebase`, `cherry-pick`, `revert`, `stash`, `clean`, branch or
tag creation/deletion, ref updates, `fetch`, `pull`, `push`, `gc`, `repack`, worktree
administration, and submodule updates. Reads include `status`, `diff`, `log`, `show`,
`rev-parse`, `ls-files`, `branch --list`, `tag --list`, `cat-file`, and `ls-remote`.
The allowlist is implemented in the managed proxy; unknown or ambiguous Git commands
fail closed rather than being guessed from a denylist. A raw Git process on the
unparked authority side remains possible because that is how existing VM agents work.

### State: local journal plus a remote marker

The profile state is not put in the portable root. Phase 1 stores:

- local host state and the operation journal at
  `$DEVBOX_STATE_ROOT/profiles/<profile-id>/git-roaming/`;
- a host-local checksummed witness beside that journal;
- a peer-observed checksummed marker at the remote Devbox state root,
  `$HOME/.local/state/devbox/<profile-id>/git-roaming/peer-marker.json` (the remote
  path follows the existing `docs/devbox.md` contract); and
- a manifest containing the relative repository path, metadata shape, current branch,
  HEAD, manifest digest, submodule/worktree classification, and last passive-refresh
  receipt.

The marker is written through the already-approved SSH identity, never through Mutagen.
It records the profile ID, epoch, owner, transition ID/stage, manifest digest, and
checksum. The two witnesses must agree on transition, effective epoch, stage, and
state fingerprint. A missing, corrupt, or split pair blocks `handoff`, `pair`, and
managed mutation; timestamps never expire authority and never elect a new owner.

The park name is fixed by the profile contract: `.git.devbox-parked`. Parking is an
atomic same-filesystem rename of the repository's `.git` directory (or `.git` file for
an explicitly supported primary clone shape) to that name. It is never copied. The
profile excludes both names, so a parked metadata directory cannot propagate or appear
as portable working data. The implementation must refuse to park a linked-worktree
`.git` file until its primary-worktree classification has been verified.

### Display: `devbox status`

`devbox status --json` gains a `gitRoaming` block; the human form prints the same key
facts without hashes or secret paths:

```json
{
  "gitRoaming": {
    "enabled": true,
    "topology": "working-tree-only",
    "authorityScope": "profile",
    "owner": "local",
    "epochSequence": 12,
    "epoch": "authority:exowatt-roam:12:local:<opaque>",
    "transition": "idle",
    "witnesses": "agree",
    "repositories": 92,
    "manifest": "verified",
    "localGit": "active",
    "remoteGit": "parked",
    "dirtyRepositories": 0,
    "unpublishedRepositories": 0,
    "passiveRefresh": "fresh",
    "syncBarrier": "running",
    "fence": "cooperative"
  }
}
```

`status` reports `candidate`, `quiesced`, `reconciling`, `committed`, or `blocked` during
an in-progress/recovered transition, plus the blocking repository and reason. It
reports cached passive-refresh age and manifest digest; it does not silently perform a
55-minute seed. `--json` is the incident record. Human output must clearly say
“private `.git` metadata; working-tree-only sync” so a green sync line is not mistaken
for Git metadata replication.

### Enforcement: park plus managed read proxy, not chmod

The strongest cheap Phase 1 mechanism is:

1. active side: `.git` is present and normal Git works;
2. passive side: `.git` is renamed to `.git.devbox-parked`, so ordinary `git` reports
   “not a git repository”;
3. `devbox git --path ... -- <read-only argv>` on a passive side invokes Git with
   `--git-dir=<repo>/.git.devbox-parked`, `--work-tree=<repo>`, and
   `GIT_OPTIONAL_LOCKS=0`; and
4. the managed proxy allows only the explicit read operation set. Mutation argv is
   rejected with the current epoch and owner in the error.

This is advisory-with-teeth, not a kernel security boundary. A same-user process can
write the working tree or explicitly pass `--git-dir=.git.devbox-parked`. The controller
must detect that through repository inventory, tree/HEAD fingerprints, and witness
verification, then block the next handoff. It must never claim to fence arbitrary
processes.

`chmod a-w` was considered and rejected as the primary mechanism. The local prototype
below showed that it allows some reads but makes Git's optional index refresh and all
normal index/ref writes fail. `GIT_OPTIONAL_LOCKS=0` makes a read-only status safer but
is not a universal mutation fence; it also does not make a passive directory cease to
look like a repository. Parking gives a visible, reversible boundary and does not
corrupt or relocate Git's object database. The implementation must restore the original
name and permissions exactly, using atomic renames and a durable transition record.

## Decision 3: handoff protocol

The command is:

```bash
devbox handoff --profile exowatt-roam --to local
devbox handoff --profile exowatt-roam --to remote --json
```

It is idempotent by operation key. Repeating a completed request returns the committed
epoch; repeating an interrupted request invokes recovery. There is no force flag in
Phase 1. A stale witness, dirty repository, unavailable SSH path, sync conflict, or
unpublished current branch is a refusal, not a prompt to choose a winner.

### Exact sequence

The controller executes this sequence, with each step journaled and reflected in both
witnesses:

1. **Prepare.** Load the profile and manifest; verify the two witnesses agree; verify
   the requested target differs from the current owner; take the current epoch as
   `expectedEpoch`; verify that no previous handoff is pending. Register the Git
   controller and sync supervisor as managed writers.
2. **Quiesce writers.** Stop new Devbox-managed Git mutations, agent launches, and
   destructive operations carrying the old epoch. Existing writers acknowledge only
   after they are idle. A writer timeout leaves the old owner in force.
3. **Flush the working tree.** Call the supervisor's existing `flush()` for every
   app-owned backend. Poll/observe until no session is transferring or staging, the
   status is fresh, and conflict count is zero. This is a Mutagen barrier, not a
   fixed sleep.
4. **Pause sessions.** Call the existing supervisor `pause()` for every owned session
   and verify every session reports `paused`. Do not terminate the sessions. If pause
   fails, leave the current owner active and return the failure.
5. **Checkpoint the Git manifest.** On the current authority side, run the inventory
   for every included repository in one bounded batch. Require: clean porcelain-v2
   status; no merge/rebase/cherry-pick/bisect/revert operation; a named branch (no
   detached HEAD); no active linked worktree beyond the primary; initialized and
   consistent submodules; unchanged manifest; and current branch HEAD published at
   its configured `origin`. Record branch, HEAD, object reachability, tree digest,
   and an inventory fingerprint.
6. **Refresh the passive metadata.** Run the origin strategy on the passive clone set
   before the rename. Fetch/prune/tags for each repository in a bounded batch using its
   parked `.git` path. Verify that the active branch and HEAD object are present on the
   passive side. If an object is only local to the active side, return
   `git_passive_refresh_required` and leave the old authority untouched.
7. **Reconcile private metadata.** Prepare the passive private store: create/update
   the exact current branch ref at the published HEAD, set `HEAD` to that branch, and
   rebuild the passive index with `git read-tree --reset HEAD` without rewriting the
   already-synced working files. Verify `git diff --cached`, `git diff`, and untracked
   status against the strict clean policy. The implementation must not run a blind
   checkout over the synced tree.
8. **Park old and unpark new.** With sync still paused, atomically rename every old
   `.git` to `.git.devbox-parked`, then atomically rename every target
   `.git.devbox-parked` to `.git`. Record per-repository progress so a crash can resume
   or roll back. The expected topology is now old=parked, new=active.
9. **Verify.** Re-run the target inventory and compare repository count, manifest digest,
   branch, HEAD, clean status, submodule gitlinks, and tree fingerprints. Verify that
   old is parked and target is active for every repository. Verify the authority
   controller's state fingerprint did not change during the transition.
10. **Commit the epoch.** Write the candidate owner/epoch and committed stage to both
    witnesses, then append the completed operation record. Only this step makes the
    target authoritative. Before this point, a failure rolls back to the old owner.
11. **Resume.** Resume the same paused sync sessions and verify their status. The
    working-tree channel remains the same profile session; only which private clone-set
    metadata is active changes. If resume fails after the epoch commit, retain the new
    owner, report `committed-but-paused`, and let recovery retry resume rather than
    rolling Git back.

### Interrupt and crash recovery

The park controller has its own durable per-repository topology record with states
`active/parked`, `parked/parked`, and `parked/active`. Rename operations are atomic and
idempotent. Recovery is driven by the epoch journal and witness pair, never by wall
clock:

- crash before `commit-epoch`: the old epoch remains authoritative. On the next
  `status`, `pair`, or `handoff`, inspect the topology record; if the candidate side is
  active, park it, unpark the old side, verify the old manifest, and record rollback.
  If a rename is incomplete, finish the old-owner topology before resuming sync.
- crash after `commit-epoch`: the candidate owner is authoritative. Verify candidate
  active/old parked, repair an incomplete rename in that direction, and resume paused
  sync. Do not elect the old owner because it has a newer wall-clock timestamp.
- split/corrupt witness or mismatched manifest: stop with `split_authority` or
  `witness_corrupt`, keep both roots untouched, and require an explicit future repair
  surface. No `--force` recovery ships in Phase 1.
- SIGINT is treated as an interruption, not cancellation of the durable record. The
  command returns a non-zero error after writing the current stage; the next command
  performs the same recovery. It never deletes `.git`, resets a repository, or chooses
  a working-tree winner.

The current epoch manager's `recover()` must be extended/ wrapped so that an observed
`committed` witness also verifies the Git topology and resumes the sync barrier. Merely
marking the journal completed is insufficient.

### Time budget

Handoff is not a seed. The target is **under 10 seconds once passive refresh is fresh**
for the 92-repository metadata rename/reconstruction and one batched verification; the
hard command timeout is 30 seconds and failure leaves the old owner. The measured 55
minute initial scan/seed is allowed only during first profile adoption.

Origin fetching is deliberately performed continuously/out of band while the profile
is running (and again as a bounded preflight immediately before handoff). A handoff
that needs a cold network fetch may take longer, but it must fail at the 30-second
refresh deadline rather than silently extending into a seed. Status says `refresh stale`
and the operator reruns `devbox sync`/the profile refresh path before retrying.

## Decision 4: passive Git refresh

Phase 1 uses **the configured `origin` as the rendezvous**, not direct peer fetch,
`git bundle`, or the old workspace script. After each authority-side commit/push, the
profile's refresh worker batches `git fetch --prune --tags origin` for repositories
whose manifest changed. The passive side's private store is allowed to receive this
metadata-only fetch while still parked. A single SSH batch handles the VM side; local
fetches are run with bounded concurrency. Handoff checks the cached receipt and does a
final bounded verification.

This strategy has one non-negotiable rule: the current branch's HEAD must be reachable
from its configured origin before handoff. A branch with unpublished commits, a branch
without an upstream, or a repository whose origin is unavailable blocks handoff. The
active side may push before retrying. Other local branches, tags not pushed, reflogs,
stashes, alternates, LFS local objects, and unpushed commits remain private; status
lists them as `private metadata` rather than pretending they roam.

Origin is chosen because both clone sets already use it, it does not require an SSH
server on the Mac, it is inspectable with `ls-remote`, and it makes an object-availability
check explicit. Direct peer fetch and bundle transfer would handle unpublished commits
but require a reverse transport, ACLs, path trust, and a second transfer protocol. The
old `sync-exowatt-workspace.sh` pointer-repair pass copies working files and rewrites
relocated pointers; it does not provide ref/object/index semantics and is not a Git
rendezvous. Those are Phase 2 options, not hidden Phase 1 fallbacks.

## Superrepo profile shape and exclusions

The roaming profile is named `exowatt-roam` in the runbook and has:

```text
localRoot:  /Users/felipearce/exowatt
remoteRoot: /home/felipe/exowatt
mode:       Mutagen two-way-safe
rootClass:  one portable-working root for the full tree
authority:  whole-profile, initial owner local
metadata:   private .git on each side; passive suffix .git.devbox-parked
refresh:    origin fetch, published current branch required
```

It is separate from ordinary Devbox project profiles and uses the app-private Mutagen
namespace/labels for this profile. The profile's sync class is not a second root per
repository. A manifest enumerates repository paths under the root so Git operations and
handoff can be batched.

### Logical exclusion set

The existing `src/sync/devbox-sync-exclusions.ts` is the base set. It already covers
package and language environments, caches, generated output, VCS metadata (`.git`,
`.hg`, `.svn`), Phi state, SSH material, key extensions, token/secret/credential-like
names, database files/directories, and sockets. The roaming profile adds the following
logical patterns, rendered by each backend rather than copied as Mutagen syntax:

```text
# Private Git and Devbox state
.git/
.git
.git.devbox-parked/
.git.devbox-parked
.devbox/
.pi/agent/sessions/
.pi/agent/auth.json
.pi/agent/phi.env
.pi/agent/locks/

# Agent worktrees and large media/archive artifacts
.worktrees/
**/.worktrees/
**/*.iso
**/*.zip
**/*.mbox
**/mailboxes/
**/*.parquet
**/*.tar
**/*.tar.gz
**/*.tgz
**/*.dmg

# Credential-like paths and key material
.ssh/
**/*.pem
**/*.key
**/*.p12
**/*.pfx
**/*token*
**/*secret*
**/*credentials*

# Caches and generated/build output
node_modules/
.venv/
venv/
env/
__pycache__/
.cache/
.npm/
.pnpm-store/
.yarn/cache/
.turbo/
.next/
.nuxt/
.svelte-kit/
.pytest_cache/
.mypy_cache/
.ruff_cache/
.tox/
.nox/
coverage/
htmlcov/
dist/
build/
target/
out/
.parcel-cache/
.vite/
*.egg-info/
.eggs/

# Databases, stateful services, and sockets
*.db
*.sqlite
*.sqlite3
postgres/
postgresql/
.local/state/
.local/share/**/sockets/
*.sock
*.socket
```

The implementation merges/deduplicates this overlay with the base constant and class
exclusions. It does **not** perform the old script's second pass that restores tracked
files under an exclusion. A Git-tracked ISO, build output, archive, or database is a
profile design error and must be reported by preflight. Secret-name filtering is not a
promise that an embedded secret in a normal source file is found.

`.gitignore` remains repository-owned working content. It controls Git's tracked/
ignored classification but not Mutagen's transfer. Therefore a gitignored build cache
is excluded only when the profile set says so, and a tracked path under the profile
set does not roam. This explicit separation prevents a branch-specific `.gitignore`
change from changing the security/scale boundary.

### Existing clone-set profile creation runbook

This is the Phase 1 operator sequence for a zero-context implementer. Do not improvise
an adoption by running `rsync --delete`, deleting `.git`, or starting two Mutagen
sessions.

1. Stop `~/exowatt/sync-exowatt-workspace.sh` and any unrelated Mutagen session that
   touches either root. Keep the old script available only for a pre-profile clone-set
   repair/dry run.
2. Confirm the VM disk expansion and a reserve of at least 10 GiB beyond the measured
   initial transfer. Confirm `/Users/felipearce/exowatt` and `/home/felipe/exowatt` are
   the intended roots and that both contain real per-repository `.git` metadata.
3. Verify SSH host identity with the existing Devbox `profile create` fingerprint flow.
   Do not accept a changed host key. Confirm origin URLs and credentials separately on
   both machines; credentials are never put in the profile or sync root.
4. Run the new roaming preflight without writing a profile:

   ```bash
   devbox profile create --profile exowatt-roam \
     --host <approved-vm-host> --port 22 --user felipe \
     --local-root /Users/felipearce/exowatt \
     --remote-root /home/felipe/exowatt \
     --fingerprint SHA256:<reviewed-fingerprint> \
     --git-roaming --dry-run --json
   ```

   It must produce a manifest digest, count the expected 92 independent repositories,
   list missing/malformed repositories, detect dirty trees, active Git operations,
   linked worktrees, submodules, excluded tracked paths, and root/path mismatches.
   Resolve every blocker first. In particular, initialize the nine `EMS` submodules or
   explicitly remove that tree from the profile; do not let an uninitialized submodule
   pass as an ordinary directory. `--dry-run` must not write a profile, known-hosts
   file, marker, or workspace byte.
5. Create a separate profile (Phase 1 adds the `--git-roaming` profile-create mode):

   ```bash
   devbox profile create --profile exowatt-roam \
     --host <approved-vm-host> --port 22 --user felipe \
     --local-root /Users/felipearce/exowatt \
     --remote-root /home/felipe/exowatt \
     --fingerprint SHA256:<reviewed-fingerprint> \
     --git-roaming --yes
   ```

   Profile creation writes configuration only; it does not silently adopt or delete
   either non-empty root.
6. Run `devbox preflight --profile exowatt-roam --json` again. Require `status: ready`,
   the expected manifest, no conflicts, no excluded tracked files, enough capacity,
   and `gitRoaming.passiveRefresh` either `fresh` or an actionable `refresh required`.
7. Start the one profile session with `devbox pair --profile exowatt-roam --json`.
   The first scan/seed may take approximately 55 minutes. Watch `devbox status --json`
   and Mutagen conflict state; do not start a second seed or use the old script.
8. When the profile reports fresh, perform the first controlled handoff to remote and
   back to local using a tiny committed test change in a disposable fixture repository
   before allowing production agents to mutate the VM clone set.

The runbook is intentionally stricter than current `docs/devbox.md`, because the
current CLI explicitly says that non-empty roots have no bilateral-adoption command.
Phase 1 must implement this roaming-specific preflight/adoption gate before the command
above is documented as supported.

## Phased implementation plan

The phase boundaries below are product work after this design lands. Every task names
an implementation anchor, an observable behavior, and tests. Phase 1 is one coherent
slice: profile creation/preflight, whole-profile authority, park/unpark, handoff,
status, and passive reads. It does not ship per-repository ownership or arbitrary
private-object transfer.

### Phase 0 — documentation and safe operator preparation

This document is Phase 0's deliverable. Before Phase 1 coding starts, the implementer
must preserve these invariants in tests and review:

- no sync request may include `.git` or `.git.devbox-parked`;
- no code path may call `shutdownForDisable()` as a handoff barrier;
- a dirty or unpublished current repository blocks rather than picks a winner;
- a missing/split/corrupt witness blocks rather than elects an owner; and
- the old additive workspace script cannot run concurrently with the roaming session.

### Phase 1 — whole-profile roaming (minimum genuinely usable slice)

#### 1. Add a profile-level Git-roaming contract

**Files:**

- `src/shared/devbox-types.ts`
- `src/core/devbox-profile-store.ts`
- `src/cli/profile-create.ts`
- `src/cli/flags.ts`
- `src/cli/specs.ts`
- `src/cli/profile-create.test.ts`
- `src/core/devbox-profile-store.test.ts`

Add `DevboxGitRoamingConfig` to the profile with these fixed Phase 1 values. Extend
`profile create` with `--git-roaming`, `--dry-run`, and `--json` handling so the
pre-profile inventory in the runbook is a real, read-only command:

```ts
type DevboxGitRoamingConfig = {
  enabled: boolean
  topology: 'working-tree-only'
  authorityScope: 'profile'
  parkedGitName: '.git.devbox-parked'
  refreshStrategy: 'origin'
  requireCleanHandoff: true
  requirePublishedHead: true
  excludeWorktrees: true
}
```

Use a schema-versioned migration: bump the profile schema for the implementation,
accept/migrate an existing v1 profile with `gitRoaming.enabled = false`, and make
`--git-roaming` emit the new config and overlay. Do not change the version in this
design-only commit. Validate the parked name, absolute roots, no-secret rule, and
stable profile ID. A roaming profile must not silently rewrite an existing profile;
the `--force` behavior remains explicit.

`profile create --git-roaming --dry-run` is the read-only clone-set inventory gate. It
must not write a profile, known-hosts file, marker, or workspace byte. The normal
`profile create --git-roaming` command creates configuration only. It may point at the
known non-empty clone sets because the new preflight is the adoption gate, but it must
never copy, delete, reset, or choose a root winner during creation.

**Exit evidence:** profile round-trip tests prove the config is preserved, old profiles
remain ordinary/non-roaming, and the exact overlay is present in the portable class
request without changing the base exclusion constant.

#### 2. Inventory the complete clone set and implement parking

**New files:**

- `src/core/authority/devbox-git-roaming.ts`
- `src/core/authority/devbox-git-roaming-types.ts`
- `src/core/authority/devbox-git-roaming.test.ts`

**Reuse/extend:**

- `src/core/authority/devbox-git-inventory.ts`
- `src/core/authority/devbox-git-inventory.test.ts`
- `src/core/authority/devbox-git-reconciler.ts` only for evidence helpers; do not
  repurpose it as a `.git` sync engine.

Implement a `DevboxGitRoamingController` with injected command, filesystem, clock, and
remote-batch adapters so unit tests never touch the real 20 GB tree. Its inventory must
return, for each relative repository path: `.git` kind/path, primary worktree status,
branch/HEAD, porcelain-v2 cleanliness, active Git operation, object reachability,
origin/current-branch publication, submodule state, tree fingerprint, and parked/active
topology. It must detect excluded tracked paths and manifest changes.

Implement idempotent `park(repo)` and `unpark(repo)` using same-filesystem atomic
renames. Preserve the original metadata mode and reject ambiguous linked-worktree
metadata. Write a per-repository transition record before the rename and fsync the
record after it. Never copy `.git`; never delete a failed source; never rename a
working-tree directory.

Implement target-index adoption without checkout: update the target branch ref to the
published HEAD, set symbolic `HEAD`, run `git read-tree --reset HEAD`, and compare the
already-synced worktree with HEAD. Any difference blocks and preserves both sides.

**Tests:** fake three-repository roots covering clean handoff, dirty index, detached
HEAD, untracked file, active rebase, missing origin object, branch switch, interrupted
rename at each topology state, repeat-after-success, linked worktree, submodule
initialization, excluded tracked file, and a split manifest. Include a 92-repository
fixture generated in memory to prove the controller batches rather than creates one
Mutagen session per repo.

#### 3. Bind the controller to epochs and real sync barriers

**Files:**

- `src/core/authority/devbox-authority-epoch.ts`
- `src/core/authority/devbox-authority-witness.ts`
- `src/core/authority/devbox-authority-epoch.test.ts`
- `src/core/devbox-operation-journal.ts` (only if a new durable record kind is needed)
- `src/sync/devbox-sync-supervisor.ts`
- `src/sync/devbox-sync-supervisor-runtime.ts`
- `src/sync/devbox-sync-supervisor.test.ts`

Register the Git-roaming controller as a managed writer. Its quiesce acknowledgment
must mean: no new managed Git mutations, `flush()` completed, all owned sessions are
verified fresh/conflict-free, and `pause()` completed. Keep `flush`, `pause`,
`verify`, and `resume` as separate observable operations; do not use disable's
termination path.

Use the existing epoch sequence exactly:

```text
prepare -> quiesce -> checkpoint -> reconcile -> verify -> commit-epoch -> resume
```

Put manifest/clean/published-head checks in checkpoint, target metadata preparation and
park/unpark in reconcile, and the full target topology/fingerprint check in verify.
Extend recovery so a committed witness verifies topology and resumes sync before
reporting completion. Add crash-injection tests at every stage, including a crash after
`commit-epoch` and before `resume`.

The state fingerprint should include sorted repository relative paths, branch/HEAD,
tree/index cleanliness, parked topology, and manifest digest; it must not include
volatile timestamps or secrets. A raw same-user write during the barrier must produce
`external_drift` and prevent commit.

#### 4. Add the remote marker and origin refresh adapter

**New files:**

- `src/core/authority/devbox-git-roaming-remote.ts`
- `src/core/authority/devbox-git-roaming-remote.test.ts`

**Reuse:**

- `src/ssh/system-ssh-runner.ts`
- `src/ssh/shell-escape.ts`
- existing profile known-hosts and endpoint validation
- `src/core/authority/devbox-authority-witness.ts`

Write the peer marker to the remote Devbox state root through the pinned SSH runner.
The adapter must execute one quoted remote batch with bounded per-repository work, not
92 independent interactive SSH connections. Use parked metadata for passive
`git fetch --prune --tags origin`. Verify the configured current branch's remote ref
and object ID with `ls-remote`/`cat-file`; report `git_passive_refresh_required` for
unpublished or missing objects. Preserve origin credentials as machine-local auth.

Tests use a fake SSH runner to assert host-key/endpoint use, shell quoting, batching,
marker checksums, timeout behavior, no fetch of a repository outside the manifest, and
no fallback to copying `.git`.

#### 5. Expose `handoff`, status, and passive reads through the standalone CLI

**Files:**

- `src/shared/devbox-ipc.ts`
- `src/core/devbox-orchestrator-types.ts`
- `src/core/devbox-orchestrator.ts`
- `src/core/devbox-orchestrator-actions.ts`
- `src/cli/operations.ts`
- `src/cli/handlers.ts`
- `src/cli/specs.ts`
- `src/cli/flags.ts`
- `src/cli/format.ts`
- `src/cli/index.ts` only if help/dispatch wiring requires it
- `src/cli/handlers.test.ts`
- `src/cli/index.test.ts`
- `src/cli/format.test.ts`
- `src/core/devbox-orchestrator.test.ts`

Add `devbox:handoff` to the IPC channels and replace the blocked handler with:

```text
devbox handoff [--profile <id>] --to local|remote [--json]
```

The handler validates `--to`, selects the profile, supplies an idempotency key, and
prints the durable stage/result. It must not accept `--force` in Phase 1. The service
calls the orchestrator/controller, not a second SSH client or a shell snippet.

Extend the status envelope with the `gitRoaming` fields defined above. Human status
must include owner, epoch sequence, transition stage, witness health, repo count,
parked/active side, dirty/unpublished counts, passive-refresh age, sync barrier, and
“cooperative” fencing. JSON must include a stable error/blocker shape and must not leak
absolute credential paths or tokens.

Change `devbox git` from an unconditional remote terminal launch to an authority-aware
adapter. On the active side it may run the validated mutation/read argv. On a passive
side it may run only the read allowlist against `.git.devbox-parked` with
`GIT_OPTIONAL_LOCKS=0`; it rejects mutations before spawning Git. Filter the known parked
metadata directory from passive status output. Unknown flags, `--git-dir` overrides,
`-c` values that change hooks/objects, shell escapes, and ambiguous paths fail closed.
The raw shell limitation must be stated in the error/docs, not hidden.

#### 6. Add roaming preflight, profile runbook, and two-machine integration tests

**Files:**

- `src/cli/preflight.ts`
- `src/core/devbox-preflight.ts`
- `src/core/devbox-preflight-types.ts`
- `src/core/devbox-preflight.test.ts`
- `docs/devbox.md` (update the current “non-empty roots unsupported” contract once
  implementation is real)
- `docs/devbox-recovery.md` (document interrupted handoff and passive refresh)
- `src/cli/profile-create.test.ts`
- a new bounded integration fixture under `src/core/authority/` or `test/fixtures/`

When `gitRoaming.enabled`, preflight must inspect both roots and return machine-readable
blockers for root mismatch, missing/malformed repo, dirty tree, detached HEAD, active
operation, linked worktree, uninitialized submodule, excluded tracked path, missing
origin publication, missing passive object, witness disagreement, disk pressure, and
Mutagen capability not `two-way-safe`. It must never repair these findings.

The integration fixture creates two roots with three repositories, runs the actual
controller/supervisor adapters with a fake Mutagen barrier, and exercises the same
commands used by the real two-machine smoke. A separate opt-in smoke script may run
against Mac/VM paths; ordinary CI must remain small and must not require 20 GB,
Mutagen daemons, or Docker/PostgreSQL.

**Phase 1 implementation exit:** all Phase 1 tests pass; `handoff` is no longer in the
blocked-operation list; no product code calls a two-way `.git` sync; and the operator
doc accurately describes the shipped command behavior.

### Phase 2 — capability expansion after Phase 1 telemetry

Phase 2 is intentionally not part of the minimum usable slice:

1. **Per-repository authority** behind a manifest, only after measuring whether whole
   profile handoffs are too coarse. This includes a mixed-owner status view and
   submodule parent/child ordering.
2. **Peer fetch/bundle transfer** for unpushed commits and local refs, with an explicit
   authenticated transport, object quarantine, fsck, and rollback. It must not become a
   silent fallback for a failed origin fetch.
3. **Conflict tooling** that creates a durable backup, shows both tree/index/object
   fingerprints, and offers explicit merge/rebase choices. No timestamp winner.
4. **Dirty handoff mode** that transfers a patch/index intent only after a demonstrated
   lossless format and recovery story. The Phase 1 clean policy stays the default.
5. **Worktree support** with path-map-aware linked-worktree administration and separate
   per-worktree authority, if real usage requires it.
6. **Submodule lifecycle support** for initialization/update/deinit and parent gitlink
   coordination, rather than Phase 1's strict preflight.

### Explicitly out of scope

These are not deferred promises; they are safety boundaries:

- two-way unsupervised syncing of `.git`, `.git/objects`, `.git/index`, refs, reflogs,
  hooks, worktree administration, or Git config;
- automatic last-writer-wins selection for a Git conflict;
- force takeover or editing witness/marker files by hand;
- treating `chmod`, `GIT_OPTIONAL_LOCKS=0`, `core.fsmonitor`, hooks alone, or a PATH
  wrapper as kernel-level fencing;
- syncing credentials, SSH private keys, OAuth state, agent sessions, package stores,
  caches, databases, sockets, `.worktrees/`, ISO/archive/media output, or generated
  build output; OAuth token caches are now an explicit opt-in exception via
  [`devbox profile credentials`](../devbox.md#sync-and-its-safety-model).
- making the old additive `sync-exowatt-workspace.sh` a second roaming backend;
- claiming that local stashes, reflogs, private branches, or unpushed commits roam;
- using a Dockerized PostgreSQL or any containerized database in tests or validation;
- a remote-side Devbox control CLI that can elect authority without the paired control
  machine and both witnesses; and
- changing product code or bumping the version as part of this design document.

## Phase 1 two-machine smoke acceptance

The following is the acceptance test the separate implementation agent must execute on
an isolated fixture first and then on the real profile. It is intentionally command-
level so it is executable without this design conversation.

### Fixture smoke (required in CI)

1. Create two temporary roots, `mac-root` and `vm-root`, with three independent Git
   repositories and one initialized submodule fixture. Put identical clean commits in
   both metadata stores; configure a local bare `origin` and push the current branch.
2. Create a roaming profile fixture with one whole-root two-way-safe request, the
   exact overlay, `defaultAuthority=local`, and a fake sync backend whose `flush`
   records quiescence and whose `pause`/`resume` records state transitions.
3. Start the controller. Assert status says owner `local`, local Git active, remote Git
   parked, witnesses agree, repo count is correct, and sync is running/two-way-safe.
4. Modify a portable source file on the Mac fixture. Wait for the fake/real sync
   observation to become fresh. Assert the VM working tree receives the edit while its
   `.git` remains parked. Assert a normal `git -C vm-root/repo status` fails as “not a
   git repository” and `devbox git --path vm-root/repo -- status` succeeds as a read.
5. On the active Mac fixture, commit and push a branch named `roam-smoke`. Run:

   ```bash
   devbox handoff --profile exowatt-roam --to remote --json
   ```

   Assert the recorded order is `flush`, fresh/zero-conflict verify, `pause`, passive
   fetch, target index/ref adoption, park old, unpark new, verify, witness commit,
   `resume`. Assert the command completes in seconds, the VM `.git` is active, the Mac
   `.git.devbox-parked` exists, status owner is `remote`, and `git branch --show-current`
   plus `git rev-parse HEAD` on VM equal the pushed branch/commit.
6. On the VM fixture, make a commit, push it, create a second branch, and push that
   branch with an upstream. Confirm normal Git mutation works on the active VM. Confirm
   the Mac passive read proxy can show log, diff, and status but rejects `commit`,
   `checkout`, `fetch`, and `--git-dir` override. Leave the VM on the pushed second
   branch so the return handoff exercises branch adoption.
7. Run `devbox handoff --profile exowatt-roam --to local --json`. Assert the inverse
   topology, branch/HEAD parity, clean status, and running sync. Make a Mac commit and
   push to prove mutation works after the return.
8. Inject a crash at each authority stage and send SIGINT during each rename. Restart
   status/pair and assert recovery either rolls back to the old owner before
   `commit-epoch` or completes the candidate owner after it. There must never be both
   `.git` stores active after recovery, never a deleted metadata directory, and never a
   silent working-tree reset.
9. Add one dirty/staged file, one unpushed current commit, one uninitialized submodule,
   one active linked worktree, one excluded tracked artifact, and one Mutagen conflict.
   Assert each handoff/preflight fails with a named blocker and leaves the current owner,
   both worktrees, and both private stores intact.

### Real Mac ↔ VM smoke (required before Phase 1 release)

Run only after the fixture is green and the VM disk expansion is complete:

```bash
# Existing roots; do not run the additive script concurrently.
devbox profile create --profile exowatt-roam \
  --host <approved-vm-host> --port 22 --user felipe \
  --local-root /Users/felipearce/exowatt \
  --remote-root /home/felipe/exowatt \
  --fingerprint SHA256:<reviewed-fingerprint> \
  --git-roaming --yes

devbox preflight --profile exowatt-roam --json
devbox pair --profile exowatt-roam --json
devbox status --profile exowatt-roam --json
```

The real smoke must show the expected repository manifest and no uninitialized
submodule/worktree blocker before a production handoff. Use one disposable, pushed
commit in a known small repository, then:

```bash
devbox handoff --profile exowatt-roam --to remote --json
# On VM: normal git status/commit/push in the active clone.
devbox handoff --profile exowatt-roam --to local --json
# On Mac: normal git status/commit/push in the active clone.
devbox status --profile exowatt-roam --json
```

Acceptance requires: no `.git` path appears in Mutagen's transferred entries; working
file propagation remains within the measured SLO after the profile is fresh; every
handoff is a seconds-scale metadata transition rather than a seed; status exposes owner,
epoch, witness agreement, topology, refresh, and barrier; both sides can mutate when
they own the profile; the passive side can read through the proxy; and all negative
cases fail closed. If any of these fail, Phase 1 is not shipped.

## Risks and mitigations

| Risk | Mitigation / honest limit |
| --- | --- |
| A raw same-user process bypasses the passive proxy | Parked `.git` blocks ordinary Git; inventory/fingerprint detects explicit `--git-dir` or working-tree drift. This is cooperative fencing, not security isolation. |
| A branch switch produces a dirty passive tree | Passive mutation is blocked; strict clean handoff and published-HEAD adoption make the mismatch explicit. No blind checkout. |
| Origin does not contain an unpushed commit | Handoff returns `git_passive_refresh_required`; push from the authority side or wait. Phase 2 peer transfer is not a hidden fallback. |
| 92 fetches make handoff slow | Refresh continuously and batch remote work; handoff requires a fresh receipt and has a 30-second hard deadline. Cold refresh is a refused precondition, not a 55-minute handoff. |
| Private index/stash/reflog is not on the other side | Document the private metadata boundary; strict clean handoff and published current branch preserve the canonical commit. Phase 2 can add explicit transfer. |
| Rename/crash leaves mixed topology | Atomic same-filesystem rename, per-repo topology record, epoch stage, idempotent recovery, and no epoch commit before target verification. |
| Existing `.worktrees/` contains active agents | Exclude it and reject linked worktrees in the Phase 1 manifest. Agents must use primary clone paths. |
| Submodule graph is incomplete | Preflight recursively inspects `.gitmodules`; uninitialized or inconsistent submodules block. The observed EMS checkout needs preparation. |
| A tracked file matches a tuned ignore | Preflight fails; there is no tracked-file restore exception. Move or explicitly redesign that artifact before roaming. |
| Mutagen conflict or daemon failure occurs during handoff | Flush/verify requires fresh zero-conflict status; pause/authority transition fails closed and current owner remains. |
| Witness/remote marker is stale or corrupt | Checksummed pair and manifest digest block all authority transitions; no timestamp election or manual edit. |
| Profile creation is mistaken for adoption | Creation writes only profile config; roaming preflight is mandatory before pair and has explicit non-empty-root checks. |
| Existing additive sync script races with Mutagen | Runbook forbids concurrent use; status/preflight should identify the known script/session if feasible. |
| Read proxy accidentally permits mutation | Read allowlist, reject `--git-dir`/shell/config overrides, and test every mutation class. Unknown argv fails closed. |
| Implementation misreads extracted authority as complete | Phase 1 tests bind real filesystem parking, supervisor barriers, and recovery to the existing manager; no claim is made until the two-machine smoke passes. |

## Design invariants for review

A Phase 1 implementation is correct only if all of these remain true:

1. The portable sync contains working files, never `.git` or `.git.devbox-parked`.
2. There is one whole-profile owner and one monotonic epoch; no per-repo mixed mode.
3. Reads are available on both sides, but passive mutations fail through ordinary Git and
   through the managed proxy.
4. Handoff flushes and pauses; it never terminates/recreates the sync session and never
   waits for a seed.
5. A clean, named, origin-published current branch is required; dirty/index/private
   state is not guessed or merged.
6. A crash before commit returns to the old owner; a crash after commit preserves the
   candidate owner and resumes it.
7. Witness disagreement, object absence, conflicts, unsupported worktrees/submodules,
   or external drift block without deleting either side.
8. The UI says exactly what is private, what is synced, what is authoritative, and that
   fencing is cooperative.
9. Phase 2 additions cannot weaken the explicit ban on unsupervised `.git` sync.

## Appendix A — local prototype transcript

The following transcript was run against throwaway repositories under `/tmp` on the
Mac. It is evidence for the enforcement choice, not a product test. The first run used
`/tmp/devbox-git-roaming-probe.DAvgGS/repo`; the second used
`/tmp/devbox-git-roaming-permission-probe.fJ0JK5`.

### Read-only permissions are not a sufficient boundary

```text
$ git status --short (writable .git)
 M tracked.txt
$ chmod -R a-w .git
$ git status --short (read-only .git)
 M tracked.txt
exit=0
$ GIT_OPTIONAL_LOCKS=0 git status --short (read-only .git)
 M tracked.txt
exit=0
$ git log -1 --oneline (read-only .git)
5922899 base
exit=0
$ git commit -am second (read-only .git)
fatal: Unable to create '/tmp/devbox-git-roaming-probe.DAvgGS/repo/.git/index.lock': Permission denied
exit=128
$ git update-index --refresh
fatal: Unable to create '/tmp/devbox-git-roaming-permission-probe.fJ0JK5/.git/index.lock': Permission denied
exit=128
$ git add f
fatal: Unable to create '/tmp/devbox-git-roaming-permission-probe.fJ0JK5/.git/index.lock': Permission denied
exit=128
$ git branch passive
fatal: cannot lock ref 'refs/heads/passive': Unable to create '/tmp/devbox-git-roaming-permission-probe.fJ0JK5/.git/refs/heads/passive.lock': Permission denied
exit=128
$ git diff -- f
exit=0
```

This proves that chmod can make some mutation fail while reads continue, but it also
makes ordinary status/index refresh dependent on lock behavior and offers no clear
“this side is passive” boundary. `GIT_OPTIONAL_LOCKS=0` is useful for the proxy; it is
not enforcement.

### Parking makes ordinary Git fail and an explicit read proxy work

```text
$ chmod -R u+w .git; mv .git .git.devbox-parked
$ git status --short (parked .git)
fatal: not a git repository (or any of the parent directories): .git
exit=128
$ GIT_OPTIONAL_LOCKS=0 git --git-dir=.git.devbox-parked --work-tree=. status --short (proxy read)
 M tracked.txt
?? .git.devbox-parked/
exit=0
$ git --git-dir=.git.devbox-parked --work-tree=. log -1 --oneline (proxy read)
5922899 base
exit=0
$ mv .git.devbox-parked .git; git status --short (unpark)
 M tracked.txt
exit=0
```

The parked directory appears as an untracked path when Git is explicitly pointed at it;
the roaming profile excludes it from Mutagen and the Phase 1 proxy filters it from
passive status. The final unpark proves the mechanism is reversible. The transcript is
also why this design does not promise that a determined same-user process is fenced:
`--git-dir` remains an escape hatch, and only inventory/fingerprint plus the witness
protocol can detect that out-of-band write.
