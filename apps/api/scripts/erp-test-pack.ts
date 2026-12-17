/**
 * ERP test pack — writes a COHERENT set of synthetic TIMB import files for walking the ERP from step 1 on an empty database.
 * No database access, no network: it only writes text files. Re-running with the same options writes identical files.
 *
 *   pnpm erp:test-pack                                   # tomorrow (next weekday), 12 growers
 *   pnpm erp:test-pack --date 2026-12-18 --growers 20
 *   pnpm erp:test-pack --date 2026-12-18 --with-errors   # adds files with deliberate row errors (to practise reading the error report)
 *   pnpm erp:test-pack --out C:/some/folder
 *
 * The files use the DEV SAMPLE FORMAT of the import screens (plain comma-separated text; real TIMB files are encrypted and that
 * decryption is not built, UQ-13). Everything here is invented: names, grower numbers (V3xxxxx), phone numbers (077 000 xxxx) and creditor
 * codes (9xxxx). The repo is public, so never paste real grower or creditor data into these files or commit such files.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const FIRST_NAMES = ["Tendai", "Farai", "Rudo", "Tatenda", "Chipo", "Takudzwa", "Nyasha", "Kudzai", "Tafadzwa", "Rumbidzai", "Prosper", "Memory", "Tinotenda", "Shamiso", "Munyaradzi", "Vimbai"];
const SURNAMES = ["Moyo", "Ncube", "Dube", "Sibanda", "Chikwanha", "Madziva", "Mutasa", "Gumbo", "Zhou", "Nyathi", "Makoni", "Banda", "Chirwa", "Mapfumo", "Tembo", "Marufu"];
const CREDITORS = [
  { code: "90001", name: "Test Input Supplier One" },
  { code: "90002", name: "Test Input Supplier Two" },
  { code: "90003", name: "Test Finance House" },
  { code: "90004", name: "Test Transport Cooperative" },
  { code: "90005", name: "Test Fertiliser Merchant" },
];
const STOP_ORDER_HEADER = "stop_order_no,grower_no,creditor_code,creditor_name,amount_1,amount_2,amount_3,priority,rec_type,percent";
const NOTE = "# DEV SAMPLE FORMAT (plain text, NOT the real encrypted TIMB format). All data below is invented test data.\n";

interface Options {
  date: string;
  growers: number;
  out: string;
  withErrors: boolean;
}

// ── helpers ─────────────────────────────────────────────────────
function isRealIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The next weekday after today (the floor sells on weekdays). */
function nextWeekday(): string {
  let iso = addDays(new Date().toISOString().slice(0, 10), 1);
  for (;;) {
    const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) return iso;
    iso = addDays(iso, 1);
  }
}

