import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { parseConsumptionCsv, prepareConsumptionCsvImport } from "../src/lib/consumptionCsv.mjs";
import { parseBethagAmount } from "../src/lib/parseBethagAmount.mjs";

const units = [{ id: "unit-1", condominium_id: "condo-1", unit_code: "A1" }];
const fiscalYears = [{ id: "fy-2026", name: "2026" }];
const header = "Unita;Esercizio;Lettura precedente;Lettura attuale;Consumo;Periodo inizio;Periodo fine;Note";

function legacyParseCsvLine(line) {
  const fields = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { current += '"'; index += 1; }
      else quoted = !quoted;
    } else if ((character === ';' || character === ',') && !quoted) {
      fields.push(current.trim());
      current = "";
    } else current += character;
  }
  fields.push(current.trim());
  return fields;
}

const semicolonCsv = [
  header,
  "A1;2026;1.234,5;1.244,5;10,0;2026-01-01;2026-01-31;\"lettura; principale, verificata\"",
].join("\r\n");
const legacyHeader = legacyParseCsvLine(header);
const legacyDataRow = legacyParseCsvLine(semicolonCsv.split(/\r?\n/)[1]);
assert.equal(legacyHeader.length, 8);
assert.equal(legacyDataRow.length, 11, "The old parser must reproduce the decimal-comma column split.");
const semicolonParsed = parseConsumptionCsv(semicolonCsv);
assert.equal(semicolonParsed.delimiter, ";");
assert.equal(semicolonParsed.rows[0].length, 8);
assert.equal(semicolonParsed.rows[0][2], "1.234,5");
assert.equal(semicolonParsed.rows[0][7], "lettura; principale, verificata");

const prepared = prepareConsumptionCsvImport(semicolonCsv, {
  workspaceId: "workspace-1",
  condominiumId: "condo-1",
  units,
  fiscalYears,
});
assert.equal(prepared.errors.length, 0);
assert.equal(prepared.rows.length, 1);
assert.equal(prepared.rows[0].previous_reading, 1234.5);
assert.equal(prepared.rows[0].current_reading, 1244.5);
assert.equal(prepared.rows[0].consumption, 10);
assert.equal(prepared.rows[0].unit_id, "unit-1");

const mixedLocaleHeaders = "Unita;Esercizio;Lettura precedente;Lettura attuale;Consumo;Importo";
function prepareMixedLocale(values) {
  return prepareConsumptionCsvImport(mixedLocaleHeaders + "\n" + values.join(";"), {
    workspaceId: "workspace-1",
    condominiumId: "condo-1",
    units,
    fiscalYears,
  });
}

// US grouping + decimal: the previous parser silently turned 1,234.50 into 1.23450.
const usMixedLocale = prepareMixedLocale(["A1", "2026", "1,234.50", "1,244.50", "10.00", "2,500.75"]);
assert.equal(usMixedLocale.errors.length, 0);
assert.equal(usMixedLocale.rows[0].previous_reading, 1234.5);
assert.equal(usMixedLocale.rows[0].current_reading, 1244.5);
assert.equal(usMixedLocale.rows[0].consumption, 10);
assert.equal(usMixedLocale.rows[0].charge_amount, 2500.75);

// Italian grouping + decimal remains correct.
const italianMixedLocale = prepareMixedLocale(["A1", "2026", "1.234,50", "1.244,50", "10,00", "2.500,75"]);
assert.equal(italianMixedLocale.errors.length, 0);
assert.equal(italianMixedLocale.rows[0].previous_reading, 1234.5);
assert.equal(italianMixedLocale.rows[0].current_reading, 1244.5);
assert.equal(italianMixedLocale.rows[0].consumption, 10);
assert.equal(italianMixedLocale.rows[0].charge_amount, 2500.75);

