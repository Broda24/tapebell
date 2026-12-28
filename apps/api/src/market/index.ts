import type { Context } from "../context";
import { fail } from "./http";
import { route } from "./handlers";

/**
 * Module market (Phase 2): bars, quote, search, provider status, feed status,
 * workspace/template storage and research proxy under /api/market/*.
 * Authentication, origin checks and rate limiting are provided by the shell.
 */
export async function handle(ctx: Context): Promise<Response> {
  try {
    return await route(ctx);
  } catch {
    return fail("unavailable", 503);
  }
}
