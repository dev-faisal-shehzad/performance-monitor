// Vercel entry point: every route is rewritten to this function (see vercel.json),
// and the Express app does its own routing. Vercel runs the exported handler.
import { createApp } from "../app.js";

// Log env var presence at cold-start (values are secret; only log presence).
console.log("[startup] SUPABASE_URL set:", !!process.env.SUPABASE_URL);
console.log("[startup] SUPABASE_SERVICE_ROLE_KEY set:", !!process.env.SUPABASE_SERVICE_ROLE_KEY);
console.log("[startup] GUARDIAN_TOKEN set:", !!process.env.GUARDIAN_TOKEN);

const app = createApp();
export default app;