// Multi-group values are parsed in both locales; single-separator legacy semantics stay unchanged.
const usMultiGroup = prepareMixedLocale(["A1", "2026", "1,234,567.89", "1,234,577.89", "10.00", "2,500,750.25"]);
assert.equal(usMultiGroup.errors.length, 0);
assert.equal(usMultiGroup.rows[0].previous_reading, 1234567.89);
assert.equal(usMultiGroup.rows[0].charge_amount, 2500750.25);
const italianMultiGroup = prepareMixedLocale(["A1", "2026", "1.234.567,89", "1.234.577,89", "10,00", "2.500.750,25"]);
assert.equal(italianMultiGroup.errors.length, 0);
assert.equal(italianMultiGroup.rows[0].previous_reading, 1234567.89);
assert.equal(italianMultiGroup.rows[0].charge_amount, 2500750.25);
const singleSeparator = prepareSingle(["A1", "2026", "1.234", "1.244", "0.010", "", "", ""]);
assert.equal(singleSeparator.errors.length, 0);
assert.equal(singleSeparator.rows[0].previous_reading, 1.234);
assert.equal(singleSeparator.rows[0].current_reading, 1.244);

const malformedMixedLocaleAmounts = [
  "12,34.56",
  "1,23,456.78",
  "1.23,45",
  "12.34.567,89",
  "1234,567.89",
  "1,234.56.78",
  "1.234,56,78",
  "1,234.",
];
for (const value of malformedMixedLocaleAmounts) {
  assert.ok(Number.isNaN(parseBethagAmount(value)), "malformed mixed-locale grouping must be rejected: " + value);
}
for (const value of malformedMixedLocaleAmounts) {
  const rejected = prepareMixedLocale(["A1", "2026", value, "1,244.50", "10.00", "2,500.75"]);
  assert.ok(rejected.errors.length > 0, "CSV import must reject malformed numeric grouping: " + value);
  assert.equal(rejected.rows.length, 0, "malformed numeric grouping must not produce partial import rows");
}

const malformedRepeatedSeparatorAmounts = [
  "1,23,456",
  "12,34,567",
  "1.23.456",
  "12.34.567",
  "1.234.56",
  "1,234,56",
  "1234.567.890",
  "1,234,,567",
];
for (const value of malformedRepeatedSeparatorAmounts) {
  assert.ok(Number.isNaN(parseBethagAmount(value)), "malformed repeated thousands grouping must be rejected: " + value);
}
assert.equal(parseBethagAmount("1,234,567"), 1234567, "valid repeated comma grouping must remain supported");
assert.equal(parseBethagAmount("1.234.567"), 1234567, "valid repeated dot grouping must remain supported");
assert.equal(parseBethagAmount("1,234,567,890"), 1234567890, "valid long repeated comma grouping must remain supported");
assert.equal(parseBethagAmount("1.234.567.890"), 1234567890, "valid long repeated dot grouping must remain supported");
assert.equal(parseBethagAmount("1,23,456", 0), 0, "malformed repeated grouping must preserve the caller fallback");

const malformedEmbeddedTextAmounts = [
  "abc 123",
  "12abc34",
  "1e3",
  "1€2",
  "1,234.50USD",
  "1'234",
];
for (const value of malformedEmbeddedTextAmounts) {
  assert.ok(Number.isNaN(parseBethagAmount(value)), "embedded text or unsupported characters must be rejected: " + value);
}
assert.equal(parseBethagAmount("12abc34", 0), 0, "malformed OCR text must preserve the caller fallback");
assert.equal(parseBethagAmount("€ 1.234,56"), 1234.56, "leading supported currency symbol remains valid");
assert.equal(parseBethagAmount("1.234,56 €"), 1234.56, "trailing supported currency symbol remains valid");
assert.equal(parseBethagAmount("EUR 1.234,56"), 1234.56, "leading EUR marker remains valid");
assert.equal(parseBethagAmount("1.234,56 EUR"), 1234.56, "trailing EUR marker remains valid");
assert.equal(parseBethagAmount("1,234.50 USD"), 1234.5, "the current-main parser accepts a single supported USD marker");
assert.ok(Number.isNaN(parseBethagAmount("€ 1.234,56 EUR")), "duplicated leading and trailing currency markers must be rejected");