/** A small seeded generator so the same options always give the same files. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const compact = (iso: string) => iso.replaceAll("-", "");
const pad = (n: number, w: number) => String(n).padStart(w, "0");

function parseArgs(argv: string[]): Options {
  const opts: Options = { date: nextWeekday(), growers: 12, out: "", withErrors: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value.`);
      return v;
    };
    if (a === "--date") opts.date = next();
    else if (a === "--growers") opts.growers = Number(next());
    else if (a === "--out") opts.out = next();
    else if (a === "--with-errors") opts.withErrors = true;
    else throw new Error(`Unknown option ${a}. Options: --date YYYY-MM-DD, --growers N, --out FOLDER, --with-errors.`);
  }
  if (!isRealIsoDate(opts.date)) throw new Error(`--date must be a real date like 2026-12-18 (got "${opts.date}").`);
  if (!Number.isInteger(opts.growers) || opts.growers < 2 || opts.growers > 200) throw new Error("--growers must be a whole number from 2 to 200.");
  if (!opts.out) opts.out = join(process.cwd(), "samples", "erp-test-pack", opts.date);
  return opts;
}

// ── the pack ────────────────────────────────────────────────────
interface Grower {
  growerNo: string;
  firstName: string;
  surname: string;
  district: number;
  cellphone: string;
  bales: number;
}

function buildGrowers(date: string, count: number): Grower[] {
  const rand = rng(Number(compact(date)));
  const out: Grower[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      growerNo: `V3${pad(i + 1, 5)}`,
      firstName: FIRST_NAMES[(i + Math.floor(rand() * FIRST_NAMES.length)) % FIRST_NAMES.length]!,
      surname: SURNAMES[(i * 7 + Math.floor(rand() * SURNAMES.length)) % SURNAMES.length]!,
      district: 1 + Math.floor(rand() * 60),
      cellphone: `0770${pad(i + 1, 6)}`,
      bales: 1 + Math.floor(rand() * 6),
    });
  }
  return out;
}

function files(opts: Options): Array<{ name: string; content: string }> {
  const growers = buildGrowers(opts.date, opts.growers);
  const day = compact(opts.date);
  const yymmdd = day.slice(2);
  const bookDate = addDays(opts.date, -1);
  const rand = rng(Number(day) + 1);

  const growerFile =
    NOTE + "grower_no,first_name,surname,district,cellphone\n" + growers.map((g) => [g.growerNo, g.firstName, g.surname, g.district, g.cellphone].join(",")).join("\n") + "\n";

  const creditorFile = NOTE + "creditor_code,creditor_name,cellphone\n" + CREDITORS.map((c) => `${c.code},${c.name},0242${c.code}`).join("\n") + "\n";

  const bookingFile =
    NOTE +
    "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\n" +
    growers.map((g, i) => [`EL${yymmdd}${pad(i + 1, 4)}`, g.growerNo, g.firstName, g.surname, opts.date, bookDate, g.bales].join(",")).join("\n") +
    "\n";

  // Roughly every third grower carries a stop order (one creditor each, a flat amount) so the deductions screens have something to do.
  const stopLines: string[] = [];
  let no = 1;
  growers.forEach((g, i) => {
    if (i % 3 !== 0) return;
    const creditor = CREDITORS[i % CREDITORS.length]!;
    const amount = (20 + Math.floor(rand() * 18) * 10).toFixed(2);
    stopLines.push([no++, g.growerNo, creditor.code, creditor.name, amount, "0", "0", 1, "06", "0"].join(","));
  });
  const stopFile = NOTE + STOP_ORDER_HEADER + "\n" + stopLines.join("\n") + "\n";

  const list = [
    { name: `growers_EL_${day}.txt`, content: growerFile },
    { name: `creditors_EL_${day}.txt`, content: creditorFile },
    { name: `ELS_ETHICAL_${day}.txt`, content: bookingFile },
    { name: `EL_stoporders_${day}.txt`, content: stopFile },
  ];

  if (opts.withErrors) {
    const g1 = growers[0]!;
    const errDay = compact(addDays(opts.date, 1));
    const errYymmdd = errDay.slice(2);
    list.push(
      {
        // An unregistered grower (V399999), a zero bale count, a bad date and a repeated reference: each shows a different row error.
        name: `ELS_ETHICAL_${errDay}_with_errors.txt`,
        content:
          NOTE +
          "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\n" +
          [
            `EL${errYymmdd}0001,${g1.growerNo},${g1.firstName},${g1.surname},${addDays(opts.date, 1)},${opts.date},2`,
            `EL${errYymmdd}0002,V399999,Nobody,Registered,${addDays(opts.date, 1)},${opts.date},2`,
            `EL${errYymmdd}0003,${g1.growerNo},${g1.firstName},${g1.surname},${addDays(opts.date, 1)},${opts.date},0`,
            `EL${errYymmdd}0004,${g1.growerNo},${g1.firstName},${g1.surname},2026-02-30,${opts.date},1`,
            `EL${errYymmdd}0001,${g1.growerNo},${g1.firstName},${g1.surname},${addDays(opts.date, 1)},${opts.date},1`,
          ].join("\n") +
          "\n",
      },
      {
        // A district that is not a number, a missing surname and a bad grower number.
        name: "growers_with_errors.txt",
        content:
          NOTE + "grower_no,first_name,surname,district,cellphone\n" + ["V399001,Tendai,Moyo,abc,0770999001", "V399002,Rudo,,12,0770999002", "X1,Farai,Dube,5,0770999003"].join("\n") + "\n",
      },
      {
        // The date in the name is a day with no sale: the stop orders attach to that day only.
        name: `EL_stoporders_${errDay}_other_day.txt`,
        content: NOTE + STOP_ORDER_HEADER + "\n" + `1,${g1.growerNo},${CREDITORS[0]!.code},${CREDITORS[0]!.name},35.00,0,0,1,06,0\n`,
      },
    );
  }
  return list;
}

function readme(opts: Options, written: string[]): string {
  const totalBales = buildGrowers(opts.date, opts.growers).reduce((n, g) => n + g.bales, 0);
  return `ERP TEST PACK  -  sale day ${opts.date}  -  ${opts.growers} growers, ${totalBales} bales booked
All data is invented. The files are in the DEV SAMPLE FORMAT (not the real encrypted TIMB format).

Import them in THIS order (TIMB -> Imports -> New import), because later files need the earlier ones:
  1. ${written[0]}   Grower register
  2. ${written[1]}   Creditor register
  3. ${written[2]}   Bookings (needs the growers; the file name must start with ELS)
  4. ${written[3]}   Stop orders (needs nothing, creates unknown creditors/growers itself; the file name must start with EL
                                  and carries the sale day, ${compact(opts.date)})

Before the first receiving day also set up (Admin / Registers screens, no file exists for these):
  - TIMB grades, buyers (with buyer grades and a packing warehouse), warehouses, bale locations
  - the sale date ${opts.date} and its Start of Day exchange rate (Setup)
The three files named ..._with_errors / ..._other_day (only written with --with-errors) contain deliberate mistakes: import them to practise reading the error report.
Re-importing a file is safe: the screen warns about the same content and updates records by number or reference.
`;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const out = resolve(opts.out);
  await mkdir(out, { recursive: true });
  const list = files(opts);
  for (const f of list) await writeFile(join(out, f.name), f.content, "utf8");
  await writeFile(join(out, "README.txt"), readme(opts, list.map((f) => f.name)), "utf8");
  console.log(`Wrote ${list.length} files and README.txt for sale day ${opts.date} to ${out}`);
  for (const f of list) console.log(`  ${f.name}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
