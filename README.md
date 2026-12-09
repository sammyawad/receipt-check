# receipt-check

When a coding agent (Claude Code, Codex, Gemini CLI, Cursor, any of them) says "done, tests pass", it is making a claim. `receipt-check` checks that claim against the evidence the agent reports. Two questions come first: which commit did it test, and did every required check actually run?

It reads one JSON receipt and flags:

- **A commit mismatch:** the claimed commit is not the tested commit, or a check passed on a different commit.
- **Checks that did not pass:** a required check failed, or was skipped, cancelled or neutral. A skipped check never counts as passed.
- **Gaps:** a required check with no outcome, a pass with no commit SHA, or a pass with no evidence (a log, run URL or file).
- **Checks the agent left out:** you keep your own list of expected checks (`--expect checks.json`). Any expected check that the receipt does not require is a gap. An agent cannot pass by dropping a hard check from its own list.

Each tool is one readable file with no dependencies, for Node 18 or later. Nothing is uploaded, and nothing is fetched.

## Quick start

```sh
curl -fsSLO https://raw.githubusercontent.com/sammyawad/receipt-check/main/receipt-check.mjs
node receipt-check.mjs receipt.json
```

Or clone the repo and try the examples:

```sh
node receipt-check.mjs examples/failed.json
```

```
Proof check findings
Verdict: Failed
Failed: 3 mismatches in the supplied evidence.
- Mismatch: SHA mismatch: claimed 2222222, tested 1111111.
- Mismatch: "unit tests" passed on 1111111, not the claimed 2222222.
- Mismatch: "integration tests" was skipped: it did not run, so it cannot count as passed.
Checks the supplied evidence only. It does not independently verify production delivery.
```

## Check a GitHub pull request

`receipt-from-pr.mjs` turns saved `gh pr view` output into a receipt. It reads a local file or stdin only. It needs no token and makes no network calls. Every check in the PR's status rollup becomes a required check, with the head commit as both the claimed and the tested SHA.

```sh
gh pr view 42 --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt \
  | node receipt-from-pr.mjs - > receipt.json
node receipt-check.mjs receipt.json --expect checks.json
```

`checks.json` is your own list, kept apart from anything the agent writes:

```json
["unit tests", "build", "e2e"]
```

On GitHub, a required check that was skipped does not block a merge. The receipt keeps the real conclusion, so a skipped `e2e` makes the verdict Failed.

## The receipt

Ask the agent to return this JSON when it says a task is done. [`receipt-instructions.txt`](receipt-instructions.txt) is a ready-made brief you can give to any agent. [`schemas/receipt.schema.json`](schemas/receipt.schema.json) is the JSON Schema.

```json
{
  "claimed_sha": "1111111111111111111111111111111111111111",
  "tested_sha": "1111111111111111111111111111111111111111",
  "required_checks": ["unit tests", "build"],
  "observed": [
    { "check": "unit tests", "sha": "1111111", "outcome": "success", "evidence": "ci/run-1042/test.log" },
    { "check": "build", "sha": "1111111", "outcome": "skipped" }
  ]
}
```

| Field | Meaning |
|---|---|
| `claimed_sha` | The commit the agent says is done. |
| `tested_sha` | The commit its checks ran on. |
| `required_checks` | Every check the task requires, including the ones that did not run. |
| `observed[]` | One entry per check that ran: `check`, `sha`, `outcome`, `evidence`. |

Outcomes: `success` / `passed` / `pass`; `failure` / `failed` / `fail` / `error` / `timed_out`; `skipped` / `neutral` / `cancelled` / `not_run`. Any other value is a gap. Unknown keys are ignored.

## Verdicts and exit codes

| Verdict | Meaning | Exit |
|---|---|---|
| Consistent | Every required check passed on the claimed commit, with evidence. | 0 |
| Incomplete | Nothing contradicts the claim, but some evidence is missing. | 1 |
| Failed | A commit mismatch, or a required check that failed or did not run. | 1 |
| Cannot check | The receipt or the expected-checks file is unreadable. | 2 |

## Options

```
node receipt-check.mjs receipt.json [--expect checks.json] [--commit SHA] [--json | --markdown | --junit]
node receipt-check.mjs --batch file... [--expect checks.json] [--commit SHA] [--json | --csv | --markdown | --junit]
```

- `--expect checks.json`: your expected checks, as a JSON list or one name per line (at most 25 names, 80 characters each).
- `--commit SHA`: a full 40- or 64-character SHA. Every SHA in the receipt must match it.
- `--json`: one findings report ([`schemas/receipt-report.schema.json`](schemas/receipt-report.schema.json)).
- `--markdown`: a summary for a CI job summary or a PR comment.
- `--junit`: JUnit XML. Failed and Incomplete are failures; unreadable input is an error.
- `--batch`: up to 20 receipts (256 KiB each, 2 MiB in all). The output keeps the input order, and the exit code is the worst one. `--batch --json` follows [`schemas/receipt-batch-report.schema.json`](schemas/receipt-batch-report.schema.json). `--csv` is batch only.
- `-` reads one receipt from stdin.

## CI

[`ci/receipt-check.gitlab-ci.yml`](ci/receipt-check.gitlab-ci.yml) is a GitLab job. It checks `receipts/*.json` against a committed `checks.json` and publishes the result as JUnit test results. On any other CI, run `node receipt-check.mjs --batch receipts/*.json --expect checks.json --junit > receipt-check.xml` and use the exit code.

## Limits

- It checks the evidence it is given against itself and against your expected checks. It does not open logs or run URLs, and it does not prove that the work reached production.
- It does not judge test quality. An agent that deletes or weakens a test can still produce a Consistent receipt.
- `receipt-from-pr.mjs` treats every check in the rollup as required. Pass `--expect` to hold the PR to your own list.

## Browser version

The same check runs as a web page at [satchelsoft.com/tools/proof-check/](https://satchelsoft.com/tools/proof-check/). The receipt stays in your browser tab. The two `.mjs` files here are the same bytes that the site serves; [`SHA256SUMS`](SHA256SUMS) lists their checksums.

## Tests

```sh
node --test test/cli.test.mjs
```

## License

[MIT](LICENSE)
