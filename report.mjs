// free shareable HTML report — the human link. The JSON payload stays the paid product.
const COLOR = { SAFE: "#31c48d", CAUTION: "#e3a008", DANGER: "#f05252", UNKNOWN: "#9ca3af" };

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function renderReport(rep, paidUrl) {
  const flags = rep.flags || [];
  const color = COLOR[rep.verdict] || COLOR.UNKNOWN;
  const rows = flags
    .map(
      (f) => `<tr>
      <td class="sev sev-${esc(f.severity)}">${esc(f.severity)}</td>
      <td><strong>${esc(f.id)}</strong><div class="muted ev">${esc(f.evidence)}</div></td>
      <td class="muted src">${esc(f.source)}</td>
    </tr>`,
    )
    .join("");

  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(rep.verdict)} — ${esc(rep.address.slice(0, 10))}… token check</title>
<meta property="og:title" content="${esc(rep.verdict)}: ${esc(rep.address)}">
<meta property="og:description" content="Automated token safety report — ${flags.length} flags, score ${esc(rep.score ?? "n/a")}. Paid per call over x402.">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0b0d10;color:#e6e8eb;font:15px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
main{max-width:820px;margin:0 auto;padding:32px 20px 64px}
.badge{display:inline-block;padding:6px 12px;border-radius:6px;font-weight:700;letter-spacing:.08em;color:#08090b;background:${color}}
h1{font-size:20px;margin:18px 0 4px}
.muted{color:#8b929c}
table{width:100%;border-collapse:collapse;margin-top:22px}
td,th{text-align:left;padding:10px 8px;border-top:1px solid #1c2027;vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.09em;color:#8b929c;border-top:0}
.sev{font-size:11px;text-transform:uppercase;letter-spacing:.08em;white-space:nowrap}
.sev-danger{color:#f05252}.sev-warn{color:#e3a008}.sev-info{color:#8b929c}
.src{font-size:12px;white-space:nowrap;width:1%;text-align:right}
.ev{margin-top:3px;padding-left:10px;border-left:2px solid #1c2027}
h1{word-break:break-all}
.cta{margin-top:34px;padding:16px;border:1px solid #171b21;border-radius:8px;background:#0e1115}
code{display:inline-block;background:#161a20;padding:3px 6px;border-radius:4px;font-size:13px;word-break:break-all;max-width:100%}
.lbl{font-size:11px;text-transform:uppercase;letter-spacing:.09em;margin-top:16px}
footer{margin-top:28px;font-size:12px;color:#6b7280}
a{color:${color}}
</style></head><body><main>
<div class="badge">${esc(rep.verdict)}</div>
<div class="muted lbl">token</div>
<h1>${esc(rep.address)}</h1>
<div class="muted">${esc(rep.chain)} · score ${esc(rep.score ?? "n/a")}/100 (higher is better) · ${esc(rep.confidence ?? "?")} of 1 confidence${rep.partial ? " · partial: a source timed out" : ""} · ${flags.filter((f) => f.severity === "pass").length} checks passed · ${flags.filter((f) => f.severity !== "info" && f.severity !== "pass").length} flagged</div>

<table><thead><tr><th>severity</th><th>finding</th><th>source</th></tr></thead>
<tbody>${rows || `<tr><td colspan="3" class="muted">no flags — nothing the checks could hold against it</td></tr>`}</tbody></table>

<p class="cta">This page is the summary. Agents call the paid JSON endpoint:
<code>${esc(paidUrl)}</code><br><span class="muted">USDC on Base, Polygon or Solana over x402. Sources fail to UNKNOWN rather than guessing.</span></p>

<footer>Generated ${esc(rep.generated_at || new Date().toISOString())} · johnny5 x402 · not financial advice</footer>
</main></body></html>`;
}
