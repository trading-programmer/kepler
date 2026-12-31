// The web page (https://trading-programmer.github.io/kepler/): node site/build.mjs [out] puts it together in site/dist, and
// .github/workflows/site.yml brings that online. The plugins stand here as the README lists them, with their own icons, so
// there is one list to keep.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, "..");
export const URL_ = "https://trading-programmer.github.io/kepler/", REPO = "https://github.com/trading-programmer/kepler";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").trim();

// [question, answer]: also what a search engine is told of the page.
const QUESTIONS = [
  ["Is there a Jarvis for Claude Code?", "That is what Kepler is: an assistant with a voice that runs your Claude Code sessions, tells you which one needs you, and lets you answer from your phone. Unlike the one in the films it does not need a suit."],
  ["Does it work with GitHub Copilot, too?", "Yes. Kepler can run on Claude, on GitHub Copilot, or on both at once, and it shows the sessions of both side by side."],
  ["Which computers does it run on?", "Windows, macOS and Linux. Windows is the most tested, and a few plugins, such as meeting notes, only work there. The phone app is for Android; there is none for the iPhone yet."],
  ["Does my data leave my computer?", "Only to the providers and services you set up yourself. Kepler has no server of its own and no account. Your keys and what it remembers stay in a folder on your computer, and other devices need a token that you create. Once a day it asks GitHub whether there is a new version; you can switch that off. And once, after two days, it asks you for a star, and looks before that whether you have given one, if GitHub's own program is signed in on your computer."],
  ["Can it do something I don't want?", "A session asks before it runs a command you have not allowed. Only you can have it act outside, such as sending a message; people who write to you cannot."],
  ["Can I call it Jarvis?", "It listens to any name you give it. Kepler is only what it is called until you decide."],
  ["Is it finished?", "No. It grew out of one developer's daily assistant and is used every day, but expect rough edges. If something breaks, an issue on GitHub helps."],
  ["How do I get a new version?", "Kepler looks once a day and shows a small light when there is one. Run the line you installed it with again; your settings and what it knows stay."],
  ["How do I get rid of it?", "Run kepler remove in Kepler's folder. It ends Kepler and takes back what it put elsewhere, such as the entry in the Start menu. Then delete the folder; your data is in it, so that part is left to you."],
];

// The README's table of plugins → [{ id, name, what, needs }]. A plugin that stands in only one of the two is a mistake.
export function pluginsOf(readme, manifests) {
  const table = readme.split("\n## Built-in plugins\n")[1]?.split("\n## ")[0] ?? "";
  const rows = [...table.matchAll(/^\| ([^|*]+?) \| ([^|]+?) \| ([^|]+?) \|$/gm)].filter(([, name]) => name !== "Plugin" && !/^-+$/.test(name)).map(([, name, what, needs]) => ({ name: plain(name), what: plain(what), needs: plain(needs) }));
  const by = new Map(manifests.map((m) => [m.name.toLowerCase(), m.id])), found = rows.map((r) => ({ ...r, id: by.get(r.name.toLowerCase()) }));
  const lost = found.filter((r) => !r.id).map((r) => r.name), untold = manifests.filter((m) => !found.some((r) => r.id === m.id)).map((m) => m.name);
  if (lost.length || untold.length) throw new Error(`the README's plugins and plugins/ differ: ${[...lost.map((n) => `no plugin is called "${n}"`), ...untold.map((n) => `"${n}" is not in the README's table`)].join("; ")}`);
  return found;
}

export function build(out = path.join(HERE, "dist")) {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replaceAll("\r\n", "\n");
  const manifests = fs.readdirSync(path.join(ROOT, "plugins")).filter((d) => fs.existsSync(path.join(ROOT, "plugins", d, "plugin.json"))).map((d) => JSON.parse(read(`plugins/${d}/plugin.json`)));
  const plugins = pluginsOf(read("README.md"), manifests), version = JSON.parse(read("package.json")).version;
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "plugins"), { recursive: true });
  for (const d of ["img", "fonts"]) fs.cpSync(path.join(HERE, d), path.join(out, d), { recursive: true });
  for (const f of ["style.css", "main.js", "install.ps1", "install.sh"]) if (fs.existsSync(path.join(HERE, f))) fs.copyFileSync(path.join(HERE, f), path.join(out, f));
  fs.copyFileSync(path.join(ROOT, "vscode-extension/media/icon.svg"), path.join(out, "img/icon.svg"));
  for (const p of plugins) {
    p.icon = manifests.find((m) => m.id === p.id).icon;
    if (p.icon) fs.copyFileSync(path.join(ROOT, "plugins", p.id, p.icon), path.join(out, "plugins", `${p.id}${path.extname(p.icon)}`));
  }
  // one without an icon shows its first letter, as it does in the Marketplace
  const face = (p) => p.icon ? `<img src="plugins/${p.id}${path.extname(p.icon)}" width="44" height="44" alt="" loading="lazy">` : `<i aria-hidden="true">${esc(p.name[0])}</i>`;
  const jsonld = [
    { "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Kepler", alternateName: "Kepler, a Jarvis for Claude Code", applicationCategory: "DeveloperApplication", operatingSystem: "Windows, macOS, Linux, Android", softwareVersion: version, url: URL_, downloadUrl: `${REPO}/releases/latest`, license: "https://www.apache.org/licenses/LICENSE-2.0", image: `${URL_}img/share.jpg`, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }, description: "A free, open-source AI assistant you run yourself: it runs your Claude Code and GitHub Copilot sessions, answers when you talk, and calls your phone when a session needs you." },
    { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: QUESTIONS.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) },
  ];
  // Browsers keep a file for ten minutes: under a new name with every change, a new page never runs with an old script.
  const made = createHash("sha256").update(fs.readFileSync(path.join(HERE, "main.js"))).update(fs.readFileSync(path.join(HERE, "style.css"))).digest("hex").slice(0, 8);
  const parts = {
    made,
    url: URL_, repo: REPO, version, count: String(plugins.length), jsonld: JSON.stringify(jsonld).replace(/</g, "\\u003c"),
    plugins: plugins.map((p) => `<li><button type="button" aria-pressed="false" data-what="${esc(p.what)}" data-needs="${esc(p.needs === "—" ? "" : p.needs)}">${face(p)}<span>${esc(p.name)}</span></button></li>`).join("\n"),
    faq: QUESTIONS.map(([q, a], i) => `<details${i ? "" : " open"}><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("\n"),
  };
  const html = fs.readFileSync(path.join(HERE, "index.html"), "utf8").replace(/\{\{(\w+)\}\}/g, (all, k) => { if (!(k in parts)) throw new Error(`index.html asks for ${all}`); return parts[k]; });
  fs.writeFileSync(path.join(out, "index.html"), html);
  fs.writeFileSync(path.join(out, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${URL_}sitemap.xml\n`);
  fs.writeFileSync(path.join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${URL_}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url></urlset>\n`);
  return { out, version, plugins: plugins.length };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(build(process.argv[2] && path.resolve(process.argv[2])));
