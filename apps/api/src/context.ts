import type { Database } from "./database";
export interface Context {
  request: Request;
  url: URL;
  owner: string;
  db: Database;
  env: Record<string, string | undefined>;
  readInternal?: (url: URL, signal: AbortSignal) => Promise<Response>;
}
