#!/usr/bin/env node
// Catches fixed patterns only; AGENTS.md carries the whole rule.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

// gh repo list Mergifyio --no-archived --visibility public --json name
const PUBLIC_REPOSITORIES = new Set([
    ".github",
    "alembic-git-revisions",
    "browser-extension",
    "ci-health",
    "daiquiri",
    "gha-add-linear-author-as-reviewer",
    "gha-cancel-workflow-runs-on-pr-close",
    "gha-mergify-ci",
    "gha-mergify-merge-queue-labels-copier",
    "gha-slack-notification",
    "github-merge-queue-test",
    "graphql-utils",
    "homebrew-tap",
    "httpx2-respx",
    "icons",
    "integrations-extras",
    "logo",
    "merge-queue-academy",
    "mergify",
    "mergify-ci-buildkite-plugin",
    "mergify-cli",
    "mergify-pre-commit",
    "serverless-registry-proxy",
    "setup-cli",
    "sql-compare",
    "terraform-provider-mergify",
    "ultimate-gha",
]);

function repositoryName(match) {
    return match[1]
        .toLowerCase()
        .replace(/\.git$/, "")
        .replace(/\.+$/, "");
}

const RULES = [
    {
        id: "linear-ticket",
        label: "Linear ticket",
        // Upper case as Linear writes it, lower case as a branch name does.
        pattern: /\b(?:MRGFY|mrgfy)-\d+\b/g,
    },
    {
        id: "linear-link",
        label: "link into Mergify's Linear workspace",
        pattern: /\blinear\.app\/mergify\b/gi,
    },
    {
        id: "private-repository",
        label: "Mergify repository that is not public",
        // An organization page or a team mention names no repository.
        pattern: /(?<!orgs\/|@)\bMergifyio\/([\w.-]+)/gi,
        allows: (match) => PUBLIC_REPOSITORIES.has(repositoryName(match)),
    },
    {
        id: "private-source-path",
        label: "path into Mergify's private source",
        // The extension holds no Python: a Python file named here is the engine's.
        pattern:
            /\bmergify_engine\b|\bmergify_shadow_office\b|\bshadow[-_ ]office\b|[\w-]+\.py\b/gi,
    },
    {
        id: "internal-host",
        label: "internal Mergify hostname",
        pattern:
            /\b(?:admin|internal|staging|shadow(?:-office)?)\.mergify\.(?:com|io)\b/gi,
    },
];

// Recorded while their repository was public; GitHub serves their DOM no more.
const EXEMPTIONS = new Map(
    [
        "src/__tests__/fixtures/github_dom_2025_02/github_pr_no_timeline_actions.html",
        "src/__tests__/fixtures/github_dom_2025_02/github_pr_opened.html",
        "src/__tests__/fixtures/github_dom_2025_02/manifest.json",
    ].map((path) => [path, new Set(["private-repository"])]),
);

// The commit message lines that stay: ticket keyword, Depends-On, co-author.
const MECHANISM_LINE =
    /^\s*(?:(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|related to|part of)\s+MRGFY-\d+(?:\s*,\s*MRGFY-\d+)*|depends-on:\s*\S+|co-authored-by:.*)\s*$/i;

function findLeaks(text, { skipLine = () => false, exempt = new Set() } = {}) {
    const leaks = [];
    text.split("\n").forEach((line, index) => {
        if (skipLine(line)) {
            return;
        }
        for (const rule of RULES) {
            if (exempt.has(rule.id)) {
                continue;
            }
            for (const match of line.matchAll(rule.pattern)) {
                if (rule.allows?.(match)) {
                    continue;
                }
                leaks.push({
                    line: index + 1,
                    rule: rule.id,
                    label: rule.label,
                    match: match[0],
                });
            }
        }
    });
    return leaks;
}

function scanPullRequest(title, body) {
    return [
        ...findLeaks(title).map((leak) => ({ ...leak, where: "title" })),
        ...findLeaks(body, {
            skipLine: (line) => MECHANISM_LINE.test(line),
        }).map((leak) => ({ ...leak, where: `description:${leak.line}` })),
    ];
}

function scanFile(path) {
    // A symbolic link's target is tracked on its own; a deleted file has no text.
    if (!fs.lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
        return [];
    }
    const content = fs.readFileSync(path);
    if (content.includes(0)) {
        return [];
    }
    return findLeaks(content.toString("utf8"), {
        exempt: EXEMPTIONS.get(path),
    }).map((leak) => ({ ...leak, where: `${path}:${leak.line}` }));
}

function trackedFiles() {
    return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
        .split("\0")
        .filter(Boolean);
}

function main(argv) {
    let leaks;
    let scope;
    if (argv.includes("--pull-request")) {
        leaks = scanPullRequest(
            process.env.PULL_REQUEST_TITLE ?? "",
            process.env.PULL_REQUEST_BODY ?? "",
        );
        scope =
            "The pull request's title and description become the commit message on main.";
    } else {
        const files = trackedFiles();
        leaks = files.flatMap(scanFile);
        scope = `Scanned ${files.length} tracked files.`;
    }

    console.log(scope);
    if (leaks.length === 0) {
        console.log("Nothing names what Mergify keeps private.");
        return 0;
    }
    console.error(
        `\n${leaks.length} reference(s) to what Mergify keeps private:\n`,
    );
    for (const leak of leaks) {
        console.error(`  ${leak.where} — ${leak.label} — ${leak.match}`);
    }
    console.error(
        "\nThis repository is public. Say what the extension does without the\n" +
            "reference: AGENTS.md lists what stays out and the commit message\n" +
            "lines that stay.",
    );
    return 1;
}

if (require.main === module) {
    process.exit(main(process.argv.slice(2)));
}

module.exports = { findLeaks, scanFile, scanPullRequest };
