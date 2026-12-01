// The station's search: forgiving over the drawn nodes' names (entities, atlas units — a unit by its path too) and the
// facts' words. Every hit names the node to fly to: an entity or unit itself, a fact its home node.

export const norm = (s) => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

// How well q matches text, 0 to 1: the whole text, its start, a word inside it, anywhere inside it, all of q's words,
// q's letters in order (the fewer gaps, the better).
export function fuzzy(q, text) {
  q = norm(q).trim();
  const t = norm(text);
  if (!q || !t) return 0;
  if (t === q) return 1;
  const at = t.indexOf(q);
  if (at === 0) return 0.92;
  if (at > 0) return (/[a-z0-9]/.test(t[at - 1]) ? 0.74 : 0.84) - Math.min(0.1, at / 500);
  const words = q.split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => t.includes(w))) return 0.62;
  if (q.length < 3) return 0;
  let j = 0, last = -1, gaps = 0;
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] !== q[j]) continue;
    if (last >= 0) gaps += i - last - 1;
    last = i; j++;
  }
  if (j < q.length) return 0;
  return Math.max(0.05, 0.45 - gaps / (q.length * 12));
}

// The words a fact search asks SQLite for (each must appear), the longest first, at most three.
export const factTerms = (q) => [...new Set(String(q ?? "").toLowerCase().split(/[^\p{L}\p{N}._-]+/u).filter((w) => w.length >= 3))].sort((a, b) => b.length - a.length).slice(0, 3);

const excerpt = (text, q) => {
  const t = String(text ?? "").replace(/\s+/g, " ").trim(), at = norm(t).indexOf(norm(q).split(/\s+/)[0] ?? "");
  const from = Math.max(0, (at < 0 ? 0 : at) - 50);
  return `${from ? "…" : ""}${t.slice(from, from + 170)}${t.length > from + 170 ? "…" : ""}`;
};

// nodes: the drawn graph's nodes; facts: candidate rows { id, content, created_at } (matched by SQL); homes: fact id →
// its home node's index. → at most `limit` hits { type: entity | unit | fact, key, label, sub, score, factId? }.
export function rank(q, nodes, facts, homes, limit = 10) {
  const hits = [];
  nodes.forEach((n) => {
    const unit = n.kind === "code";
    const s = Math.max(fuzzy(q, n.name), unit ? fuzzy(q, n.key.slice(5)) * 0.9 : 0);
    if (s < 0.2) return;
    hits.push({ type: unit ? "unit" : "entity", key: n.key, label: n.name, sub: unit ? [n.repo, n.area].filter(Boolean).join(" · ") : `${n.kind} · ${n.factCount ?? 0} facts`, score: s + Math.min(0.04, Math.log10(1 + (n.factCount ?? 0)) / 60) });
  });
  const words = factTerms(q);
  for (const f of facts) {
    const home = homes.get(f.id);
    if (home == null) continue;
    const s = fuzzy(q, f.content), text = String(f.content ?? "").toLowerCase();
    const cover = words.length ? words.filter((w) => text.includes(w)).length / words.length : 0;
    const score = Math.max(s, 0.55 * cover) * 0.9;
    if (score < 0.2) continue;
    hits.push({ type: "fact", key: nodes[home].key, factId: f.id, label: excerpt(f.content, q), sub: `fact · ${nodes[home].name}`, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