const malformedTextCsv = prepareMixedLocale(["A1", "2026", "1,234.50USD", "1,244.50", "10.00", "2,500.75"]);
assert.ok(malformedTextCsv.errors.length > 0, "CSV import must reject amount fields containing embedded currency text");
assert.equal(malformedTextCsv.rows.length, 0, "malformed amount text must not produce partial import rows");

const supportedCurrencyCsv = prepareMixedLocale(["A1", "2026", "€ 1.234,50", "€ 1.244,50", "10,00", "€ 2.500,75"]);
assert.equal(supportedCurrencyCsv.errors.length, 0, "supported currency decorations must remain importable");
assert.equal(supportedCurrencyCsv.rows[0].previous_reading, 1234.5);
assert.equal(supportedCurrencyCsv.rows[0].charge_amount, 2500.75);


// Leading blank lines must not prevent delimiter detection; the legacy first-line-only scan rejected this valid file.
function legacyFirstRecordDelimiter(source) {
  const counts = new Map([[";", 0], [",", 0], ["\t", 0]]);
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') index += 1;
      else quoted = !quoted;
      continue;
    }
    if (!quoted && (character === "\n" || character === "\r")) break;
    if (!quoted && counts.has(character)) counts.set(character, counts.get(character) + 1);
  }
  if (Math.max(...counts.values()) === 0) throw new Error("Separatore CSV non riconosciuto.");
}
const leadingBlankLineCsv = ["", "   ", header, "A1;2026;1;2;1;;;nota"].join("\n");
assert.throws(
  () => legacyFirstRecordDelimiter(leadingBlankLineCsv),
  /Separatore CSV non riconosciuto/,
  "the previous first-physical-line scan must reproduce the leading-blank-line failure",
);
const leadingBlankLineParsed = parseConsumptionCsv(leadingBlankLineCsv);
assert.equal(leadingBlankLineParsed.delimiter, ";");
assert.deepEqual(leadingBlankLineParsed.recordNumbers, [4], "data row numbers must remain physical after leading blank lines");
const leadingBlankLinePrepared = prepareConsumptionCsvImport(leadingBlankLineCsv, {
  workspaceId: "workspace-1",
  condominiumId: "condo-1",
  units,
  fiscalYears,
});
assert.equal(leadingBlankLinePrepared.errors.length, 0);
assert.equal(leadingBlankLinePrepared.rows.length, 1, "a valid CSV with leading blank lines must remain importable");

// Physical CSV record numbers must survive skipped blank lines and quoted multiline fields.
const physicalLineCsv = [
  header,
  "",
  'A1;2026;1;2;1;;;"prima riga',
  'seconda riga"',
  "",
  'UNKNOWN;2026;1;2;1;;;',
].join("\n");
const physicalLineParsed = parseConsumptionCsv(physicalLineCsv);
assert.deepEqual(physicalLineParsed.recordNumbers, [3, 6], "data records must retain their physical starting line numbers");
const physicalLinePrepared = prepareConsumptionCsvImport(physicalLineCsv, {
  workspaceId: "workspace-1",
  condominiumId: "condo-1",
  units,
  fiscalYears,
});
assert.equal(physicalLinePrepared.rows.length, 0);
assert.match(physicalLinePrepared.errors[0], /^riga 6:/, "validation errors must report the actual physical CSV line after blank and multiline records");
assert.throws(
  () => parseConsumptionCsv("Unita;Esercizio\n\nA1;2026;extra"),
  /Riga CSV 3:/,
  "column-count errors must report the physical CSV line rather than the compacted record index"
);

const trailingQuoteWhitespaceCsv = 'Unita;Esercizio;Note\nA1;2026;"nota"   \n';
assert.equal(parseConsumptionCsv(trailingQuoteWhitespaceCsv).rows[0][2], "nota", "whitespace after a closing quote must remain accepted");

