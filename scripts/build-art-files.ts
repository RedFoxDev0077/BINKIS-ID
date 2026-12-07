#!/usr/bin/env node
/**
 * One file per ARTWORK, keyed to the factory's own quantity label.
 *
 *   node scripts/build-art-files.ts
 *
 * Six files come out, into POR-ARTE:
 *
 *   DESIGN-32-LEGENDARY             28 +  6 =     34
 *   DESIGN-4450-LIMITED          4,385 + 3,000 = 7,385
 *   DESIGN-19108-VARIANT        19,108 + 5,736 = 24,844
 *   DESIGN-2777-EXCLUSIVE        2,777 +   834 =  3,611
 *   DESIGN-8000-CLASSIC-BRAINIAC 8,000 + 2,400 = 10,400
 *   DESIGN-480-CLASSIC-8-MODELS    480 +     0 =    480
 *
 * WHY THIS EXISTS, AND WHY IT REPLACES POR-DISENO. The factory wrote on
 * 6 December 2026: "the spreadsheet mentions green, but there is no green in
 * our designs". She is right. Our file names carried colours we invented to
 * tell the runs apart internally, and two of them name a colour that is not
 * on any sticker: BINKIS-RARE-GREEN is her BLACK Brainiac sheet, and
 * BINKIS-SUPERRARE-RED is her PURPLE Exclusive sheet. Nothing was wrong with
 * the data. The label on the box did not match the thing in the box, which is
 * the one kind of error a person checking by eye cannot resolve, and she has
 * stopped the press over it twice.
 *
 * So the name of each file is now HER number, the red figure printed above
 * each artwork in the layout she sent, because that is the only identifier
 * she and we both already agree on. No colour appears anywhere.
 *
 * It is a packaging change and nothing else. Every row is copied from a file
 * already delivered. No serial, QR token or claim code is generated, altered
 * or re-ordered within its own run.
 *
 * HER FIVE NUMBERS ALL RECONCILE, and two of them are not equal to our order
 * count, which is fine and is why the 30% exists:
 *
 *   32    = our 28 numbered Legendary + 4 taken from the 6 spares
 *   4450  = our 4,385 numbered Limited + 65 taken from the 3,000 spares
 *   19108 = our 19,108 exactly
 *   2777  = our 2,777 exactly
 *   8000  = our 8,000 exactly
 *
 * TWO ARTWORKS, SIX FILES. Deathstroke and Katana are one artwork: the black
 * Legendary sticker carries the B logo, not a character, so her "32" is both
 * of them and they belong in one file. The black Classic artwork is the other
 * way round: one artwork, two unrelated print jobs, Brainiac's 8,000 and the
 * 480 Classic stickers missed by the first run, so it stays two files.
 *
 * THE TYPE COLUMN IS THE POINT. ORDER rows carry an edition position and are
 * the product. EXTRA rows are 8xxxxx spares: real pieces with their own QR and
 * code, no edition position, and therefore free to burn at press setup without
 * leaving a hole in a numbered run. Mixing them is only safe because the
 * column, and the X in the serial, keep them apart. Hand the factory an
 * unlabelled merge and a spare ends up on a sellable figure, where it reads as
 * a Variant with no number. The column is in English, in her words, because
 * TIPO / PRODUCCION / REPUESTO is one more thing to translate.
 *
 * WHAT THIS FILE CANNOT FIX. A numbered row destroyed at press is gone: there
 * is exactly one BR-R-3001 and no spare can stand in for it. The factory has
 * said it can only guarantee the first 60 numbers. So whichever order the
 * press consumes these rows in, it has to report the serials it destroyed, and
 * those get voided in the registry. Silence there ships a run whose passports
 * promise positions that no collector can ever hold.
 *
 * NOT IN HERE. The eight Classic characters already printed and in Mexico. The
 * RESPALDO rolls stay out on purpose: those are duplicates of real pieces, same
 * serial, same QR, same code, and a duplicate inside a production roll is two
 * stickers with one identity. They ship as their own roll or not at all.
 *
 * The 480 is the one reprint that does travel here, and only because those
 * stickers were never printed: serials 000001-000060 of each of the eight
 * Classic models were missed by the first run, so no second sticker exists to
 * collide with. It is still its own file and its own roll.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';

import { parseClaimCode } from '../src/lib/codes/claim-code.ts';

const OUT = 'factory-exports/SEND-TO-KRY/POR-ARTE';
const DISENO = 'factory-exports/SEND-TO-KRY/POR-DISENO';
const CLASSIC60 = 'factory-exports/RESPALDO-CLASSIC-1-100';

const CLASSIC_MODELS = ['SP', 'BM', 'HQ', 'FL', 'WW', 'JK', 'SG', 'CY'] as const;

type Kind = 'ORDER' | 'EXTRA';

interface Source {
  file: string;
  /** Keep only the first N rows. Absent means all. */
  firstRows?: number;
  /** Rows in this file are all of this kind, regardless of any TIPO column. */
  forceKind?: Kind;
}

