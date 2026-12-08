// Small additions to upstream's server-rendered HTML, made by string insertion after the
// handler runs, so that upstream's page and component files stay untouched (no merge
// conflicts). If upstream markup changes and an anchor is not found, the page is served
// unchanged; tests/gusgato/inject.test.ts catches that on the next upstream merge.
import { GUSGATO_SOURCE_URL, GUSGATO_VERSION } from "./version";

const linkClass = "text-accent-600 transition-all hover:text-accent-500 hover:underline";

export function injectAdminLink(html: string, webroot: string): string {
  const anchor = html.indexOf(`href="${webroot}/account"`);
  if (anchor < 0) return html;
  const li = html.lastIndexOf("<li", anchor);
  if (li < 0) return html;
  return `${html.slice(0, li)}<li><a class="${linkClass}" href="${webroot}/admin">Admin</a></li>${html.slice(li)}`;
}

export function injectSourceLink(html: string): string {
  const end = html.lastIndexOf("</footer>");
  if (end < 0) return html;
  const block =
    `<div class="pb-4 text-center text-xs text-neutral-600">` +
    `<a class="hover:text-accent-500" href="${GUSGATO_SOURCE_URL}">convertx-gusgato ${GUSGATO_VERSION} source (AGPL-3.0)</a></div>`;
  return `${html.slice(0, end)}${block}${html.slice(end)}`;
}

export function injectAfterArticleOpen(html: string, fragment: string): string {
  const marker = '<article class="article">';
  const i = html.indexOf(marker);
  if (i < 0) return html;
  const at = i + marker.length;
  return `${html.slice(0, at)}${fragment}${html.slice(at)}`;
}

export const mustChangeBanner =
  '<div class="mb-4 rounded-sm border border-accent-500/40 bg-accent-500/10 px-3 py-2" role="status">' +
  "<p>An admin set a temporary password for you. Enter it as the current password and choose a new one to continue.</p></div>";
