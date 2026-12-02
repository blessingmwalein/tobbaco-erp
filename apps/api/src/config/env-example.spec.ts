import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * `.env.example` is tracked in git. It must only ever hold placeholders — a real database password in it is a leaked credential
 * (this happened once: the file shipped real Neon connection strings). The real values live in the git-ignored `.env`.
 */
const example = readFileSync(path.join(__dirname, "../../.env.example"), "utf8");
const assignments = example
  .split(/\r?\n/)
  .filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l))
  .map((l) => {
    const i = l.indexOf("=");
    return { key: l.slice(0, i), value: l.slice(i + 1).trim() };
  });

describe(".env.example holds placeholders only", () => {
  it("every connection string is an obvious placeholder (USER:PASSWORD)", () => {
    const urls = assignments.filter((a) => /^postgres(ql)?:\/\//.test(a.value));
    expect(urls.map((u) => u.key).sort()).toEqual(["DATABASE_URL", "DIRECT_URL", "TEST_DATABASE_URL"]);
    for (const u of urls) expect({ key: u.key, placeholder: u.value.includes("USER:PASSWORD@") }).toEqual({ key: u.key, placeholder: true });
  });

  it("does not contain a real secret (the JWT secret is empty — `env:init` generates it; the demo seed password is the documented Demo-… one)", () => {
    expect(assignments.find((x) => x.key === "JWT_ACCESS_SECRET")?.value ?? "").toMatch(/^$|^change-me|^<.*>$|^your-/i);
    // The demo seed password only works for the development seed, which refuses to run in production.
    expect(assignments.find((x) => x.key === "SEED_PASSWORD")?.value ?? "").toMatch(/^$|^Demo-/);
  });

  it("never uses a Neon pooler host for the direct (migration) connection", () => {
    const direct = assignments.find((a) => a.key === "DIRECT_URL")?.value ?? "";
    expect(direct).not.toContain("-pooler");
  });
});