interface Design {
  /** The red number the factory prints above this artwork in her layout. */
  label: string;
  name: string;
  /** What she will print, from her layout. Ours may be lower; the 30% covers it. */
  ordered: number;
  sources: readonly Source[];
  expect: { order: number; extra: number };
}

const DESIGNS: readonly Design[] = [
  {
    label: '32',
    name: 'DESIGN-32-LEGENDARY',
    ordered: 32,
    sources: [
      { file: `${DISENO}/BINKIS-LEGENDARY-BLACK.xlsx` },
      { file: `${DISENO}/BINKIS-KATANA-BLACK.xlsx` },
    ],
    expect: { order: 28, extra: 6 },
  },
  {
    label: '4450',
    name: 'DESIGN-4450-LIMITED',
    ordered: 4_450,
    sources: [{ file: `${DISENO}/BINKIS-LIMITED-GOLD.xlsx` }],
    expect: { order: 4_385, extra: 3_000 },
  },
  {
    label: '19108',
    name: 'DESIGN-19108-VARIANT',
    ordered: 19_108,
    sources: [{ file: `${DISENO}/BINKIS-VARIANT-BLUE.xlsx` }],
    expect: { order: 19_108, extra: 5_736 },
  },
  {
    label: '2777',
    name: 'DESIGN-2777-EXCLUSIVE',
    ordered: 2_777,
    sources: [{ file: `${DISENO}/BINKIS-SUPERRARE-RED.xlsx` }],
    expect: { order: 2_777, extra: 834 },
  },
  {
    label: '8000',
    name: 'DESIGN-8000-CLASSIC-BRAINIAC',
    ordered: 8_000,
    sources: [{ file: `${DISENO}/BINKIS-RARE-GREEN.xlsx` }],
    expect: { order: 8_000, extra: 2_400 },
  },
  {
    label: '480',
    name: 'DESIGN-480-CLASSIC-8-MODELS',
    ordered: 480,
    sources: CLASSIC_MODELS.map((c) => ({
      file: `${CLASSIC60}/BINKIS-REPRINT-${c}-000001-${c}-000100.xlsx`,
      firstRows: 60,
      forceKind: 'ORDER' as const,
    })),
    expect: { order: 480, extra: 0 },
  },
];

interface Row {
  piece: string;
  url: string;
  code: string;
  kind: Kind;
}

