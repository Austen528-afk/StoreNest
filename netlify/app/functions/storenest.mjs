import route from "../router.mjs";
export const config = {path:["/api/*", "/shop/:slug/:item", "/advert/:slug/:item/:art"]};
export default function storenest(request, context) {
  if (process.env.STORENEST_RELEASE !== "main" || (context?.deploy?.context ?? process.env.CONTEXT) !== "production")
    return new Response(null,{status:404,headers:{"cache-control":"no-store"}});
  return route(request);
}
