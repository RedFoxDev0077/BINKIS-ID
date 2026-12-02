#!/usr/bin/env node
/**
 * One file per hologram design, the way the factory asked for it.
 *
 *   node scripts/build-design-files.ts
 *
 * Six files come out, into POR-DISENO:
 *
 *   BINKIS-LIMITED-GOLD       4,385 +  3,000 =  7,385
 *   BINKIS-VARIANT-BLUE      19,108 +  5,736 = 24,844
 *   BINKIS-RARE-GREEN         8,000 +  2,400 = 10,400
 *   BINKIS-SUPERRARE-RED      2,777 +    834 =  3,611
 *   BINKIS-LEGENDARY-BLACK       14 +      3 =     17
 *   BINKIS-KATANA-BLACK          14 +      3 =     17
 *
 * WHY THIS EXISTS. Krystal asked on 1 December 2026 for one design to mean
 * one file, with its 30% already inside it, because the split delivery was
 * unreadable from her side: she opened a 5,736-row spares file against a
 * 19,108-piece order and reported that the data did not match the order.
 * Both numbers were right and the pairing was the thing we never sent.
 *
 * It is a packaging change and nothing else. Every row is copied from a file
 * already delivered. No serial, QR token or claim code is generated, altered
 * or re-ordered within its own run.
 *
 * THE TIPO COLUMN IS THE POINT. PRODUCCION rows carry an edition position and
 * are the product. REPUESTO rows are 8xxxxx spares: real pieces with their own
 * QR and code, no edition position, and therefore free to burn at press setup
 * without leaving a hole in a numbered run. Mixing them is only safe because
 * the column, and the X in the serial, keep them apart. Hand the factory an
 * unlabelled merge and a spare ends up on a sellable figure, where it reads as
 * a Variant with no number.
 *
 * WHAT THIS FILE CANNOT FIX. A numbered row destroyed at press is gone: there
 * is exactly one BR-R-3001 and no spare can stand in for it. The factory has
 * said it can only guarantee the first 60 numbers. So whichever order the
 * press consumes these rows in, it has to report the serials it destroyed, and
 * those get voided in the registry. Silence there ships a run whose passports
 * promise positions that no collector can ever hold.
 *
 * NOT IN HERE. Classic is printed and already in Mexico. The RESPALDO rolls
 * stay out on purpose: those are duplicates of real pieces, same serial, same
 * QR, same code, and a duplicate inside a production roll is two stickers with
 * one identity. They ship as their own roll or not at all.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';

import { parseSerial, characterName } from '../src/lib/serial.ts';
import { parseClaimCode } from '../src/lib/codes/claim-code.ts';

const OUT = 'factory-exports/SEND-TO-KRY/POR-DISENO';

const OCT = 'factory-exports/SEND-TO-KRY/IMPRESION-OCTUBRE';
const NOV = 'factory-exports/SEND-TO-KRY/IMPRESION-NOVIEMBRE';

interface Source {
  file: string;
  /** Keep only rows whose character code is in this set. Absent means all. */
  only?: readonly string[];
}

interface Design {
  name: string;
  /** What the factory prints this design as, for the summary line. */
  label: string;
  production: Source;
  spares: Source;
  expect: { production: number; spares: number };
}

const DESIGNS: readonly Design[] = [
  {
    name: 'BINKIS-LIMITED-GOLD',
    label: 'Limited, oro',
    production: { file: `${OCT}/BINKIS-LIMITED-GOLD.xlsx` },
    spares: { file: `${OCT}/REPUESTOS-LIMITED.xlsx` },
    expect: { production: 4_385, spares: 3_000 },
  },
  {
    name: 'BINKIS-VARIANT-BLUE',
    label: 'Variant, azul',
    production: { file: `${NOV}/BINKIS-VARIANT-BLUE.xlsx` },
    spares: { file: `${NOV}/REPUESTOS-VARIANT.xlsx` },
    expect: { production: 19_108, spares: 5_736 },
  },
  {
    name: 'BINKIS-RARE-GREEN',
    label: 'Rare, verde',
    production: { file: `${NOV}/BINKIS-RARE-GREEN.xlsx` },
    spares: { file: `${NOV}/REPUESTOS-RARE.xlsx` },
    expect: { production: 8_000, spares: 2_400 },
  },
  {
    name: 'BINKIS-SUPERRARE-RED',
    label: 'Super Rare, rojo',
    production: { file: `${NOV}/BINKIS-SUPERRARE-RED.xlsx` },
    spares: { file: `${NOV}/REPUESTOS-SUPERRARE.xlsx` },
    expect: { production: 2_777, spares: 834 },
  },
  {
    // Deathstroke and Katana are two designs, so they are two files, even
    // though both are "Legendary black" and both are 14 pieces.
    name: 'BINKIS-LEGENDARY-BLACK',
    label: 'Legendary negro, Deathstroke',
    production: { file: `${OCT}/BINKIS-LEGENDARY-BLACK.xlsx` },
    spares: { file: `${NOV}/REPUESTOS-LEGENDARY.xlsx`, only: ['DS'] },
    expect: { production: 14, spares: 3 },
  },
  {
    name: 'BINKIS-KATANA-BLACK',
    label: 'Legendary negro, Katana',
    production: { file: 'factory-exports/KATANA/BINKIS-KATANA-BLACK.xlsx' },
    spares: { file: `${NOV}/REPUESTOS-LEGENDARY.xlsx`, only: ['KTN'] },
    expect: { production: 14, spares: 3 },
  },
];