async function read(source: Source): Promise<Row[]> {
  const path = resolve(process.cwd(), source.file);
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${path}.\n` +
        '  These files hold plaintext claim codes and are not in the repo.\n' +
        '  Decrypt them on the server with scripts/open-archive.ts first.',
    );
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error(`No sheet in ${source.file}`);

  const header = (sheet.getRow(1).values as unknown[]).slice(1).map(String);
  const at = (name: string) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`${source.file} has no ${name} column`);
    return i;
  };
  const [pieceAt, urlAt, codeAt] = [at('PIECE_NUMBER'), at('QR_URL'), at('CLAIM_CODE')];
  const tipoAt = source.forceKind ? -1 : at('TIPO');

  const rows: Row[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    if (source.firstRows !== undefined && rows.length >= source.firstRows) break;

    const v = (sheet.getRow(r).values as unknown[]).slice(1);
    const cell = (i: number) => {
      const c = v[i] as { text?: string } | string | undefined;
      return String(c && typeof c === 'object' && 'text' in c ? c.text : (c ?? '')).trim();
    };

    const piece = cell(pieceAt);
    if (!piece) continue;

    const code = cell(codeAt);
    if (!parseClaimCode(code)) throw new Error(`${piece}: claim code fails its check character`);

    const url = cell(urlAt);
    if (!url.startsWith('https://id.binkis.com/p/')) throw new Error(`${piece}: odd QR url ${url}`);

    const kind: Kind =
      source.forceKind ?? (cell(tipoAt) === 'REPUESTO' ? 'EXTRA' : 'ORDER');

    // The X marks a spare in the printed serial, and the TYPE column has to
    // agree with it. If those two ever disagree the factory is being told two
    // different things about the same sticker.
    const isSpare = /^[A-Z]{2,3}-X-\d{4}$/.test(piece);
    if (isSpare !== (kind === 'EXTRA')) {
      throw new Error(`${piece} is marked ${kind} but its serial says otherwise`);
    }

    rows.push({ piece, url, code, kind });
  }

  if (source.firstRows !== undefined && rows.length !== source.firstRows) {
    throw new Error(`${source.file}: wanted ${source.firstRows} rows, found ${rows.length}`);
  }
  return rows;
}

async function write(design: Design, rows: Row[]): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('DATA');
  sheet.columns = [
    { header: 'LINE', key: 'line', width: 9 },
    { header: 'PIECE_NUMBER', key: 'piece', width: 16 },
    { header: 'QR_URL', key: 'url', width: 44 },
    { header: 'CLAIM_CODE', key: 'code', width: 16 },
    { header: 'TYPE', key: 'type', width: 10 },
  ];
  sheet.getRow(1).font = { bold: true };
  rows.forEach((row, i) => {
    sheet.addRow({ line: i + 1, piece: row.piece, url: row.url, code: row.code, type: row.kind });
  });

  mkdirSync(resolve(process.cwd(), OUT), { recursive: true });
  await workbook.xlsx.writeFile(resolve(process.cwd(), OUT, `${design.name}.xlsx`));
}

console.log('\nOne file per artwork. Named by the factory\'s own quantity label.\n');

/** Every row of every file, to prove no identity is shared between artworks. */
const everything: Row[] = [];

for (const design of DESIGNS) {
  const rows: Row[] = [];
  for (const source of design.sources) rows.push(...(await read(source)));

  const order = rows.filter((r) => r.kind === 'ORDER');
  const extra = rows.filter((r) => r.kind === 'EXTRA');

  if (order.length !== design.expect.order) {
    throw new Error(
      `${design.name}: expected ${design.expect.order} ORDER rows, got ${order.length}`,
    );
  }
  if (extra.length !== design.expect.extra) {
    throw new Error(
      `${design.name}: expected ${design.expect.extra} EXTRA rows, got ${extra.length}`,
    );
  }

  // She prints her number, not ours. The only thing that must hold is that
  // there are enough unique identities to cover it. Short here means the press
  // runs out of stickers partway through a sheet.
  if (order.length + extra.length < design.ordered) {
    throw new Error(
      `${design.name}: she ordered ${design.ordered} but this file holds only ` +
        `${order.length + extra.length} identities`,
    );
  }

  // ORDER first, EXTRA after. The factory decides which end of the roll to
  // burn; the TYPE column is what lets it decide at all.
  const out = [...order, ...extra];

  if (new Set(out.map((r) => r.piece)).size !== out.length) {
    throw new Error(`${design.name}: repeated piece number`);
  }
  if (new Set(out.map((r) => r.url)).size !== out.length) {
    throw new Error(`${design.name}: repeated QR url`);
  }
  if (new Set(out.map((r) => r.code)).size !== out.length) {
    throw new Error(`${design.name}: repeated claim code`);
  }

  everything.push(...out);
  await write(design, out);

  const short = design.ordered - order.length;
  const note =
    short > 0
      ? `ordena ${design.ordered}, ${short} salen de los EXTRA`
      : `ordena ${design.ordered}, cubierto exacto`;
  console.log(
    `  ${design.name.padEnd(30)} ${String(order.length).padStart(6)} ORDER + ` +
      `${String(extra.length).padStart(5)} EXTRA = ${String(out.length).padStart(6)}   ${note}`,
  );
}

// Across artworks, not just within one. Two rolls sharing a QR would be two
// stickers with one identity, and the second collector to register is told
// the piece already has an owner.
if (new Set(everything.map((r) => r.url)).size !== everything.length) {
  throw new Error('a QR url appears in more than one artwork file');
}
if (new Set(everything.map((r) => r.code)).size !== everything.length) {
  throw new Error('a claim code appears in more than one artwork file');
}
if (new Set(everything.map((r) => r.piece)).size !== everything.length) {
  throw new Error('a piece number appears in more than one artwork file');
}

const order = everything.filter((r) => r.kind === 'ORDER').length;
const extra = everything.length - order;
console.log(
  `\n  ${everything.length} filas en total: ${order} ORDER y ${extra} EXTRA.`,
);
console.log('  Ningun QR, codigo ni numero de pieza se repite entre archivos.');
console.log('  Ningun color aparece en ningun nombre de archivo ni columna.');
console.log(`  Escrito en ${OUT}. Nada se genero aqui.\n`);
