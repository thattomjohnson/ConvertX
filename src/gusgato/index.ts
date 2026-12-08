// Entry point for everything the gusgato fork adds. Upstream's src/index.tsx only does
// .use(gusgato) before its own pages, so the global hooks below cover every page.
import { Elysia, t } from "elysia";

import { WEBROOT } from "../helpers/env";
import { userService } from "../services/user";
import {
  forgotLink,
  injectAdminLink,
  injectAfterArticleOpen,
  injectBeforeFormEnd,
  injectSourceLink,
  mustChangeBanner,
  notifyForm,
} from "./inject";
import { mailEnabled } from "./mail";
import { getNotify, setNotify, startNotifier } from "./notify";
import { admin } from "./pages/admin";
import { invite } from "./pages/invite";
import { reset } from "./pages/reset";
import { ensureAdmin, isAdmin, mustChangePassword } from "./users";
import { GUSGATO_VERSION } from "./version";

console.log(`convertx-gusgato ${GUSGATO_VERSION} (email ${mailEnabled() ? "on" : "off"})`);
ensureAdmin();
if (!process.env.CONVERTX_TEST_ROOT) startNotifier();

export const gusgato = new Elysia({ name: "gusgato" })
  .use(userService)
  .onAfterHandle({ as: "global" }, async ({ responseValue, request, jwt, cookie }) => {
    if (typeof responseValue !== "string" || !responseValue.startsWith("<")) return;
    const path = new URL(request.url).pathname;
    let html = injectSourceLink(responseValue);
    if (path.endsWith("/login") && mailEnabled()) {
      html = injectBeforeFormEnd(html, forgotLink(WEBROOT));
    }
    const token = cookie.auth?.value;
    if (typeof token === "string" && token) {
      const payload = await jwt.verify(token);
      if (payload) {
        const id = Number(payload.id);
        if (isAdmin(id)) html = injectAdminLink(html, WEBROOT);
        if (path.endsWith("/account")) {
          if (mustChangePassword(id)) html = injectAfterArticleOpen(html, mustChangeBanner);
          else if (mailEnabled())
            html = injectAfterArticleOpen(html, notifyForm(WEBROOT, getNotify(id)));
        }
      }
    }
    return html;
  })
  .post(
    "/account/notifications",
    ({ user, body, redirect }) => {
      setNotify(Number(user.id), body.on === "1");
      return redirect(`${WEBROOT}/account`, 303);
    },
    { auth: true, body: t.Object({ on: t.String() }) },
  )
  .use(admin)
  .use(invite)
  .use(reset);