const commaCsv = [
  "Unita,Esercizio,Lettura precedente,Lettura attuale,Consumo,Note",
  "A1,2026,100,\"110,5\",\"10,5\",\"lettura, principale\"",
].join("\n");
const commaParsed = parseConsumptionCsv(commaCsv);
assert.equal(commaParsed.delimiter, ",");
assert.equal(commaParsed.rows[0].length, 6);
assert.equal(commaParsed.rows[0][3], "110,5");
assert.equal(commaParsed.rows[0][5], "lettura, principale");

const tabCsv = "Unita\tEsercizio\tNote\nA1\t2026\tok";
assert.equal(parseConsumptionCsv(tabCsv).delimiter, "\t");

const bomCsv = "\uFEFFUnita;Esercizio;Note\nA1;2026;ok";
assert.equal(parseConsumptionCsv(bomCsv).headers[0], "unita");

const multilineCsv = "Unita;Esercizio;Note\nA1;2026;\"prima riga\nseconda riga\"";
assert.equal(parseConsumptionCsv(multilineCsv).rows[0][2], "prima riga\nseconda riga");

const escapedQuoteCsv = "Unita;Esercizio;Note\nA1;2026;\"ha detto \"\"ok\"\"\"";
assert.equal(parseConsumptionCsv(escapedQuoteCsv).rows[0][2], "ha detto \"ok\"");

assert.throws(() => parseConsumptionCsv("Unita;Esercizio\nA1;2026;extra"), /colonne/);
assert.throws(() => parseConsumptionCsv("Unita;Esercizio\nA1;\"2026"), /virgolette/);
assert.throws(() => parseConsumptionCsv("Unita;Esercizio,Note\nA1;2026,x"), /ambiguo/);
assert.throws(() => parseConsumptionCsv("Unita;Unita\nA1;A2"), /duplicate/);
assert.throws(() => parseConsumptionCsv("Unita;Esercizio"), /righe dati/);

function prepareSingle(values) {
  const csv = header + "\n" + values.join(";");
  return prepareConsumptionCsvImport(csv, {
    workspaceId: "workspace-1",
    condominiumId: "condo-1",
    units,
    fiscalYears,
  });
}

assert.ok(prepareSingle(["A1", "2026", "-1", "10", "11", "", "", ""]).errors.length > 0, "negative values must be rejected");
assert.ok(prepareSingle(["A1", "2026", "11", "10", "0", "", "", ""]).errors.length > 0, "decreasing readings must be rejected");
assert.ok(prepareSingle(["A1", "2026", "1", "10", "9", "2026-02-31", "", ""]).errors.length > 0, "impossible dates must be rejected");
assert.ok(prepareSingle(["A1", "2026", "1", "10", "8", "", "", ""]).errors.length > 0, "inconsistent consumption must be rejected");
assert.ok(prepareSingle(["UNKNOWN", "2026", "1", "10", "9", "", "", ""]).errors.length > 0, "unknown units must be rejected");
assert.ok(prepareSingle(["A1", "2099", "1", "10", "9", "", "", ""]).errors.length > 0, "unknown fiscal years must be rejected");
assert.ok(prepareSingle(["A1", "2026", "1", "10", "9", "2026-02-02", "2026-02-01", ""]).errors.length > 0, "reversed periods must be rejected");

const mixedValidInvalid = semicolonCsv + "\nUNKNOWN;2026;1;2;1;2026-01-01;2026-01-31;bad";
const allOrNothing = prepareConsumptionCsvImport(mixedValidInvalid, {
  workspaceId: "workspace-1",
  condominiumId: "condo-1",
  units,
  fiscalYears,
});
assert.ok(allOrNothing.errors.length > 0);
assert.equal(allOrNothing.rows.length, 0, "a mixed valid/invalid file must never yield a partial import");

const keyedHeader = "Unita;Esercizio;Servizio;Matricola;Lettura precedente;Lettura attuale;Consumo;Periodo inizio;Periodo fine;Note";
function prepareKeyedRows(dataRows) {
  return prepareConsumptionCsvImport([keyedHeader, ...dataRows].join("\n"), {
    workspaceId: "workspace-1",
    condominiumId: "condo-1",
    units,
    fiscalYears,
  });
}

