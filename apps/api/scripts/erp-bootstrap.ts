/**
 * First-install bootstrap for the internal ERP. Idempotent and NON-destructive: it only creates what is missing.
 *
 *   pnpm --filter @tobacco/api erp:bootstrap -- --admin-email you@example.com --admin-name "Your Name" --yes
 *
 * Creates (when missing): the system roles, the selling point EL, the active season and — only when no active System Administrator
 * exists — the first administrator, WITHOUT a password. The one-time activation link is printed ONCE; open it to choose a password.
 * (The demo seed refuses production; this is the production-safe way to get the first administrator in.)
 *
 * Safety: prints which database it targets, requires --yes, and with NODE_ENV=production also ALLOW_PRODUCTION_BOOTSTRAP=yes.
 */
import { PrismaClient } from "@prisma/client";
import { ensureErpFoundation } from "../prisma/erp-foundation";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  const target = (() => {
    try {
      const u = new URL(url);
      return `${u.hostname}${u.pathname}`; // never the user or password
    } catch {
      return "(DATABASE_URL is not set)";
    }
  })();
  console.log(`ERP bootstrap — target database: ${target}`);
  if (!url) throw new Error("DATABASE_URL is not set (apps/api/.env).");
  if (!process.argv.includes("--yes")) throw new Error("Re-run with --yes to confirm this is the database you mean.");
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_PRODUCTION_BOOTSTRAP !== "yes") {
    throw new Error("NODE_ENV=production: set ALLOW_PRODUCTION_BOOTSTRAP=yes to bootstrap a production database.");
  }

  const email = arg("admin-email");
  const name = arg("admin-name") ?? "System Administrator";
  const prisma = new PrismaClient();
  try {
    const r = await ensureErpFoundation(prisma, { firstAdmin: email ? { email, name } : undefined });
    console.log(r.createdRoles.length > 0 ? `Created roles: ${r.createdRoles.join(", ")}` : "Roles already present.");
    if (r.createdAdmin) {
      const base = process.env.APP_BASE_URL ?? "http://localhost:3000";
      console.log(`\nFirst administrator created: ${r.createdAdmin.email}`);
      console.log(`Activation link (shown once, valid until ${r.createdAdmin.expiresAt.toISOString()}):`);
      console.log(`  ${base}/activate?token=${r.createdAdmin.activationToken}`);
    } else if (email) {
      console.log("An active System Administrator already exists — no administrator was created.");
    } else {
      console.log("No --admin-email given — no administrator was created.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
