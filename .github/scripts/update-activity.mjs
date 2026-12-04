// Rewrites the block between <!--RECENT_ACTIVITY:start--> and <!--RECENT_ACTIVITY:end-->
// in README.md with the user's latest public GitHub activity. No dependencies (Node 20+).

import { readFile, writeFile } from "node:fs/promises";

const USER = process.env.GH_USERNAME || "PlutonusDev";
const TOKEN = process.env.GITHUB_TOKEN;
const MAX_ITEMS = Number(process.env.MAX_ITEMS || 6);
const README = "README.md";
const START = "<!--RECENT_ACTIVITY:start-->";
const END = "<!--RECENT_ACTIVITY:end-->";

async function api(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "readme-activity",
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

const repoLink = (name) => `[${name.split("/")[1]}](https://github.com/${name})`;
const date = (iso) =>
  new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "Australia/Brisbane" });
const clean = (s) => s.replace(/[[\]|<>]/g, "").replace(/\s+/g, " ").trim();
const short = (s, n = 72) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

// The events API no longer includes PR titles, so look them up (cached).
const prCache = new Map();
async function prTitle(repo, number) {
  const key = `${repo}#${number}`;
  if (!prCache.has(key)) {
    prCache.set(key, api(`/repos/${repo}/pulls/${number}`).then((p) => p.title).catch(() => null));
  }
  return prCache.get(key);
}

// Turn one event into { key, render() } or null to skip it.
function describe(ev) {
  const { type, repo, payload: p } = ev;
  const r = repo.name;
  switch (type) {
    case "PullRequestEvent": {
      const n = p.number ?? p.pull_request?.number;
      const merged = p.action === "merged" || (p.action === "closed" && p.pull_request?.merged);
      const verb = merged ? "🟣 Merged" : p.action === "opened" ? "🔀 Opened" : p.action === "closed" ? "✖️ Closed" : null;
      if (!verb) return null;
      return {
        key: `pr:${r}#${n}`,
        render: async () => {
          const t = (await prTitle(r, n)) ?? p.pull_request?.title;
          const url = `https://github.com/${r}/pull/${n}`;
          return `${verb} PR [#${n}${t ? ` ${short(clean(t))}` : ""}](${url}) in ${repoLink(r)}`;
        },
      };
    }
    case "IssuesEvent": {
      const verb = { opened: "🐛 Opened", closed: "✅ Closed", reopened: "🔁 Reopened" }[p.action];
      if (!verb) return null;
      const i = p.issue;
      return {
        key: `issue:${r}#${i.number}`,
        render: async () => `${verb} issue [#${i.number} ${short(clean(i.title))}](${i.html_url}) in ${repoLink(r)}`,
      };
    }
    case "IssueCommentEvent": {
      if (p.action !== "created") return null;
      const i = p.issue;
      return {
        key: `comment:${r}#${i.number}`,
        render: async () => `💬 Commented on [#${i.number} ${short(clean(i.title))}](${p.comment?.html_url ?? i.html_url}) in ${repoLink(r)}`,
      };
    }
    case "PushEvent": {
      const branch = (p.ref || "").replace("refs/heads/", "");
      return {
        key: `push:${r}:${branch}`,
        render: async () => `⬆️ Pushed to \`${branch}\` in ${repoLink(r)}`,
      };
    }
    case "CreateEvent":
      if (p.ref_type !== "repository") return null;
      return { key: `create:${r}`, render: async () => `✨ Created ${repoLink(r)}` };
    case "ReleaseEvent":
      if (p.action !== "published") return null;
      return {
        key: `release:${r}:${p.release.tag_name}`,
        render: async () => `🚀 Released [${clean(p.release.name || p.release.tag_name)}](${p.release.html_url}) in ${repoLink(r)}`,
      };
    case "ForkEvent":
      return { key: `fork:${r}`, render: async () => `🍴 Forked ${repoLink(r)}` };
    case "WatchEvent":
      return { key: `star:${r}`, render: async () => `⭐ Starred ${repoLink(r)}` };
    case "PublicEvent":
      return { key: `public:${r}`, render: async () => `🎉 Made ${repoLink(r)} public` };
    default:
      return null;
  }
}

const events = await api(`/users/${USER}/events/public?per_page=100`);
events.sort((a, b) => b.created_at.localeCompare(a.created_at));

const picked = [];
const seen = new Set();
for (const ev of events) {
  const d = describe(ev);
  if (!d || seen.has(d.key)) continue;
  seen.add(d.key);
  picked.push({ ...d, at: ev.created_at });
  if (picked.length >= MAX_ITEMS) break;
}

const lines = await Promise.all(picked.map(async (d) => `- ${await d.render()} <sub>· ${date(d.at)}</sub>`));
const block = lines.length ? lines.join("\n") : "_Nothing public lately. Probably heads-down on something._";

const readme = await readFile(README, "utf8");
const s = readme.indexOf(START);
const e = readme.indexOf(END);
if (s === -1 || e === -1 || e < s) throw new Error("Activity markers not found in README.md");

const next = `${readme.slice(0, s + START.length)}\n${block}\n${readme.slice(e)}`;
if (next !== readme) {
  await writeFile(README, next);
  console.log("README updated:\n" + block);
} else {
  console.log("No change.");
}
