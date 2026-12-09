#!/usr/bin/env node
// SatchelSoft receipt check: https://satchelsoft.com/tools/receipt-check.mjs (generated at build time).
// The same check as https://satchelsoft.com/tools/proof-check/ (Copy findings), for CI. No dependencies.
// Usage: node receipt-check.mjs receipt.json [--expect checks.json] [--commit SHA] [--json | --markdown | --junit]
// Batch: node receipt-check.mjs --batch file... [--expect checks.json] [--commit SHA] [--json | --csv | --markdown | --junit]
// Exit: 0 consistent, 1 incomplete or failed, 2 unreadable. --json: the findings report as one JSON object.
// Checks the supplied evidence only. It does not independently verify production delivery.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';

function readReceipt(text) {
	let src = String(text ?? "");
	if (!src.trim()) return {
		ok: false,
		message: "Paste a receipt first. It must be a JSON object."
	};
	try {
		return {
			ok: true,
			value: JSON.parse(src)
		};
	} catch (e) {
		let msg = String(e && e.message || e);
		let m = /position (\d+)/.exec(msg), where = "";
		if (m) {
			let pos = Number(m[1]), before = src.slice(0, pos).split("\n");
			where = " near line " + before.length + ", column " + (before[before.length - 1].length + 1);
		} else {
			let lc = /line (\d+) column (\d+)/.exec(msg);
			if (lc) where = " near line " + lc[1] + ", column " + lc[2];
		}
		return {
			ok: false,
			message: "This is not valid JSON" + where + ". Check for a missing comma, quote or bracket."
		};
	}
}

function readExpected(text) {
	let src = String(text ?? ""), out = [], seen = Object.create(null);
	if (src.length > 2e3) return {
		ok: false,
		message: "Expected checks: the list is over 2000 characters."
	};
	let parts = src.split(/[\n,]/);
	for (let part of parts) {
		let n = part.trim();
		if (!n) continue;
		if (n.length > 80) return {
			ok: false,
			message: "Expected checks: \"" + n.slice(0, 20) + "…\" is over 80 characters."
		};
		if (seen[n.toLowerCase()]) continue;
		seen[n.toLowerCase()] = true;
		out.push(n);
	}
	if (out.length > 25) return {
		ok: false,
		message: "Expected checks: list at most 25 names (" + out.length + " given)."
	};
	return {
		ok: true,
		value: out
	};
}

