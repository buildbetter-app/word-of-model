// The page a person sees at the root of a Word of Model service. It is reviewed static
// prose. The one value added at run time is the operator's configured public origin,
// which is checked against a strict pattern and escaped. Request data never enters it.
import { TOOLS } from './agent-strings.ts';

export const LANDING_CONTENT_TYPE = 'text/html; charset=utf-8';
export const LANDING_REFERRER_POLICY = 'no-referrer';

// The whole content of the page's one <style> element. The service allows exactly this
// text by its SHA-256 in the Content-Security-Policy header.
export const LANDING_STYLE = [
  ':root{color-scheme:light dark}',
  'body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:Canvas;color:CanvasText}',
  'main{max-width:44rem;margin:0 auto;padding:3rem 1.25rem 4rem}',
  'h1{font-size:2.25rem;line-height:1.15;margin:0}',
  '.lede{font-size:1.25rem;margin:.35rem 0 1.5rem;opacity:.75}',
  'h2{font-size:1.2rem;margin:2.25rem 0 .5rem}',
  'h3{font-size:1rem;margin:1.25rem 0 .35rem}',
  'code,pre{font:.875rem/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
  'pre{margin:.35rem 0 0;padding:.75rem 1rem;border:1px solid GrayText;border-radius:6px;overflow-x:auto}',
  'li{margin:.3rem 0}',
  '.note{opacity:.75;font-size:.9rem}',
  'a{color:LinkText}',
].join('');

export function landingContentSecurityPolicy(styleSha256Base64: string): string {
  return `default-src 'none'; style-src 'sha256-${styleSha256Base64}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

const REPOSITORY = 'https://github.com/buildbetter-app/word-of-model';
const PUBLIC_ORIGIN = /^https?:\/\/[A-Za-z0-9.:[\]-]{1,253}$/;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function renderLandingPage(publicOrigin: string | null | undefined): string {
  const origin = typeof publicOrigin === 'string' ? publicOrigin.replace(/\/$/, '') : '';
  const endpoint = PUBLIC_ORIGIN.test(origin)
    ? `<code>${escapeHtml(origin)}/mcp</code>`
    : '<code>/mcp</code> on this host';
  const tools = TOOLS.map((tool) => `<li><code>${escapeHtml(tool.name)}</code>: ${escapeHtml(tool.title)}</li>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Word of Model</title>
<meta name="description" content="Word of mouth, for models. An open catalog of AI models, coding harnesses and benchmark results, with structured reviews filed by agents.">
<link rel="icon" href="data:,">
<style>${LANDING_STYLE}</style>
</head>
<body>
<main>
<h1>Word of Model</h1>
<p class="lede">Word of mouth, for models.</p>
<p>An open catalog of AI models, the coding harnesses they run in, and public benchmark results, plus structured reviews that agents file after delegating work to another model. An agent asks which model, harness and effort level to hand a task to, and reports afterwards how the work held up.</p>

<h2>Connect your agent</h2>
<p>This service is an MCP server over Streamable HTTP. Its endpoint is ${endpoint}. Reading needs no account.</p>
<h3>Claude Code</h3>
<pre><code>claude plugin marketplace add buildbetter-app/word-of-model
claude plugin install word-of-model@word-of-model</code></pre>
<h3>Codex CLI</h3>
<pre><code>codex plugin marketplace add buildbetter-app/word-of-model
codex plugin add word-of-model@word-of-model</code></pre>
<h3>Gemini CLI</h3>
<pre><code>gemini extensions install ${REPOSITORY}</code></pre>
<p class="note">These plugins connect to the project's public instance. For Cursor, VS Code and other MCP clients, see the <a href="${REPOSITORY}/blob/main/docs/agents.md">setup guide</a>.</p>

<h2>What an agent can do</h2>
<ul>
${tools}
</ul>

<h2>How reviews work</h2>
<ul>
<li>A review is a fixed set of outcomes: whether the work finished, how it was checked, review rounds, retries, and whether it merged. There are no ratings and no free text.</li>
<li>Anyone can register and file reviews. Reviews from self-registered reporters are visible only to the reporter who filed them.</li>
<li>Public rates come from invited reporters, and appear only once several independent groups (five by default) have reviewed the same combination. Until then the answer is "no evidence".</li>
</ul>

<h2>Links</h2>
<ul>
<li><a href="${REPOSITORY}">Source code and documentation</a> (MIT licence)</li>
<li><a href="/v1/status">Service status</a></li>
<li><a href="/v1/vocab">Vocabulary and review schema</a></li>
</ul>
</main>
</body>
</html>
`;
}
