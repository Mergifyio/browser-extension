// A scenario is a state of a pull request page that a screenshot of what the
// extension draws shows: a recorded page, and what github.com answers the
// extension on it. The scenarios live in fixtures/scenarios/, one JSON file
// per set; see fixtures/README.md for their format. scenarios.test.js renders
// every one with the extension and checks it draws what the scenario shows.
//
// Plain CommonJS on Node's own modules, so that any Node script can import it.
const fs = require("node:fs");
const path = require("node:path");

const FIXTURES_ROOT = path.resolve(__dirname, "fixtures");
const SCENARIOS_ROOT = path.join(FIXTURES_ROOT, "scenarios");

// The id the checks page gives the Mergify Merge Queue check run: any one
// does, the extension reads it there before fetching the run.
const MERGE_QUEUE_CHECK_RUN_ID = "1";

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

// Every scenario of every set, its page completed from its era's manifest:
// the path it was recorded at and the status comment the extension reads.
function listScenarios() {
    return fs
        .readdirSync(SCENARIOS_ROOT)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .flatMap((fileName) => {
            const set = readJson(path.join(SCENARIOS_ROOT, fileName));
            return set.scenarios.map((scenario) => {
                const { era, file } = scenario.page;
                const manifest = readJson(
                    path.join(FIXTURES_ROOT, era, "manifest.json"),
                );
                if (!manifest.pages[file])
                    throw new Error(
                        `${fileName}, "${scenario.name}": ${era} records no page ${file}`,
                    );
                const { path: pagePath, statusCommentId } =
                    manifest.pages[file];
                return {
                    ...scenario,
                    set: fileName.replace(/\.json$/, ""),
                    page: { era, file, path: pagePath, statusCommentId },
                    payload: { ...set.payload, ...scenario.payload },
                };
            });
        });
}

const escapeHtml = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const base64Url = (json) =>
    Buffer.from(JSON.stringify(json)).toString("base64url");

const html = (body) => ({ contentType: "text/html", body });
const json = (value) => ({
    contentType: "application/json",
    body: JSON.stringify(value),
});

// What github.com answers the extension on the scenario's page, by path, for
// a request of that path to read: the recorded page, the pull request's
// checks page linking the Mergify Merge Queue check run, that run with the
// payload in its summary, the merge box's checks, none running or failed,
// and, when the page has one, the status comment's source carrying the
// payload too. Any other path is not part of the scenario.
function githubAnswers(scenario) {
    const { page, checkTitle, payload } = scenario;
    const pullPath = new URL(page.path, "https://github.com").pathname;
    const repositoryPath = pullPath.replace(/\/pull\/\d+$/, "");
    const answers = {
        [pullPath]: html(
            fs.readFileSync(
                path.join(FIXTURES_ROOT, page.era, `${page.file}.html`),
                "utf8",
            ),
        ),
        [`${pullPath}/checks`]: html(
            `<a href="${pullPath}/checks?check_run_id=${MERGE_QUEUE_CHECK_RUN_ID}">\n  <span>Mergify Merge Queue</span></a>`,
        ),
        [`${repositoryPath}/runs/${MERGE_QUEUE_CHECK_RUN_ID}`]: html(
            `<h2>${escapeHtml(checkTitle)}</h2><div class="markdown-body"><p dir="auto"><span itemprop="mergify.v1.${base64Url(payload)}"></span></p></div>`,
        ),
        [`${pullPath}/page_data/status_checks`]: json({ statusChecks: [] }),
    };
    if (page.statusCommentId) {
        const source = `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${JSON.stringify(payload)}\n-*- Mergify Payload End -*-\n-->`;
        answers[
            `${repositoryPath}/issue_comments/${page.statusCommentId}/edit_form`
        ] = html(
            `<form><textarea name="issue_comment[body]">${escapeHtml(source)}</textarea></form>`,
        );
    }
    return answers;
}

module.exports = { listScenarios, githubAnswers };
