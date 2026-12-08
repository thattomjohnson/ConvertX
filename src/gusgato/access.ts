/**
 * /admin sits behind a Cloudflare Access app (path-scoped to /admin*). As a guard against that app
 * being removed or misconfigured: a request that came through Cloudflare (it carries
 * Cf-Connecting-Ip) but has no Access JWT is refused. LAN and tailnet requests never carry
 * Cf-Connecting-Ip, so they pass. The admin role is still required either way. The JWT's signature
 * is not checked here; this is a tripwire, not the lock. Set ADMIN_ACCESS_GUARD=false to turn it
 * off.
 */
export function accessGuard(request: Request): string | null {
  if (process.env.ADMIN_ACCESS_GUARD?.toLowerCase() === "false") return null;
  const viaCloudflare = request.headers.has("cf-connecting-ip");
  const hasAccessJwt = request.headers.has("cf-access-jwt-assertion");
  if (viaCloudflare && !hasAccessJwt) {
    return "The admin pages are only available behind Cloudflare Access, or on the LAN.";
  }
  return null;
}
