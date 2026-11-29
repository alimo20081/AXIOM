// AXIOM — demo account gating (Phase B review correction; Wave 3 hardening).
// Phase B shipped demo credentials that were ALWAYS rendered on the login
// page and ALWAYS seeded, with a UI note claiming "removed in production"
// that had no mechanism behind it. This module is that mechanism:
//
//  * the login screen lists demo accounts only outside production, or when
//    AXIOM_DEMO_ACCOUNTS=1 explicitly re-enables them (staging demos);
//    AXIOM_DEMO_ACCOUNTS=0 hides them even in development.
//  * the seed creates demo users only outside production, or when
//    AXIOM_DEMO_SEED=1 is set (explicit, auditable operator choice). In
//    production without the override the seed refuses and exits so fixed
//    passwords can never become production defaults.
//
//  * Wave 3 (credential rotation): this module carries USERNAMES and ROLES
//    only — never passwords. Passwords come from the operator's environment
//    at seed time (see demoSeedPassword); nothing secret ships in source,
//    in the client bundle, or on the login screen.

export type DemoAccount = { username: string; role: string };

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
  if (envFlag(env, "AXIOM_DEMO_ACCOUNTS")) return DEMO_ACCOUNTS; // explicit on (staging)
  if (env.AXIOM_DEMO_ACCOUNTS === "0" || env.AXIOM_DEMO_ACCOUNTS === "false") return []; // explicit off
  return env.NODE_ENV === "production" ? [] : DEMO_ACCOUNTS; // default: dev on, prod off
}

/** May the seed create fixed-password demo users in this environment? */
export function shouldSeedDemoUsers(env: Record<string, string | undefined> = process.env): boolean {
  if (envFlag(env, "AXIOM_DEMO_SEED")) return true; // explicit operator override
  return env.NODE_ENV !== "production";
}

/** Seed-time password for a demo account: the operator's environment, or
 *  null (the seed then generates a random one-time password and prints it
 *  to the operator's console once — never a fixed literal in source). */
export function demoSeedPassword(
  username: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const key = `AXIOM_SEED_PASSWORD_${username.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}`;
  const v = env[key];
  return v && v.length >= 12 ? v : null;
}
