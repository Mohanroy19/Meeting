// Nested route for GET /api/rooms/:roomId. On non-Next Vercel projects the
// sibling catch-all function only matches a single segment after /api/, so
// room lookups need this dedicated dynamic route. It re-exports the shared
// proxy handler, which forwards by full request path.
export { default } from "../[...path].ts";