interface Row {
  piece: string;
  url: string;
  code: string;
  tipo: 'PRODUCCION' | 'REPUESTO';
  character: string;
}

async function read(source: Source, tipo: Row['tipo']): Promise<Row[]> {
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

  const rows: Row[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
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

    // The X marks a spare in the printed serial, and the TIPO column has to
    // agree with it. If those two ever disagree the factory is being told two
    // different things about the same sticker.
    const isSpare = /^[A-Z]{2,3}-X-\d{4}$/.test(piece);
    if (isSpare !== (tipo === 'REPUESTO')) {
      throw new Error(`${piece} is in the ${tipo} list but its serial says otherwise`);
    }

    const characterCode = piece.split('-')[0]!;
    if (source.only && !source.only.includes(characterCode)) continue;

    rows.push({ piece, url, code, tipo, character: characterName(characterCode) });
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
    { header: 'TIPO', key: 'tipo', width: 13 },
  ];
  sheet.getRow(1).font = { bold: true };
  rows.forEach((row, i) => {
    sheet.addRow({ line: i + 1, piece: row.piece, url: row.url, code: row.code, tipo: row.tipo });
  });

  mkdirSync(resolve(process.cwd(), OUT), { recursive: true });
  await workbook.xlsx.writeFile(resolve(process.cwd(), OUT, `${design.name}.xlsx`));
}

console.log('\nUn archivo por diseno. Produccion y su 30% de repuestos juntos.\n');

/** Every row of every file, to prove no identity is shared between designs. */
const everything: Row[] = [];

for (const design of DESIGNS) {
  const production = await read(design.production, 'PRODUCCION');
  const spares = await read(design.spares, 'REPUESTO');

  if (production.length !== design.expect.production) {
    throw new Error(
      `${design.name}: expected ${design.expect.production} production rows, got ${production.length}`,
    );
  }
  if (spares.length !== design.expect.spares) {
    throw new Error(
      `${design.name}: expected ${design.expect.spares} spare rows, got ${spares.length}`,
    );
  }

  // Production first, spares after. The factory decides which end of the roll
  // to burn; the TIPO column is what lets it decide at all.
  const rows = [...production, ...spares];

  if (new Set(rows.map((r) => r.piece)).size !== rows.length) {
    throw new Error(`${design.name}: repeated piece number`);
  }
  if (new Set(rows.map((r) => r.url)).size !== rows.length) {
    throw new Error(`${design.name}: repeated QR url`);
  }
  if (new Set(rows.map((r) => r.code)).size !== rows.length) {
    throw new Error(`${design.name}: repeated claim code`);
  }

  everything.push(...rows);
  await write(design, rows);

  const pct = Math.round((spares.length / production.length) * 100);
  console.log(
    `  ${design.name.padEnd(24)} ${String(production.length).padStart(6)} + ` +
      `${String(spares.length).padStart(5)} = ${String(rows.length).padStart(6)}   ` +
      `${String(pct).padStart(3)}%   ${design.label}`,
  );
}

// Across designs, not just within one. Two rolls sharing a QR would be two
// stickers with one identity, and the second collector to register is told
// the piece already has an owner.
if (new Set(everything.map((r) => r.url)).size !== everything.length) {
  throw new Error('a QR url appears in more than one design file');
}
if (new Set(everything.map((r) => r.code)).size !== everything.length) {
  throw new Error('a claim code appears in more than one design file');
}
if (new Set(everything.map((r) => r.piece)).size !== everything.length) {
  throw new Error('a piece number appears in more than one design file');
}

const production = everything.filter((r) => r.tipo === 'PRODUCCION').length;
const spares = everything.length - production;
console.log(
  `\n  ${everything.length} filas en total: ${production} de produccion y ${spares} de repuesto.`,
);
console.log('  Ningun QR, codigo ni numero de pieza se repite entre diseños.');
console.log(`  Escrito en ${OUT}. Nada se genero aqui.\n`);
console.log('  Classic no va: ya esta impreso y en Mexico.');
console.log('  Los RESPALDO tampoco: son duplicados y viajan en su propio rollo.\n');
