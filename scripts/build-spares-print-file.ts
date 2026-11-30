#!/usr/bin/env node
/**
 * The press-buffer files, grouped the way the press prints them.
 *
 *   node scripts/build-spares-print-file.ts
 *
 * Four files come out, into IMPRESION-NOVIEMBRE:
 *
 *   REPUESTOS-VARIANT       5,736 rows   BIZ, BM, HQ, JK, 1,434 each
 *   REPUESTOS-RARE          2,400 rows   Brainiac
 *   REPUESTOS-SUPERRARE       834 rows   Poison Ivy
 *   REPUESTOS-LEGENDARY         6 rows   Deathstroke, Katana, 3 each
 *
 * Krystal asked for 30% more data than the ordered quantity, because a
 * variable-data press eats rows at setup and inspection that never become a
 * sellable label. These are that 30%.
 *
 * WHY A SPARE AND NOT AN OVERAGE. On a numbered run the position IS the
 * product: there is exactly one 45/777, and printing 1,010 rows to harvest
 * 777 good ones leaves gaps that no software can repair afterwards. So
 * planProduction refuses overage on those editions outright. A spare sidesteps
 * that completely: it lives in the 8xxxxx range, carries no edition position,
 * and can be burned at setup without leaving a hole in anything.
 *
 * A SPARE IS NOT A BACKUP. The RESPALDO rolls are duplicates - same serial,
 * same QR, same code as the piece they stand in for - so a backup sticker
 * REPLACES its original. A spare is its own piece with its own identity and
 * is nobody's copy. The two must never be merged, and they are shipped as
 * separate rolls for the same reason.
 *
 * NOTHING IS MINTED. Every row is copied from the batch files generated on
 * 30 November 2026 and already frozen as EXPORTED. A claim code exists in
 * plaintext only in those files, so a rebuild has to be a copy: regenerating
 * would strand every code already committed to.
 *
 * ON BIZARRO, AND THIS IS THE ONE TO READ TWICE. BIZ carries two sets of
 * spares in one continuous numbering: 1..600 were minted for the Limited run,
 * 601..2034 for the Variant run. They are a single SPARE product on purpose,
 * because a second BIZ SPARE product would be the duplicate-product trap
 * docs/RUNBOOK-ADDITIONS.md warns about. But the two hologram FOILS differ,
 * so a Limited-foil spare cannot physically stand in for a Variant piece.
 * The split is held by which file a row ships in, and that is the only thing
 * holding it - which is exactly why REPUESTOS-LIMITED and REPUESTOS-VARIANT
 * are separate files and must stay that way on the factory floor.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import ExcelJS from 'exceljs';

import { parseSerial, printedSerial, characterName } from '../src/lib/serial.ts';
import { parseClaimCode } from '../src/lib/codes/claim-code.ts';

const SOURCE = 'factory-exports/_SOURCE-DO-NOT-SEND/SPARES-2026-11';
const OUT = 'factory-exports/SEND-TO-KRY/IMPRESION-NOVIEMBRE';

interface Job {
  name: string;
  sheet: string;
  /** Batch files to concatenate, in the order the press wants them. */
  batches: readonly string[];
  /** Rows expected. An assertion, not an input. */
  rows: number;
  characters: number;
}

const JOBS: readonly Job[] = [
  {
    name: 'REPUESTOS-VARIANT',
    sheet: 'REPUESTOS',
    batches: [
      'B-2026-BIZ-SPARE-VARIANT',
      'B-2026-BM-SPARE-VARIANT',
      'B-2026-HQ-SPARE-VARIANT',
      'B-2026-JK-SPARE-VARIANT',
    ],
    rows: 5_736,
    characters: 4,
  },
  {
    name: 'REPUESTOS-RARE',
    sheet: 'REPUESTOS',
    batches: ['B-2026-BR-SPARE-RARE'],
    rows: 2_400,
    characters: 1,
  },
  {
    name: 'REPUESTOS-SUPERRARE',
    sheet: 'REPUESTOS',
    batches: ['B-2026-PI-SPARE-SUPERRARE'],
    rows: 834,
    characters: 1,
  },
  {
    name: 'REPUESTOS-LEGENDARY',
    sheet: 'REPUESTOS',
    batches: ['B-2026-DS-SPARE-LEGENDARY', 'B-2026-KTN-SPARE-LEGENDARY'],
    rows: 6,
    characters: 2,
  },
];

interface Row {
  piece: string;
  was: string;
  url: string;
  code: string;
  number: number;
  character: string;
}