const duplicateNonNull = prepareKeyedRows([
  "A1;2026;Acqua;M-1;100;110;10;2026-01-01;2026-01-31;prima",
  "A1;2026;Acqua;M-1;110;120;10;2026-01-01;2026-01-31;seconda",
  "A1;2026;Gas;M-2;10;20;10;2026-01-01;2026-01-31;distinta",
]);
assert.equal(duplicateNonNull.errors.length, 1, "duplicate non-NULL conflict keys must be rejected before PostgREST");
assert.match(duplicateNonNull.errors[0], /riga 3.*riga 2/, "the duplicate error must identify both CSV record numbers");
assert.equal(duplicateNonNull.rows.length, 0, "a duplicate key must cancel the whole CSV batch");

const duplicateNullPeriods = prepareKeyedRows([
  "A1;2026;Acqua;M-1;100;110;10;;;prima",
  "A1;2026;Acqua;M-1;110;120;10;;;seconda",
]);
assert.equal(duplicateNullPeriods.errors.length, 1, "duplicate NULL-period keys must be rejected consistently with NULLS NOT DISTINCT");
assert.equal(duplicateNullPeriods.rows.length, 0);

const distinctKeys = prepareKeyedRows([
  "A1;2026;Acqua;M-1;100;110;10;2026-01-01;2026-01-31;prima",
  "A1;2026;acqua;M-1;100;110;10;2026-01-01;2026-01-31;case-sensitive service",
  "A1;2026;Acqua;M-2;100;110;10;2026-01-01;2026-01-31;different meter",
  "A1;2026;Acqua;M-1;110;120;10;2026-02-01;2026-02-28;different period",
]);
assert.equal(distinctKeys.errors.length, 0, "different service, meter or period keys must remain importable");
assert.equal(distinctKeys.rows.length, 4);

const duplicateDb = new PGlite();
try {
  await duplicateDb.exec(`
    CREATE TABLE public.consumption_reading_upsert_fixture (
      id text PRIMARY KEY,
      workspace_id text NOT NULL,
      condominium_id text NOT NULL,
      fiscal_year_id text NOT NULL,
      unit_id text NOT NULL,
      service_type text NOT NULL,
      meter_code text NOT NULL,
      period_start date,
      period_end date,
      previous_reading numeric,
      current_reading numeric,
      consumption numeric,
      notes text
    );
    CREATE UNIQUE INDEX consumption_reading_upsert_fixture_unique_idx
      ON public.consumption_reading_upsert_fixture (
        workspace_id, condominium_id, fiscal_year_id, unit_id,
        service_type, meter_code, period_start, period_end
      );
  `);

  const upsertSql = `
    INSERT INTO public.consumption_reading_upsert_fixture (
      id, workspace_id, condominium_id, fiscal_year_id, unit_id,
      service_type, meter_code, period_start, period_end,
      previous_reading, current_reading, consumption, notes
    )
    VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
    ), (
      $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
    )
    ON CONFLICT (
      workspace_id, condominium_id, fiscal_year_id, unit_id,
      service_type, meter_code, period_start, period_end
    )
    DO UPDATE SET
      previous_reading = EXCLUDED.previous_reading,
      current_reading = EXCLUDED.current_reading,
      consumption = EXCLUDED.consumption,
      notes = EXCLUDED.notes
  `;
  const fixtureRow = (id, periodStart, periodEnd, previous, current, notes) => [
    id, "workspace-1", "condo-1", "fy-2026", "unit-1",
    "Acqua", "M-1", periodStart, periodEnd, previous, current, current - previous, notes,
  ];

  await assert.rejects(
    duplicateDb.query(upsertSql, [
      ...fixtureRow("nonnull-1", "2026-01-01", "2026-01-31", 100, 110, "prima"),
      ...fixtureRow("nonnull-2", "2026-01-01", "2026-01-31", 110, 120, "seconda"),
    ]),
    (error) => error?.code === "21000" && /cannot affect row a second time/i.test(error.message),
    "the baseline unique key must reproduce PostgreSQL's duplicate ON CONFLICT cardinality failure"
  );

  await duplicateDb.query(upsertSql, [
    ...fixtureRow("null-1", null, null, 100, 110, "prima"),
    ...fixtureRow("null-2", null, null, 110, 120, "seconda"),
  ]);
  const baselineNullRows = await duplicateDb.query(
    "SELECT count(*)::int AS count FROM public.consumption_reading_upsert_fixture WHERE period_start IS NULL AND period_end IS NULL"
  );
  assert.equal(baselineNullRows.rows[0].count, 2, "the baseline NULLS DISTINCT index silently permits duplicate NULL-period rows");

  await duplicateDb.exec(`
    TRUNCATE public.consumption_reading_upsert_fixture;
    DROP INDEX public.consumption_reading_upsert_fixture_unique_idx;
    CREATE UNIQUE INDEX consumption_reading_upsert_fixture_unique_idx
      ON public.consumption_reading_upsert_fixture (
        workspace_id, condominium_id, fiscal_year_id, unit_id,
        service_type, meter_code, period_start, period_end
      ) NULLS NOT DISTINCT;
  `);
  await assert.rejects(
    duplicateDb.query(upsertSql, [
      ...fixtureRow("strict-null-1", null, null, 100, 110, "prima"),
      ...fixtureRow("strict-null-2", null, null, 110, 120, "seconda"),
    ]),
    (error) => error?.code === "21000" && /cannot affect row a second time/i.test(error.message),
    "the proposed NULLS NOT DISTINCT key must also reject duplicate NULL-period rows in one upsert batch"
  );
} finally {
  await duplicateDb.close();
}

