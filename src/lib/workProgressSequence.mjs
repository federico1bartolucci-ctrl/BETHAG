const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function normalizeDate(value, message = "La data del SAL non è valida.") {
  const date = String(value ?? "");
  const match = DATE_ONLY.exec(date);
  if (!match) throw new Error(message);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(message);
  }

  return date;
}

/**
 * Shared chronological and cumulative-percentage rules for SAL creation/editing.
 * Rows must belong to the same work and exclude the row being edited.
 */
export function validateWorkProgressSequence({
  rows,
  progressNo,
  progressDate,
  percentage,
  workStartDate = null,
  expectedEndDate = null,
  isNew = true,
}) {
  const normalizedProgressNo = Number(progressNo);
  if (!Number.isInteger(normalizedProgressNo) || normalizedProgressNo < 1) {
    throw new Error("Il numero del SAL deve essere un intero maggiore o uguale a 1.");
  }

  const normalizedProgressDate = normalizeDate(progressDate);
  const startDate = workStartDate ? normalizeDate(workStartDate, "La data di inizio del lavoro non è valida.") : "";
  const endDate = expectedEndDate ? normalizeDate(expectedEndDate, "La data di fine prevista del lavoro non è valida.") : "";

  if (startDate && normalizedProgressDate < startDate) {
    throw new Error("La data del SAL non può essere precedente alla data di inizio del lavoro.");
  }
  if (endDate && normalizedProgressDate > endDate) {
    throw new Error("La data del SAL supera la data di fine prevista del lavoro. Verifica la data prima di confermare.");
  }

  if (!Array.isArray(rows)) {
    throw new Error("Impossibile verificare la sequenza dei SAL: elenco non valido.");
  }

  if (
    (typeof percentage !== "number" && typeof percentage !== "string") ||
    (typeof percentage === "string" && percentage.trim() === "")
  ) {
    throw new Error("La percentuale del SAL deve essere un numero compreso tra 0 e 100.");
  }
  const requestedPercentage = Number(percentage);
  if (
    !Number.isFinite(requestedPercentage) ||
    requestedPercentage < 0 ||
    requestedPercentage > 100
  ) {
    throw new Error("La percentuale del SAL deve essere un numero compreso tra 0 e 100.");
  }
  const normalizedPercentage = requestedPercentage;
  const neighbours = rows
    .filter((row) => Number(row?.progress_no) !== normalizedProgressNo)
    .map((row) => {
      const storedPercentage = row?.percentage;
      if (
        (typeof storedPercentage !== "number" && typeof storedPercentage !== "string") ||
        (typeof storedPercentage === "string" && storedPercentage.trim() === "")
      ) {
        throw new Error("La percentuale di un SAL esistente non è valida.");
      }
      return {
        progressNo: Number(row?.progress_no),
        progressDate: normalizeDate(row?.progress_date, "La data di un SAL esistente non è valida."),
        percentage: Number(storedPercentage),
      };
    })
    .filter((row) => Number.isInteger(row.progressNo) && row.progressNo > 0)
    .map((row) => {
      if (!Number.isFinite(row.percentage) || row.percentage < 0 || row.percentage > 100) {
        throw new Error("La percentuale di un SAL esistente deve essere compresa tra 0 e 100.");
      }
      return row;
    })
    .sort((a, b) => a.progressNo - b.progressNo);

  const previous = neighbours.filter((row) => row.progressNo < normalizedProgressNo).at(-1);
  const next = neighbours.find((row) => row.progressNo > normalizedProgressNo);

  if (isNew) {
    const expectedProgressNo = previous ? previous.progressNo + 1 : 1;
    if (normalizedProgressNo !== expectedProgressNo) {
      throw new Error(
        "La numerazione dei SAL deve essere progressiva. Inserisci prima il SAL n. " +
        expectedProgressNo + "."
      );
    }
  }

  if (previous && normalizedProgressDate < previous.progressDate) {
    throw new Error("La data del SAL non può essere precedente a quella del SAL precedente.");
  }
  if (next && normalizedProgressDate > next.progressDate) {
    throw new Error("La data del SAL non può essere successiva a quella del SAL seguente.");
  }
  if (previous && requestedPercentage + 0.000001 < previous.percentage) {
    throw new Error("La percentuale del SAL non può essere inferiore a quella del SAL precedente.");
  }
  if (next && requestedPercentage - 0.000001 > next.percentage) {
    throw new Error("La percentuale del SAL non può essere superiore a quella del SAL seguente.");
  }

  return {
    progressNo: normalizedProgressNo,
    progressDate: normalizedProgressDate,
    percentage: normalizedPercentage,
  };
}
