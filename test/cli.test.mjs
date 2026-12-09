// Runs both CLIs as a user would: node <cli> <args>, then checks the exit code and output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ex = (name) => path.join(root, 'examples', name);

function run(cli, args, input) {
  const r = spawnSync(process.execPath, [path.join(root, cli), ...args], { cwd: root, encoding: 'utf8', input });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const check = (...args) => run('receipt-check.mjs', args);

test('a complete receipt is Consistent and exits 0', () => {
  const r = check(ex('consistent.json'));
  assert.equal(r.code, 0);
  assert.match(r.out, /^Verdict: Consistent$/m);
});

test('a receipt with missing evidence is Incomplete and exits 1', () => {
  const r = check(ex('incomplete.json'));
  assert.equal(r.code, 1);
  assert.match(r.out, /^Verdict: Incomplete$/m);
  assert.match(r.out, /"build" passed, but has no evidence/);
  assert.match(r.out, /"live page check": required, but no observed outcome/);
});

test('a claimed commit that differs from the tested commit, and a skipped check, are Failed', () => {
  const r = check(ex('failed.json'));
  assert.equal(r.code, 1);
  assert.match(r.out, /^Verdict: Failed$/m);
  assert.match(r.out, /SHA mismatch: claimed 2222222, tested 1111111/);
  assert.match(r.out, /"integration tests" was skipped/);
});

test('a reviewer-owned expected check the receipt left out is a gap', () => {
  const r = check(ex('consistent.json'), '--expect', ex('checks.json'));
  assert.equal(r.code, 1);
  assert.match(r.out, /"security scan": you expect it, but the receipt does not require it/);
});

test('--commit flags receipt SHAs that are not the commit you expect', () => {
  const r = check(ex('consistent.json'), '--commit', '2'.repeat(40));
  assert.equal(r.code, 1);
  assert.match(r.out, /^Verdict: Failed$/m);
  assert.match(r.out, /not your expected commit/);
});

test('--json prints one findings report that follows the report schema basics', () => {
  const r = check(ex('incomplete.json'), '--json');
  assert.equal(r.code, 1);
  const report = JSON.parse(r.out);
  assert.equal(report.schema, 'satchelsoft.proof-check-report');
  assert.equal(report.schema_version, 1);
  assert.equal(report.valid, true);
  assert.equal(report.verdict, 'incomplete');
  assert.deepEqual(report.counts, { mismatches: 0, gaps: 2, ok: 2, notes: 0 });
  assert.equal(report.limitation, 'Checks the supplied evidence only. It does not independently verify production delivery.');
});

test('--junit marks a failed receipt as a JUnit failure', () => {
  const r = check(ex('failed.json'), '--junit');
  assert.equal(r.code, 1);
  assert.match(r.out, /^<\?xml version="1.0"/);
  assert.match(r.out, /<testsuite name="SatchelSoft receipt" tests="1" failures="1" errors="0"/);
  assert.match(r.out, /<failure type="failed"/);
});

test('--batch keeps input order, totals the verdicts and exits with the worst code', () => {
  const r = check('--batch', ex('consistent.json'), ex('incomplete.json'), ex('failed.json'));
  assert.equal(r.code, 1);
  const lines = r.out.trim().split('\n');
  assert.match(lines[0], /consistent\.json: consistent/);
  assert.match(lines[1], /incomplete\.json: incomplete/);
  assert.match(lines[2], /failed\.json: failed/);
  assert.equal(lines[3], '3 files: 1 consistent, 1 incomplete, 1 failed, 0 cannot check.');
});

test('--batch --csv prints a CSV with one row per receipt and four totals', () => {
  const r = check('--batch', ex('consistent.json'), ex('failed.json'), '--csv');
  assert.equal(r.code, 1);
  const rows = r.out.trimEnd().split('\r\n');
  assert.equal(rows[0], '"kind","file","verdict","note","count"');
  assert.equal(rows.length, 1 + 2 + 4);
});

test('unreadable input exits 2', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'receipt-check-'));
  try {
    const bad = path.join(dir, 'bad.json');
    writeFileSync(bad, '{"claimed_sha": "abc1234",');
    const r = check(bad);
    assert.equal(r.code, 2);
    assert.match(r.out, /^Verdict: Cannot check$/m);
    assert.match(r.out, /not valid JSON/);
    assert.equal(check(path.join(dir, 'missing.json')).code, 2);
    assert.equal(check('--no-such-option', ex('consistent.json')).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('receipt-from-pr turns gh pr view output into a receipt the check reads', () => {
  const made = run('receipt-from-pr.mjs', [ex('pr.json')]);
  assert.equal(made.code, 0);
  const receipt = JSON.parse(made.out);
  assert.equal(receipt.pr, 42);
  assert.equal(receipt.claimed_sha, '3'.repeat(40));
  assert.equal(receipt.tested_sha, '3'.repeat(40));
  assert.deepEqual(receipt.required_checks, ['unit tests', 'build', 'e2e']);
  assert.equal(receipt.observed[2].outcome, 'skipped');
  assert.equal(receipt.observed[0].evidence, 'https://ci.example.com/runs/1001/unit-tests');

  const r = run('receipt-check.mjs', ['-'], made.out);
  assert.equal(r.code, 1);
  assert.match(r.out, /^Verdict: Failed$/m);
  assert.match(r.out, /"e2e" was skipped: it did not run, so it cannot count as passed/);
});

test('receipt-from-pr refuses an export whose last commit is not the head commit', () => {
  const pr = JSON.parse(readFileSync(ex('pr.json'), 'utf8'));
  pr.commits.push({ oid: '5'.repeat(40) });
  const r = run('receipt-from-pr.mjs', ['-'], JSON.stringify(pr));
  assert.equal(r.code, 2);
  assert.match(r.err, /is not headRefOid/);
});

test('the CLIs match SHA256SUMS', () => {
  for (const line of readFileSync(path.join(root, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
    const [sum, name] = line.trim().split(/\s+\*?/);
    const actual = createHash('sha256').update(readFileSync(path.join(root, name))).digest('hex');
    assert.equal(actual, sum, name);
  }
});
