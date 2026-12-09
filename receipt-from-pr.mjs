#!/usr/bin/env node
// SatchelSoft receipt from a GitHub pull request: https://satchelsoft.com/tools/receipt-from-pr.mjs (generated at build time).
// Turns saved `gh pr view <n> --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt` output into a
// receipt for https://satchelsoft.com/tools/receipt-check.mjs and /tools/proof-check/. No dependencies.
// Usage: node receipt-from-pr.mjs pr.json > receipt.json   (- reads stdin)
// Exit: 0 receipt written, 2 unreadable.
// Reads a local file only: no network calls, no token. Every check in the rollup is listed as required.
import { readFileSync } from 'node:fs';

function rollupRow(c) {
	if (!c || typeof c !== "object") return null;
	let t = (v) => {
		return typeof v === "string" ? v : "";
	};
	let name = t(c.name).trim() || t(c.context).trim();
	if (!name) return null;
	let v = (t(c.conclusion) || t(c.state)).toLowerCase(), status = t(c.status).toUpperCase(), outcome;
	if (status && status !== "COMPLETED" && !c.conclusion) outcome = "pending";
	else if (v === "failure" || v === "startup_failure") outcome = "failure";
	else if (/^(success|timed_out|error|skipped|neutral|cancelled)$/.test(v)) outcome = v;
	else if (v === "action_required" || v === "stale") outcome = "not_run";
	else outcome = "pending";
	let row = {
		check: name,
		outcome
	}, url = t(c.detailsUrl) || t(c.targetUrl);
	if (url) row.evidence = url;
	return row;
}

function receiptFromPr(pr) {
	let bad = (m) => {
		return {
			ok: false,
			message: m
		};
	};
	if (!pr || typeof pr !== "object" || Array.isArray(pr)) return bad("Not gh pr view output: expected a JSON object.");
	if (typeof pr.number !== "number" || !(pr.number > 0)) return bad("Missing \"number\". Run: gh pr view <n> --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt");
	let sha = typeof pr.headRefOid === "string" ? pr.headRefOid.trim() : "";
	if (!/^[0-9a-f]{7,64}$/i.test(sha)) return bad("Missing or bad \"headRefOid\": it must be the head commit SHA.");
	let commits = pr.commits;
	if (!Array.isArray(commits)) return bad("Missing \"commits\": add commits to --json.");
	if (commits.length) {
		let last = commits[commits.length - 1], oid = last && typeof last.oid === "string" ? last.oid.trim().toLowerCase() : "";
		if (oid && oid !== sha.toLowerCase()) return bad("The last commit (" + oid.slice(0, 7) + ") is not headRefOid (" + sha.slice(0, 7) + "). Export again.");
	}
	if (!Array.isArray(pr.statusCheckRollup)) return bad("Missing \"statusCheckRollup\": add statusCheckRollup to --json.");
	if (!Array.isArray(pr.files)) return bad("Missing \"files\": add files to --json.");
	let observed = [], required = [], seen = Object.create(null);
	for (let check of pr.statusCheckRollup) {
		let row = rollupRow(check);
		if (!row) continue;
		let o = {
			check: row.check,
			sha,
			outcome: row.outcome
		};
		if (row.evidence) o.evidence = row.evidence;
		observed.push(o);
		if (!seen[row.check.toLowerCase()]) {
			seen[row.check.toLowerCase()] = true;
			required.push(row.check);
		}
	}
	let files = [];
	for (let f of pr.files) if (f && typeof f.path === "string") files.push({
		path: f.path,
		additions: typeof f.additions === "number" ? f.additions : null,
		deletions: typeof f.deletions === "number" ? f.deletions : null
	});
	let merged = typeof pr.mergedAt === "string" && pr.mergedAt !== "" && pr.mergedAt.indexOf("0001-") !== 0;
	return {
		ok: true,
		receipt: {
			task: "PR #" + pr.number + (typeof pr.title === "string" && pr.title.trim() ? ": " + pr.title.trim() : ""),
			source: "gh pr view " + pr.number + " --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt",
			pr: pr.number,
			merged,
			merged_at: merged ? pr.mergedAt : null,
			claimed_sha: sha,
			tested_sha: sha,
			commits: commits.length,
			changed_files: files,
			required_checks: required,
			observed
		}
	};
}

function receiptFromPrText(text) {
	let src = String(text ?? "").replace(/^\uFEFF/, "");
	if (!src.trim()) return {
		ok: false,
		message: "The file is empty."
	};
	let v;
	try {
		v = JSON.parse(src);
	} catch (e) {
		return {
			ok: false,
			message: "Not valid JSON. Save the output of gh pr view --json as it is."
		};
	}
	return receiptFromPr(v);
}

function main(argv, io) {
	let usage = "Usage: node receipt-from-pr.mjs pr.json > receipt.json   (pr.json: gh pr view <n> --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt; - reads stdin)";
	let file = null;
	for (let i = 0; i < argv.length; i++) {
		let a = argv[i];
		if (a === "--help" || a === "-h") {
			io.out(usage + "\nExit: 0 receipt written, 2 unreadable.");
			return 0;
		}
		if (a.charAt(0) === "-" && a !== "-") {
			io.err("Unknown option " + a + ".\nUsage: node receipt-from-pr.mjs pr.json > receipt.json   (pr.json: gh pr view <n> --json number,title,headRefOid,commits,statusCheckRollup,files,mergedAt; - reads stdin)");
			return 2;
		}
		if (file != null) {
			io.err(usage);
			return 2;
		}
		file = a;
	}
	if (file == null) {
		io.err(usage);
		return 2;
	}
	let text;
	try {
		text = io.read(file);
	} catch (e) {
		io.err("Cannot read " + file + ": " + (e && e.code || String(e)) + ".");
		return 2;
	}
	let r = receiptFromPrText(text);
	if (!r.ok) {
		io.err("Cannot read " + file + ": " + r.message);
		return 2;
	}
	io.out(JSON.stringify(r.receipt, null, 2));
	return 0;
}

process.exitCode = main(process.argv.slice(2), {
  read: (f) => { return readFileSync(f === '-' ? 0 : f, 'utf8'); },
  out: (s) => { process.stdout.write(s + '\n'); },
  err: (s) => { process.stderr.write(s + '\n'); },
});
