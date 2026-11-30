// AXIOM — demo account gating and public demo credentials.
// Demo credentials are intentionally static for a disposable showcase database.
// Never use them for a real school or any database containing real personal data.
// Production only exposes/seeds these accounts when explicitly enabled.

export type DemoAccount = { username: string; role: string };

/** Public, shared credential for the isolated AXIOM showcase database only. */
export const DEMO_PASSWORD = "AxiomDemo2026!";

/** Demo account identities (public info: usernames + roles only). */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  { username: "sysadmin", role: "SUPER_ADMIN" },
  { username: "principal", role: "ADMIN" },
  { username: "ahmed.t", role: "TEACHER" },
  { username: "sara.t", role: "TEACHER" },
];

function envFlag(env: Record<string, string | undefined>, name: string): boolean {
  const v = env[name];
  return v === "1" || v === "true";
}

/** Accounts to display on the login screen ([] = hide the block). */
export function demoAccountsFor(env: Record<string, string | undefined> = process.env): DemoAccount[] {
  if (envFlag(env, "AXIOM_DEMO_ACCOUNTS")) return DEMO_ACCOUNTS;
  if (env.AXIOM_DEMO_ACCOUNTS === "0" || env.AXIOM_DEMO_ACCOUNTS === "false") return [];
  return env.NODE_ENV === "production" ? [] : DEMO_ACCOUNTS;
}

/** May the seed create demo users in this environment? */
export function shouldSeedDemoUsers(env: Record<string, string | undefined> = process.env): boolean {
  if (envFlag(env, "AXIOM_DEMO_SEED")) return true;
  return env.NODE_ENV !== "production";
}

/** Per-account override for operators; otherwise use the public demo password. */
export function demoSeedPassword(
  username: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const key = `AXIOM_SEED_PASSWORD_${username.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}`;
  const value = env[key];
  return value && value.length >= 12 ? value : DEMO_PASSWORD;
}