const accountingSource = await readFile("src/AccountingPage.tsx", "utf8");
const importerStart = accountingSource.indexOf("async function importConsumptionCsv");
const importerEnd = accountingSource.indexOf("async function generateConsumptionAllocation", importerStart);
assert.ok(importerStart >= 0 && importerEnd > importerStart, "Accounting CSV importer must exist");
const importer = accountingSource.slice(importerStart, importerEnd);
assert.ok(importer.includes("prepareConsumptionCsvImport"), "the real importer must use the tested parser/validator");
assert.ok(importer.includes("prepared.errors.length"), "the real importer must reject invalid rows");
assert.ok(importer.includes(".upsert(prepared.rows"), "the real importer must upsert only the prepared all-valid batch");
assert.ok(importer.indexOf("prepared.errors.length") < importer.indexOf(".upsert(prepared.rows"), "validation must precede the database write");
assert.ok(!importer.includes("parseCsvLine"), "the ambiguous dual-separator parser must be removed");
assert.ok(accountingSource.includes("dates.some((d,i,a)=>!isValidISOCalendarDate(d)"), "ordinary installment date validation must use the strict calendar-date helper");
assert.ok(accountingSource.includes("!/^\\d{4}-\\d{2}-\\d{2}$/.test(yearForm.start_date)"), "fiscal-year start date validation must use a real digit matcher");
assert.ok(accountingSource.includes("!/^\\d{4}-\\d{2}-\\d{2}$/.test(yearForm.end_date)"), "fiscal-year end date validation must use a real digit matcher");
assert.ok(accountingSource.includes("dueDates.some((d, i, arr) => !isValidISOCalendarDate(d)"), "allocation due-date validation must use the strict calendar-date helper");

const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.equal((packageJson.scripts.test.match(/node scripts\/test-consumption-csv-parser\.mjs/g) || []).length, 1, "runtime regression must be registered exactly once in npm test");
assert.equal((packageJson.scripts.test.match(/node scripts\/test-consumption-reading-null-unique-key\.mjs/g) || []).length, 1, "nullable unique-key regression must be registered exactly once in npm test");

console.log("PASS consumption CSV delimiter, quoted-field, numeric, date, scope, physical-line diagnostics, duplicate conflict-key and all-or-nothing runtime regression.");
