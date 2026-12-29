// Mergify's row in the summary card of GitHub's pull request Overview page:
// one row, built like GitHub's own above it, with the state's icon, its title,
// a line of words and links under it, and the buttons at the right.

import { LOGO_BLACK_SVG, parseSvg } from "./logo.js";
import {
    appendJoined,
    octicon,
    summaryParts,
} from "./queueConditionsSection.js";

// GitHub's icon column and the gap after it, measured on its own row.
const ICON_SIZE = 42;
const ICON_GAP = 9;

function _dashboardLink(size) {
    const link = document.createElement("a");
    link.href = "https://dashboard.mergify.com";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = "Open Mergify dashboard";
    link.setAttribute("aria-label", "Open Mergify dashboard");
    link.style.cssText = `display:block;width:${size}px;height:${size}px;border-radius:50%;`;
    const logo = parseSvg(LOGO_BLACK_SVG);
    // The text's colour, so that the logo follows whichever theme is shown.
    for (const path of logo.querySelectorAll(":scope > g > path"))
        path.style.fill = "var(--fgColor-default, #1f2328)";
    logo.setAttribute("width", String(size));
    logo.setAttribute("height", String(size));
    logo.style.display = "block";
    link.appendChild(logo);
    return link;
}

// The state's icon with Mergify's logo on it, or the logo alone.
function _iconColumn(view) {
    const column = document.createElement("div");
    column.style.cssText = `position:relative;flex:none;display:grid;place-items:center;width:${ICON_SIZE}px;height:${ICON_SIZE}px;border-radius:50%;`;
    if (!view) {
        column.appendChild(_dashboardLink(28));
        return column;
    }
    // GitHub's halo is the muted shade of its circle's colour.
    const [, tone] = view.circle.split("-");
    column.style.backgroundColor = `var(--bgColor-${tone}-muted)`;
    const circle = document.createElement("div");
    circle.className = `${view.circle} fgColor-onEmphasis`;
    circle.style.cssText = `display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background-color:${view.fill};color:var(--fgColor-onEmphasis, #fff);`;
    circle.appendChild(octicon(view.icon));
    const badge = _dashboardLink(16);
    badge.style.cssText +=
        "position:absolute;right:-1px;bottom:-1px;background:var(--bgColor-default, #fff);box-shadow:0 0 0 2px var(--bgColor-default, #fff);";
    column.append(circle, badge);
    return column;
}

function _link({ href, text }) {
    const link = document.createElement("a");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.style.color = "var(--fgColor-accent, #0969da)";
    link.textContent = text;
    return link;
}

function _conditionsToggle(body, onToggle) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.setAttribute("data-mergify-conditions-toggle", "");
    toggle.style.cssText =
        "border:0;background:none;padding:0;font:inherit;cursor:pointer;color:var(--fgColor-accent, #0969da);";
    const label = () => {
        toggle.setAttribute("aria-expanded", String(!body.hidden));
        toggle.textContent = body.hidden
            ? "Show conditions"
            : "Hide conditions";
    };
    label();
    toggle.onclick = () => {
        body.hidden = !body.hidden;
        label();
        onToggle(!body.hidden);
    };
    return toggle;
}

// view: what the queue's state shows (sectionView), null when there is none to
// tell, and Mergify's name stands for it; links: [{ href, text }]; buttons:
// the nodes at the right, the main one last; expanded, onToggle and times: as
// for buildQueueSection.
export function buildOverviewRow({
    view,
    note = null,
    links,
    buttons,
    expanded,
    onToggle,
    times,
}) {
    const header = document.createElement("div");
    // In a narrow card the buttons go under the text.
    header.style.cssText =
        "display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 16px;";

    const lead = document.createElement("div");
    lead.style.cssText = `display:flex;align-items:flex-start;gap:${ICON_GAP}px;flex:1 1 300px;min-width:0;`;
    const text = document.createElement("div");
    text.style.cssText = "flex:1;min-width:0;";
    const title = document.createElement("h3");
    title.style.cssText =
        "margin:0;font-size:16px;font-weight:600;line-height:20px;overflow-wrap:anywhere;";
    title.textContent = view?.title ?? "Mergify";
    const subtitle = document.createElement("p");
    subtitle.className = "fgColor-muted mb-0";
    subtitle.setAttribute("data-mergify-conditions-summary", "");
    subtitle.style.cssText =
        "margin:0;font-size:14px;line-height:21px;overflow-wrap:anywhere;color:var(--fgColor-muted, #59636e);";
    text.append(title, subtitle);
    lead.append(_iconColumn(view), text);
    header.appendChild(lead);

    if (buttons.length > 0) {
        const actions = document.createElement("div");
        actions.style.cssText =
            "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-left:auto;";
        actions.append(...buttons);
        header.appendChild(actions);
    }

    const parts = view ? summaryParts(view, times) : [];
    if (note) parts.push(document.createTextNode(note));
    let body = null;
    if (view?.hasConditions) {
        body = document.createElement("div");
        body.setAttribute("data-mergify-conditions-body", "");
        body.style.cssText = `padding:8px 16px 12px ${16 + ICON_SIZE + ICON_GAP}px;min-width:0;background:var(--bgColor-muted, #f6f8fa);border-top:1px solid var(--borderColor-muted, #d1d9e0b3);`;
        body.appendChild(view.body());
        body.hidden = !expanded;
        parts.push(_conditionsToggle(body, onToggle));
    } else if (view?.checksRunIn) {
        parts.push(view.checksRunIn());
    }
    const linkGroup = document.createElement("span");
    linkGroup.style.whiteSpace = "nowrap";
    appendJoined(linkGroup, links.map(_link));
    parts.push(linkGroup);
    appendJoined(subtitle, parts);

    return body ? [header, body] : [header];
}
