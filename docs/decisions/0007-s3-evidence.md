# 0007. Evidence reports can go to an S3 bucket, uploaded by the factory with the AWS CLI

- **Status:** Proposed, 2026-12-12 (the owner chose a private bucket behind a CDN with a password)
- **Tickets:** the owner wants to open a card's evidence from its PR without running the factory, and agents to read the same files

## Context

The evidence page (`.factory/evidence/<n>/index.html`, ADR 0005's static copy) lives only on the machine that runs the factory. The PR links the board (`/evidence?n=<n>`), which works only there. The `artifact` publisher (ADR 0005) reaches claude.ai, but it needs one prompt in the owner's own session for every card, so most cards never get a link. The owner wants a permanent link in every PR, cheaply, and the files readable by agents too.

## Decision

1. **A fourth publisher, `s3`.** With `evidence.publish` naming `s3` and `evidence.s3` giving `bucket`, `baseUrl` and optionally `prefix`, `profile` and `region`, the factory uploads each verify run (and each journey run) right after it writes the page.
2. **One folder per run, never changed; one pointer per card.** A run goes to `<prefix>/<card>/<run>/` (`<run>` is the record's time, `20261212T123005Z`): `index.html` (the self-contained page), `evidence.json` and the screenshots, as their own files so an agent or a person can fetch one. They are uploaded `immutable`. Then `<prefix>/<card>/index.html` is rewritten (`no-cache`) to send the reader to the newest run, so `<baseUrl>/<prefix>/<card>/` always shows the latest evidence and the PR's link to the run never changes.
3. **The AWS CLI, run by the factory, with a profile that can only write there.** The factory runs `aws s3 cp` once per file (`FACTORY_AWS_CLI` replaces `aws`, for tests). The credentials are the machine's own AWS configuration, named by `profile`; nothing is stored by the factory, and nothing reaches the agents: they never get the profile name or the CLI call. The project gives that profile a role allowed only `s3:PutObject` (and reads) under its prefix.
4. **The serving side is the project's.** The factory needs only an https `baseUrl`. Who may read (a CDN with a login, a VPN, a public bucket) is the project's choice in its own infrastructure; Saolora uses CloudFront with a password checked by a CloudFront Function.
5. **An upload never holds a card.** A failure (no CLI, denied, network) is logged on the board and the card goes on: the PR says the report could not be uploaded and still has the board's link and, with `pr`, the score summary. A failed upload clears an earlier run's link, so the PR never shows older evidence than the board.

## Consequences

- Every PR gets a working link to its evidence, readable from a phone, with no step by the owner.
- Each verify round adds a folder; nothing is deleted (the project's lifecycle rules decide storage class and expiry).
- The machine that runs the factory needs the AWS CLI and the profile. Without them the publisher reports why and the card goes on.
- The `artifact` publisher stays: a project may use both.

## Options considered

- **Upload from GitHub Actions with OIDC.** No credentials on the machine, but the evidence would have to reach Actions first (committed to the branch, which ADR 0005 rejects for screenshots, or as a run artifact, which needs a workflow per card). The factory runs on the owner's machine, which already has AWS credentials.
- **The AWS SDK in the factory.** A large dependency for one `PutObject`, and the CLI already resolves profiles, role chains and SSO the way the owner set them up.
- **A presigned URL per upload, made elsewhere.** Needs a service to sign them, which is more to run than a scoped profile.
