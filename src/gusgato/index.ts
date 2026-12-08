// Entry point for everything the gusgato fork adds. Upstream's src/index.tsx only does
// .use(gusgato) before its own pages, so the global hooks below cover every page.
import { Elysia } from "elysia";

import { WEBROOT } from "../helpers/env";
import { userService } from "../services/user";
import {
  injectAdminLink,
  injectAfterArticleOpen,
  injectSourceLink,
  mustChangeBanner,
} from "./inject";
import { admin } from "./pages/admin";
import { invite } from "./pages/invite";
import { ensureAdmin, isAdmin, mustChangePassword } from "./users";
import { GUSGATO_VERSION } from "./version";

console.log(`convertx-gusgato ${GUSGATO_VERSION}`);
ensureAdmin();

export const gusgato = new Elysia({ name: "gusgato" })
  .use(userService)
  .onAfterHandle({ as: "global" }, async ({ responseValue, request, jwt, cookie }) => {
    if (typeof responseValue !== "string" || !responseValue.startsWith("<")) return;
    let html = injectSourceLink(responseValue);
    const token = cookie.auth?.value;
    if (typeof token === "string" && token) {
      const payload = await jwt.verify(token);
      if (payload) {
        if (isAdmin(payload.id)) html = injectAdminLink(html, WEBROOT);
        const path = new URL(request.url).pathname;
        if (path.endsWith("/account") && mustChangePassword(payload.id)) {
          html = injectAfterArticleOpen(html, mustChangeBanner);
        }
      }
    }
    return html;
  })
  .use(admin)
  .use(invite);
