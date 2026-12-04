# The shared review collection

Several people can review one PR on their own machines. When each of them publishes to the same place, a reader
finds every review of a PR at one address, next to the automated reviews of the same PR.

That place is a collection on Metabase shares (`shares.metabase.fyi`, readable by anyone with a @metabase.com
login). Metareview already publishes its own runs to the same collection.

## When this applies

Publish to the collection when all of these are true:

1. The review is of a PR on GitHub. Do not publish a review of a branch or a commit with no PR here.
2. The `share` CLI is installed, and `share --json whoami` gives an email.
3. Your superior did not name a different publishing command, and did not ask for a private Artifact.

If one of these is false, publish as `SKILL.md` step 6 says without this file, and tell your superior why the review
is not in the collection.

## Names

All names are lowercase.

| Thing | Value | Example |
| --- | --- | --- |
| Collection, one per PR | `metareview/<owner>-<repo>/pr-<n>` | `metareview/metabase-metabase/pr-87731` |
| Share, one per skill, reviewer and PR | `<skill name>-<owner>-<repo>-pr-<n>-<user>` | `galdre-code-review-metabase-metabase-pr-87731-timothy` |
| Version, one per publish | the next number; message `<short reviewed sha>` | `3`, `a1b2c3d4` |
| Title | `<owner>/<repo>#<n> <skill name> (<user>)` | `metabase/metabase#87731 galdre-code-review (timothy)` |

`<user>` is the part of the `share whoami` email before the `@`, with each `.` replaced by `-`. `<skill name>` is
the name of the skill that runs the review: `galdre-code-review` or `galdre-self-review`.

Meta, on each publish: `skill`, `repo` (`owner/repo`), `pr`, `headSha` (the full reviewed sha), `baseSha`,
`reviewer` (the email), and `round` (`1` for the first review, then one more for each follow-up round).

## Publish

Build with `"layout": "folder"`. The output folder (`site/` by default) holds `index.html`, `review.md`,
`review.json` and the patches. Publish that folder:

1. `share --json ls <slug>`. If it fails with the error `no share '<slug>'`, the share does not exist yet:

   ```sh
   share --json -x --org --collection <collection> --title "<title>" --message "<short sha>" \
     --meta skill=<skill name> --meta repo=<owner>/<repo> --meta pr=<n> --meta headSha=<sha> \
     --meta baseSha=<sha> --meta reviewer=<email> --meta round=<round> <site folder> <slug>
   ```

2. If it exists, publish a new version to the same share with the same flags, `-e` in place of `-x`:
   `share --json -e <site folder> <slug> ...`. The share keeps its visibility.

A rebuild after a change of a rating, and each follow-up round, is one more version of the same share. The share's
URL always shows the newest version. `<share URL>@<n>/` shows version n.

## Visibility

A review page can describe a security problem in code that is not yet released. Before the first publish, look at
the security findings:

- When a proven security finding is not corrected at the reviewed commit, do not publish to the org. In a review
  with a checkpoint before the page, ask your superior. In a review with no checkpoint before the page (the
  self-review), publish with `--private` in place of `--org`, and without `-x`: a slug that anyone can guess must not
  name a private share. The share then gets a random suffix; use the slug that the publish returns for each later
  publish. Tell your superior that the page is private and why. Your superior can make it org-visible later with
  `share set <slug> --org`.
- Otherwise, publish with `--org`.

## The links to give

Give your superior both links:

- The review: `https://shares.metabase.fyi/<slug>/`. For agents: `<link>review.md` and `<link>review.json`.
- Every review of the PR: `https://app.shares.metabase.fyi/?c=<collection>`.