async function read(batch: string): Promise<Row[]> {
  const path = resolve(process.cwd(), SOURCE, `${batch}.xlsx`);
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${path}.\n` +
        '  The batch workbooks are not in the repo: they hold plaintext claim codes.\n' +
        '  Decrypt them on the server with scripts/open-archive.ts and copy them here.',
    );
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error(`No sheet in ${batch}`);

  const header = (sheet.getRow(1).values as unknown[]).slice(1).map(String);
  const at = (name: string) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`${batch} has no ${name} column`);
    return i;
  };
  const [pieceAt, urlAt, codeAt] = [at('PIECE_NUMBER'), at('QR_URL'), at('CLAIM_CODE')];

  const rows: Row[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const v = (sheet.getRow(r).values as unknown[]).slice(1);
    const cell = (i: number) => {
      const c = v[i] as { text?: string } | string | undefined;
      return String(c && typeof c === 'object' && 'text' in c ? c.text : (c ?? '')).trim();
    };

    const was = cell(pieceAt);
    if (!was) continue;

    const parsed = parseSerial(was);
    if (!parsed) throw new Error(`${batch} row ${r}: cannot read serial ${was}`);
    // Every row here must be a spare. A numbered piece reaching a buffer file
    // would be burned at press setup and lost from its edition for good.
    if (parsed.editionType !== 'SPARE') {
      throw new Error(`${batch} row ${r}: ${was} is ${parsed.editionType}, not SPARE`);
    }

    const piece = printedSerial(was);
    const back = parseSerial(piece);
    if (!back || back.number !== parsed.number || back.characterCode !== parsed.characterCode) {
      throw new Error(`${batch} row ${r}: ${was} would print as ${piece}, a different piece`);
    }

    const code = cell(codeAt);
    if (!parseClaimCode(code)) throw new Error(`${was}: claim code fails its check character`);

    const url = cell(urlAt);
    if (!url.startsWith('https://id.binkis.com/p/')) throw new Error(`${was}: odd QR url ${url}`);

    rows.push({
      piece,
      was,
      url,
      code,
      number: parsed.number,
      character: characterName(parsed.characterCode),
    });
  }
  return rows;
}

async function write(job: Job, rows: Row[]): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(job.sheet);
  sheet.columns = [
    { header: 'LINE', key: 'line', width: 9 },
    { header: 'PIECE_NUMBER', key: 'piece', width: 16 },
    { header: 'QR_URL', key: 'url', width: 44 },
    { header: 'CLAIM_CODE', key: 'code', width: 16 },
  ];
  sheet.getRow(1).font = { bold: true };
  rows.forEach((row, i) => {
    sheet.addRow({ line: i + 1, piece: row.piece, url: row.url, code: row.code });
  });

  mkdirSync(resolve(process.cwd(), OUT), { recursive: true });
  await workbook.xlsx.writeFile(resolve(process.cwd(), OUT, `${job.name}.xlsx`));
}

console.log('\nRepuestos de prensa. Origen: los lotes ya generados y congelados.\n');

/** Every row across every file, to prove no identity is shared between them. */
const everything: Row[] = [];

for (const job of JOBS) {
  const rows: Row[] = [];
  for (const batch of job.batches) rows.push(...(await read(batch)));

  rows.sort((a, b) =>
    a.character === b.character ? a.number - b.number : a.character.localeCompare(b.character),
  );

  // Checks worth failing on rather than discovering at the press.
  if (rows.length !== job.rows) {
    throw new Error(`${job.name}: expected ${job.rows} rows, got ${rows.length}`);
  }
  if (new Set(rows.map((r) => r.piece)).size !== rows.length) {
    throw new Error(`${job.name}: repeated piece number`);
  }
  if (new Set(rows.map((r) => r.url)).size !== rows.length) {
    throw new Error(`${job.name}: repeated QR url`);
  }
  if (new Set(rows.map((r) => r.code)).size !== rows.length) {
    throw new Error(`${job.name}: repeated claim code`);
  }
  if (new Set(rows.map((r) => r.character)).size !== job.characters) {
    throw new Error(`${job.name}: expected ${job.characters} characters`);
  }
  const wrongShape = rows.filter((r) => !/^[A-Z]{2,3}-X-\d{4}$/.test(r.piece));
  if (wrongShape.length > 0) {
    throw new Error(`${job.name}: ${wrongShape[0]!.piece} is not the separated spare form`);
  }

  everything.push(...rows);
  await write(job, rows);

  const perCharacter = [...new Set(rows.map((r) => r.character))]
    .map((c) => `${c} ${rows.filter((r) => r.character === c).length}`)
    .join(', ');
  console.log(
    `  ${job.name.padEnd(24)} ${String(rows.length).padStart(5)} filas   ` +
      `${rows[0]!.piece} .. ${rows.at(-1)!.piece}   ${perCharacter}`,
  );
}

// Across files, not just within one. Two buffer rolls sharing a QR would mean
// two stickers with one identity, which is the exact defect the separate
// RESPALDO rolls exist to avoid.
if (new Set(everything.map((r) => r.url)).size !== everything.length) {
  throw new Error('a QR url appears in more than one file');
}
if (new Set(everything.map((r) => r.code)).size !== everything.length) {
  throw new Error('a claim code appears in more than one file');
}

console.log(`\n  ${everything.length} repuestos en total, ningun QR ni codigo repetido.`);
console.log(`  Escrito en ${OUT}. Nada se genero aqui.\n`);
console.log('  REPUESTOS-LIMITED va aparte (scripts/build-print-files.ts): mismo');
console.log('  rango X, pero foil de Limited. No mezclar con el de Variant.\n');