function expectedFromFile(text) {
	let src = String(text ?? "").replace(/^﻿/, ""), list = null;
	try {
		list = JSON.parse(src);
	} catch (e) {
		if (/^\s*[[{]/.test(src)) return {
			ok: false,
			message: "is not valid JSON."
		};
	}
	if (list !== null && typeof list === "object") {
		if (!Array.isArray(list) || list.some((n) => {
			return typeof n !== "string";
		})) return {
			ok: false,
			message: "must be a JSON list of names, like [\"unit tests\", \"build\"]."
		};
		src = list.join("\n");
	}
	return {
		ok: true,
		text: src
	};
}

function checkReceipt(r, expected, commit) {
	let bad = (message) => {
		return {
			verdict: "invalid",
			message,
			findings: []
		};
	};
	if (!r || typeof r !== "object" || Array.isArray(r)) return bad("The receipt must be a JSON object, in curly braces.");
	let isSha = (s) => {
		return typeof s === "string" && /^[0-9a-f]{7,64}$/i.test(s.trim());
	};
	let sameSha = (a, b) => {
		a = a.trim().toLowerCase();
		b = b.trim().toLowerCase();
		return a.length <= b.length ? b.indexOf(a) === 0 : a.indexOf(b) === 0;
	};
	let shaField = (k) => {
		let v = r[k];
		if (v == null || v === "") return null;
		if (!isSha(v)) return { error: "\"" + k + "\" must be a commit SHA: 7 to 64 hex characters (0-9, a-f)." };
		return { sha: v.trim() };
	};
	let claimed = shaField("claimed_sha"), tested = shaField("tested_sha");
	if (claimed && claimed.error) return bad(claimed.error);
	if (tested && tested.error) return bad(tested.error);
	let req = r.required_checks;
	if (!Array.isArray(req)) return bad("\"required_checks\" must be a list of check names, like [\"unit tests\", \"build\"].");
	for (let i = 0; i < req.length; i++) if (typeof req[i] !== "string" || !req[i].trim()) return bad("\"required_checks\" item " + (i + 1) + " must be a non-empty name in quotes.");
	let obs = r.observed == null ? [] : r.observed;
	if (!Array.isArray(obs)) return bad("\"observed\" must be a list of objects, one per check that ran.");
	for (let j = 0; j < obs.length; j++) {
		let o = obs[j];
		if (!o || typeof o !== "object" || Array.isArray(o)) return bad("\"observed\" item " + (j + 1) + " must be an object with \"check\" and \"outcome\".");
		if (typeof o.check !== "string" || !o.check.trim()) return bad("\"observed\" item " + (j + 1) + " needs a \"check\" name.");
		if (o.sha != null && o.sha !== "" && !isSha(o.sha)) return bad("\"observed\" item " + (j + 1) + " (\"" + o.check + "\") has a \"sha\" that is not 7 to 64 hex characters.");
	}
	let findings = [];
	let add = (kind, level, text) => {
		findings.push({
			kind,
			level,
			text
		});
	};
	let key = (s) => {
		return s.trim().toLowerCase();
	};
	if (!claimed) add("absent", "gap", "No claimed SHA: the receipt does not say which commit is done.");
	if (!tested) add("absent", "gap", "No tested SHA: the receipt does not say which commit was tested.");
	if (claimed && tested) {
		if (sameSha(claimed.sha, tested.sha)) add("sha", "ok", "Claimed and tested SHA match (" + claimed.sha.slice(0, 7) + ").");
		else add("mismatch", "fail", "SHA mismatch: claimed " + claimed.sha.slice(0, 7) + ", tested " + tested.sha.slice(0, 7) + ".");
	}
	if (!req.length) add("absent", "gap", "No required checks listed, so nothing can be confirmed.");
	let seen = Object.create(null);
	for (let required of req) {
		let name = required.trim();
		if (seen[key(name)]) continue;
		seen[key(name)] = true;
		let hits = obs.filter((x) => {
			return key(x.check) === key(name);
		});
		if (!hits.length) {
			add("absent", "gap", "\"" + name + "\": required, but no observed outcome.");
			continue;
		}
		let fine = true;
		for (let x of hits) {
			let out = typeof x.outcome === "string" ? x.outcome.trim().toLowerCase() : "";
			let ev = typeof x.evidence === "string" ? x.evidence.trim() : "";
			if (out === "skipped" || out === "neutral" || out === "cancelled" || out === "not_run") {
				add("skipped", "fail", "\"" + name + "\" was " + out + ": it did not run, so it cannot count as passed.");
				fine = false;
			} else if (out === "failure" || out === "failed" || out === "fail" || out === "error" || out === "timed_out") {
				add("failed", "fail", "\"" + name + "\" reported " + out + ".");
				fine = false;
			} else if (out !== "success" && out !== "passed" && out !== "pass") {
				add("absent", "gap", "\"" + name + "\" has no readable outcome" + (out ? " (\"" + x.outcome + "\")" : "") + ". Use success, failure or skipped.");
				fine = false;
				continue;
			}
			if (out === "success" || out === "passed" || out === "pass") {
				let ref = claimed ? claimed.sha : tested ? tested.sha : null;
				if (x.sha && ref && !sameSha(x.sha, ref)) {
					add("mismatch", "fail", "\"" + name + "\" passed on " + x.sha.trim().slice(0, 7) + ", not the claimed " + ref.slice(0, 7) + ".");
					fine = false;
				} else if (!x.sha) {
					add("absent", "gap", "\"" + name + "\" passed, but on which commit? No SHA given.");
					fine = false;
				}
				if (!ev) {
					add("absent", "gap", "\"" + name + "\" passed, but has no evidence (log, run URL or file).");
					fine = false;
				}
			}
		}
		if (fine) add("check", "ok", "\"" + name + "\" passed on the claimed commit, with evidence.");
	}
	let want = commit ? commit.trim().toLowerCase() : "", off = 0, all = [claimed, tested];
	if (want) {
		all.push(...obs);
		if (claimed) claimed.n = "Claimed SHA";
		if (tested) tested.n = "Tested SHA";
		all = all.filter((x) => {
			return x && x.sha;
		});
		all.forEach((x) => {
			if (!sameSha(x.sha, want)) {
				off++;
				add("commit", "fail", (x.n || "\"" + x.check.trim() + "\" ran on") + " " + x.sha.trim() + ", not your expected commit.");
			}
		});
		if (!all.length) add("commit", "gap", "No receipt SHA to compare with your expected commit.");
		else if (!off) add("commit", "ok", "Every receipt SHA matches your expected commit.");
	}
	let exp = Array.isArray(expected) ? expected : [], missing = [];
	for (let expectedName of exp) if (!seen[key(expectedName)]) {
		missing.push(expectedName.trim());
		add("omitted", "gap", "\"" + expectedName.trim() + "\": you expect it, but the receipt does not require it.");
	}
	if (exp.length && !missing.length) add("expected", "ok", "The receipt requires all " + exp.length + " expected check" + (exp.length === 1 ? "" : "s") + ".");
	for (let observed of obs) if (!seen[key(observed.check)]) {
		seen[key(observed.check)] = true;
		add("extra", "note", "\"" + observed.check.trim() + "\" was observed but is not required. Ignored.");
	}
	let fails = findings.filter((f) => {
		return f.level === "fail";
	}).length;
	let gaps = findings.filter((f) => {
		return f.level === "gap";
	}).length;
	let verdict = fails ? "failed" : gaps ? "incomplete" : "consistent";
	let plural = (c, w) => {
		return c + " " + w + (c === 1 ? "" : /(s|sh|ch|x)$/.test(w) ? "es" : "s");
	};
	let res = {
		verdict,
		message: verdict === "consistent" ? "Consistent: every required check passed on the claimed commit, with evidence." : verdict === "failed" ? "Failed: " + plural(fails, "mismatch") + (gaps ? " and " + plural(gaps, "gap") : "") + " in the supplied evidence." : "Incomplete: " + plural(gaps, "gap") + " in the evidence. Nothing contradicts the claim, but it is not shown.",
		findings
	};
	if (exp.length) res.expected = {
		count: exp.length,
		missing
	};
	if (want) res.commit = {
		expected: want,
		compared: all.length,
		mismatches: off
	};
	return res;
}

function proofCheck(text, expectedText, commitText) {
	let p = readReceipt(text);
	if (!p.ok) return {
		verdict: "invalid",
		message: p.message,
		findings: []
	};
	let x = readExpected(expectedText);
	if (!x.ok) return {
		verdict: "invalid",
		message: x.message,
		findings: []
	};
	let c = String(commitText ?? "").trim();
	if (c && !/^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(c)) return {
		verdict: "invalid",
		message: "Expected commit: use a full 40 or 64 hex SHA.",
		findings: []
	};
	return c ? checkReceipt(p.value, x.value, c) : checkReceipt(p.value, x.value);
}

function proofReport(text, now, expectedText, commitText) {
	let r = proofCheck(text, expectedText, commitText), ok = r.verdict !== "invalid";
	let out = {
		schema: "satchelsoft.proof-check-report",
		schema_version: 1,
		checked_at: new Date(now == null ? Date.now() : now).toISOString(),
		valid: ok,
		verdict: r.verdict
	};
	if (ok) {
		out.summary = r.message;
		out.counts = {
			mismatches: 0,
			gaps: 0,
			ok: 0,
			notes: 0
		};
		let names = {
			fail: "mismatches",
			gap: "gaps",
			ok: "ok",
			note: "notes"
		};
		out.findings = r.findings.map((f) => {
			out.counts[names[f.level]]++;
			return {
				kind: f.kind,
				level: f.level,
				text: f.text
			};
		});
		if (r.expected) out.expected = {
			supplied: r.expected.count,
			missing: r.expected.missing.slice(),
			source: "Typed by the visitor. Not verified externally."
		};
		if (r.commit) out.commit = {
			expected: r.commit.expected,
			compared: r.commit.compared,
			mismatches: r.commit.mismatches,
			source: "Typed by the visitor. Not verified externally."
		};
	} else out.error = { message: r.message };
	out.limitation = "Checks the supplied evidence only. It does not independently verify production delivery.";
	return out;
}

function proofCopyText(report) {
	let names = {
		consistent: "Consistent",
		failed: "Failed",
		incomplete: "Incomplete",
		invalid: "Cannot check"
	};
	let tags = {
		fail: "Mismatch",
		gap: "Missing",
		ok: "OK",
		note: "Note"
	};
	let lines = [
		"Proof check findings",
		"Verdict: " + names[report.verdict],
		report.valid ? report.summary : report.error.message
	];
	if (report.valid) report.findings.forEach((f) => {
		lines.push("- " + tags[f.level] + ": " + f.text);
	});
	lines.push(report.limitation);
	return lines.join("\n");
}

function receiptFileProblem(size, text) {
	let max = 262144;
	if (typeof size !== "number" || !(size >= 0)) return "This file could not be read. Choose a .json file.";
	if (size > max) return "This file is " + Math.ceil(size / 1024) + " KiB. The limit is 256 KiB, so it was not opened.";
	if (size === 0 || text != null && !String(text).trim()) return "This file is empty. Choose a .json receipt file.";
	return null;
}

function proofBatchProblem(files) {
	let n = files.length, total = 0;
	for (let i = 0; i < n; i++) total += files[i].size;
	if (n > 20) return "Not checked: " + n + " files picked. The limit is 20.";
	if (total > 2097152) return "Not checked: " + Math.ceil(total / 1024) + " KiB in all. The limit is 2 MiB.";
	return null;
}

function proofBatch(files, expectedText, commitText) {
	let counts = {
		consistent: 0,
		incomplete: 0,
		failed: 0,
		invalid: 0
	}, rows = [];
	for (let f of files) {
		let t = f.text;
		let p = receiptFileProblem(f.size) || (typeof t !== "string" ? receiptFileProblem(-1) : receiptFileProblem(f.size, t));
		let r = p ? {
			valid: false,
			verdict: "invalid",
			error: { message: p }
		} : proofReport(t, null, expectedText, commitText);
		counts[r.verdict]++;
		rows.push({
			name: String(f.name),
			verdict: r.verdict,
			note: r.valid ? r.summary : r.error.message
		});
	}
	return {
		rows,
		counts,
		summary: files.length + " file" + (files.length === 1 ? "" : "s") + ": " + counts.consistent + " consistent, " + counts.incomplete + " incomplete, " + counts.failed + " failed, " + counts.invalid + " cannot check."
	};
}

function receiptMarkdownEscape(s) {
	return String(s).replace(/[\u0000-\u0020\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/[!-/:-@[-`{-~]/g, function(c) {
		return "&#" + c.charCodeAt(0) + ";";
	});
}

function receiptMarkdown(report) {
	var escape = receiptMarkdownEscape;
	var names = {
		consistent: "Consistent",
		failed: "Failed",
		incomplete: "Incomplete",
		invalid: "Cannot check"
	};
	var tags = {
		ok: "OK",
		fail: "Failed",
		gap: "Missing",
		note: "Note"
	};
	var lines = [
		"### Proof check findings",
		"",
		"**Verdict: " + names[report.verdict] + "**",
		"",
		escape(report.valid ? report.summary : report.error.message)
	];
	if (report.valid) report.findings.forEach(function(f) {
		lines.push("- **" + tags[f.level] + ":** " + escape(f.text));
	});
	if (report.expected) lines.push("", "Expected checks: " + report.expected.supplied + ". " + escape(report.expected.source));
	if (report.commit) lines.push("", "Expected commit: " + escape(report.commit.expected) + ". " + escape(report.commit.source));
	lines.push("", escape(report.limitation));
	return lines.join("\n");
}

function receiptBatchCsv(result) {
	var cell = function(value) {
		var s = String(value);
		if (/^[\s\u0000-\u001f\u007f-\u009f]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
		return "\"" + s.replace(/"/g, "\"\"") + "\"";
	};
	var rows = [[
		"kind",
		"file",
		"verdict",
		"note",
		"count"
	]];
	result.rows.forEach(function(row) {
		rows.push([
			"receipt",
			row.name,
			row.verdict,
			row.note,
			""
		]);
	});
	[
		"consistent",
		"incomplete",
		"failed",
		"invalid"
	].forEach(function(verdict) {
		rows.push([
			"total",
			"",
			verdict,
			"",
			result.counts[verdict]
		]);
	});
	return rows.map(function(row) {
		return row.map(cell).join(",");
	}).join("\r\n") + "\r\n";
}

function receiptBatchMarkdown(result) {
	var escape = receiptMarkdownEscape;
	var lines = [
		"### Proof check batch summary",
		"",
		escape(result.summary),
		""
	];
	if (result.error) lines.push("**Batch not checked:** " + escape(result.error.message), "");
	lines.push("| # | File | Verdict | Note |", "| --- | --- | --- | --- |");
	result.rows.forEach(function(row, i) {
		lines.push("| " + (i + 1) + " | " + escape(row.name) + " | " + escape(row.verdict) + " | " + escape(row.note) + " |");
	});
	lines.push("", "| Verdict | Total |", "| --- | --- |");
	[
		"consistent",
		"incomplete",
		"failed",
		"invalid"
	].forEach(function(verdict) {
		lines.push("| " + verdict + " | " + result.counts[verdict] + " |");
	});
	lines.push("", escape(proofReport("", null, "").limitation));
	return lines.join("\n");
}

function receiptBatchJunit(result, suiteName) {
	var escape = function(value) {
		return String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "").replace(/[&<>"'\t\r\n]/g, function(c) {
			return {
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				"\"": "&quot;",
				"'": "&apos;",
				"	": "&#9;",
				"\r": "&#13;",
				"\n": "&#10;"
			}[c];
		});
	};
	var failures = result.counts.failed + result.counts.incomplete;
	var lines = [
		"<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
		"<testsuite name=\"" + escape(suiteName || "SatchelSoft receipt batch") + "\" tests=\"" + result.rows.length + "\" failures=\"" + failures + "\" errors=\"" + result.counts.invalid + "\" skipped=\"0\">",
		"  <properties><property name=\"limitation\" value=\"" + escape(proofReport("", null, "").limitation) + "\"/></properties>"
	];
	result.rows.forEach(function(row, i) {
		lines.push("  <testcase classname=\"satchelsoft.receipt-check\" name=\"" + (i + 1) + ": " + escape(row.name) + "\">");
		if (row.verdict !== "consistent") {
			var tag = row.verdict === "invalid" ? "error" : "failure";
			lines.push("    <" + tag + " type=\"" + escape(row.verdict) + "\" message=\"" + escape(row.note) + "\">" + escape(row.note) + "</" + tag + ">");
		}
		lines.push("    <system-out>" + escape(row.verdict + ": " + row.note) + "</system-out>", "  </testcase>");
	});
	lines.push("</testsuite>");
	return lines.join("\n");
}

function receiptJunit(report, name) {
	var counts = {
		consistent: 0,
		incomplete: 0,
		failed: 0,
		invalid: 0
	};
	counts[report.verdict] = 1;
	return receiptBatchJunit({
		counts,
		rows: [{
			name,
			verdict: report.verdict,
			note: report.valid ? report.summary : report.error.message
		}]
	}, "SatchelSoft receipt");
}

function main(argv, io) {
	var usage = "Usage: node receipt-check.mjs receipt.json [--expect checks.json] [--commit SHA] [--json | --markdown | --junit]\n       node receipt-check.mjs --batch file... [--expect checks.json] [--commit SHA] [--json | --csv | --markdown | --junit]";
	var markdown = argv.indexOf("--markdown") >= 0;
	var csv = argv.indexOf("--csv") >= 0;
	var junit = argv.indexOf("--junit") >= 0;
	var file = null, files = [], expectFile = null, commit = null, json = argv.indexOf("--json") >= 0, batch = argv.indexOf("--batch") >= 0, batchSeen = false;
	var fail = function(message) {
		io.err(message);
		if (junit) {
			var bad = proofReport("", null, "");
			bad.error = { message: message.split("\n")[0] };
			io.out(receiptJunit(bad, batch ? "Batch not checked" : files[0] || "receipt"));
		} else if (json) {
			var bad = batch ? proofBatch([], "", "") : proofReport("", null, "");
			bad.error = { message: message.split("\n")[0] };
			io.out(JSON.stringify(bad, null, 2));
		} else if (markdown) {
			var bad = batch ? proofBatch([], "", "") : proofReport("", null, "");
			bad.error = { message: message.split("\n")[0] };
			io.out(batch ? receiptBatchMarkdown(bad) : receiptMarkdown(bad));
		}
		return 2;
	};
	if (junit && (json || csv || markdown)) return fail("--junit cannot be combined with --json, --csv or --markdown.");
	if (csv && (!batch || json || markdown)) {
		io.err("--csv requires --batch and cannot be combined with --json or --markdown.");
		return 2;
	}
	if (markdown && json) {
		io.err("--markdown cannot be combined with --json.");
		return 2;
	}
	for (var i = 0; i < argv.length; i++) {
		var a = argv[i];
		if (a === "--help" || a === "-h") {
			io.out(usage + "\nExit: 0 consistent, 1 incomplete or failed, 2 unreadable.\n--json prints the findings report as one JSON object (schema satchelsoft.proof-check-report).\n--markdown prints a derived-only Markdown summary (redirect stdout to a local CI summary file).\nWith --batch it preserves ordered file verdicts, notes and totals, plus the consistency-only limitation.\nIt cannot be combined with --json or --csv.\nWith --batch --json it prints one object with rows, counts and summary.\n--csv requires --batch: CRLF CSV with kind,file,verdict,note,count; one derived receipt row per input, then four verdict totals.\nFormula-like cells are prefixed with an apostrophe. Cannot combine with --json or --markdown.\n--junit prints JUnit XML for one receipt (use - for stdin), or ordered unique testcases with --batch; failed/incomplete are failures, invalid input is an error.\nExports derived verdicts and notes only, with the consistency-only limitation. Cannot combine with --json, --csv or --markdown.\nBatch: 20 files, 256 KiB each, 2 MiB total; shared expectations, input order, worst exit. Files only (no stdin).");
			return 0;
		}
		if (a === "--json" || a === "--markdown" || a === "--csv" || a === "--junit") continue;
		if (a === "--batch") {
			if (batchSeen) return fail(usage);
			batchSeen = true;
			continue;
		}
		if (a === "--commit" || a.indexOf("--commit=") === 0) {
			if (commit != null) return fail("Expected commit: supply --commit only once.\n" + usage);
			commit = a === "--commit" ? argv[++i] : a.slice(9);
			if (typeof commit !== "string" || !/^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit)) return fail("Expected commit: use a full 40 or 64 hex SHA.\n" + usage);
			continue;
		}
		if (a === "--expect") {
			if (expectFile != null || i + 1 >= argv.length) return fail(usage);
			expectFile = argv[++i];
			continue;
		}
		if (a.indexOf("--expect=") === 0) {
			if (expectFile != null) return fail(usage);
			expectFile = a.slice(9);
			continue;
		}
		if (a.charAt(0) === "-" && a !== "-") return fail("Unknown option " + a + ".\n" + usage);
		files.push(a);
	}
	if (!files.length || !batch && files.length !== 1) return fail(usage);
	file = files[0];
	if (batch && files.indexOf("-") >= 0) return fail("Batch requires file paths, not stdin.\n" + usage);
	var read = function(name, what, limit, raw) {
		try {
			return {
				ok: true,
				text: io.read(name, limit, raw)
			};
		} catch (e) {
			return {
				ok: false,
				message: "Cannot read " + what + " " + name + ": " + (e && e.code || String(e)) + "."
			};
		}
	};
	var r = batch ? null : read(file, "receipt");
	if (r && !r.ok) return fail(r.message);
	var expectedText = "";
	if (expectFile != null) {
		var x = read(expectFile, "expected checks", expectFile === "-" ? void 0 : 262145, true);
		if (!x.ok) return fail(x.message);
		var expectedBytes = Buffer.byteLength(x.text, "utf8");
		var expectedProblem = expectFile !== "-" && expectedBytes > 262144 ? receiptFileProblem(expectedBytes) : null;
		if (expectedProblem) return fail("Expected checks: " + expectFile + " " + expectedProblem);
		var p = expectedFromFile(x.text.toString("utf8"));
		if (!p.ok) return fail("Expected checks: " + expectFile + " " + p.message);
		expectedText = p.text;
	}
	if (batch) {
		var entries = files.map(function(name) {
			var size = -1;
			try {
				size = io.size(name);
			} catch (e) {}
			return {
				name,
				size,
				text: null
			};
		});
		var problem = proofBatchProblem(entries.map(function(f) {
			return { size: Math.max(0, f.size) };
		}));
		if (problem) return fail(problem);
		entries.forEach(function(f) {
			if (receiptFileProblem(f.size)) return;
			try {
				f.text = io.read(f.name, 262145);
				f.size = Buffer.byteLength(f.text, "utf8");
				f.text = f.text.replace(/^\uFEFF/, "");
			} catch (e) {
				f.text = null;
			}
		});
		problem = proofBatchProblem(entries.map(function(f) {
			return { size: Math.max(0, f.size) };
		}));
		if (problem) return fail(problem);
		var result = proofBatch(entries, expectedText, commit);
		io.out(junit ? receiptBatchJunit(result) : csv ? receiptBatchCsv(result) : json ? JSON.stringify(result, null, 2) : markdown ? receiptBatchMarkdown(result) : result.rows.map(function(row) {
			return row.name + ": " + row.verdict + " — " + row.note;
		}).concat(result.summary).join("\n"), csv);
		return result.counts.invalid ? 2 : result.counts.failed || result.counts.incomplete ? 1 : 0;
	}
	var report = proofReport(r.text.replace(/^\uFEFF/, ""), null, expectedText, commit);
	io.out(junit ? receiptJunit(report, file === "-" ? "stdin" : file) : json ? JSON.stringify(report, null, 2) : markdown ? receiptMarkdown(report) : proofCopyText(report));
	return report.verdict === "consistent" ? 0 : report.verdict === "invalid" ? 2 : 1;
}

process.exitCode = main(process.argv.slice(2), {
  size: function (f) { var s = statSync(f); return s.isFile() ? s.size : -1; },
  read: function (f, limit, raw) {
    if (limit == null) return readFileSync(f === '-' ? 0 : f, 'utf8');
    var fd = openSync(f, 'r');
    try { var b = Buffer.alloc(limit), n = 0, got; while (n < limit && (got = readSync(fd, b, n, limit - n, null))) n += got; var bytes = b.subarray(0, n); return raw ? bytes : bytes.toString('utf8'); }
    finally { closeSync(fd); }
  },
  out: function (s, exact) { process.stdout.write(s + (exact ? '' : '\n')); },
  err: function (s) { process.stderr.write(s + '\n'); },
});
