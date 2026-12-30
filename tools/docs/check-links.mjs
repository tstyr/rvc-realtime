// Markdown の、リポジトリ内へのリンク (ファイルと見出し) が切れていないか確かめる。外部の URL は見ない。
//   node tools/docs/check-links.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.md"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter((file) => file && !file.includes("/third_party/") && existsSync(join(root, file)));

const withoutCode = (text) =>
  text.replace(/^(`{3,}|~{3,})[\s\S]*?^\1[^\n]*$/gm, "").replace(/<!--[\s\S]*?-->/g, "");

/** GitHub が見出しに付ける id。 */
function anchors(file) {
  const seen = new Map();
  const ids = new Set();
  const text = withoutCode(readFileSync(join(root, file), "utf8"));
  for (const [, heading] of text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*$/gm)) {
    const base = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    ids.add(n ? `${base}-${n}` : base);
  }
  for (const [, id] of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) ids.add(id);
  return ids;
}

const broken = [];
let checked = 0;
for (const file of files) {
  const text = withoutCode(readFileSync(join(root, file), "utf8")).replace(/`[^`\n]*`/g, "");
  const targets = [
    ...text.matchAll(/\]\(<?([^()\s>]+(?:\([^()\s]*\)[^()\s>]*)*)>?(?:\s+"[^"]*")?\)/g),
    ...text.matchAll(/<(?:img|a)\s[^>]*?(?:src|href)="([^"]+)"/g),
  ];
  for (const [, target] of targets) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    checked += 1;
    const [path, anchor] = decodeURIComponent(target).split("#");
    const to = path ? normalize(join(dirname(file), path)) : file;
    if (to.startsWith("..") || !existsSync(join(root, to)))
      broken.push(`${file}: ${target} (ファイルが無い)`);
    else if (anchor && to.endsWith(".md") && !anchors(to).has(anchor))
      broken.push(`${file}: ${target} (見出しが無い)`);
  }
}
for (const line of broken) console.error(line);
console.log(`${files.length} files, ${checked} links, ${broken.length} broken`);
process.exitCode = broken.length ? 1 : 0;
