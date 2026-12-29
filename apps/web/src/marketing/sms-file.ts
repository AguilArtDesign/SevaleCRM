/** Tope de destinos por envío que aplica la API de SMS. */
export const SMS_MAX_DESTINATIONS = 1_000;
export const SMS_FILE_MAX_BYTES = 10_000_000;

export type SmsFileIssue = { row: number; message: string };
export type SmsFileDuplicate = { row: number; destination: string };

export type SmsFileSummary = {
  fileName: string;
  totalRows: number;
  destinations: string[];
  duplicateCount: number;
  duplicateRows: SmsFileDuplicate[];
  invalidCount: number;
  issues: SmsFileIssue[];
};

/** Cabecera fija del archivo: dos columnas, sin datos adicionales. */
const SMS_FILE_HEADER = ['indicativo', 'telefono'] as const;
const MAX_REPORTED_ISSUES = 50;
const MAX_REPORTED_DUPLICATES = 20;
const INDICATIVE_PATTERN = /^[1-9]\d{0,3}$/;
const PHONE_PATTERN = /^\d{5,14}$/;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  return '';
}

function trimTrailingEmpty(cells: string[]): string[] {
  const trimmed = [...cells];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') trimmed.pop();
  return trimmed;
}

function isBlankRow(cells: string[]): boolean {
  return cells.every((cell) => cell.trim() === '');
}

/** Lee CSV respetando comillas, comillas escapadas, saltos de línea y BOM. */
export function parseCsvRows(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Valida las filas del archivo: cabecera exacta `Indicativo, Telefono`, dos columnas por fila,
 * indicativo numérico (por ejemplo 57), teléfono solo con dígitos y sin duplicados. Devuelve los
 * números listos para usar como destinatarios (`indicativo + telefono`).
 */
export function validateSmsFileRows(rows: unknown[][], fileName: string): SmsFileSummary {
  const empty: SmsFileSummary = {
    fileName,
    totalRows: 0,
    destinations: [],
    duplicateCount: 0,
    duplicateRows: [],
    invalidCount: 0,
    issues: [],
  };
  if (rows.length === 0) throw new Error('El archivo está vacío.');

  const header = trimTrailingEmpty((rows[0] ?? []).map(cellText)).map((cell) =>
    cell.trim().toLowerCase(),
  );
  if (
    header.length !== SMS_FILE_HEADER.length ||
    header.some((cell, index) => cell !== SMS_FILE_HEADER[index])
  ) {
    throw new Error('El encabezado debe ser exactamente: Indicativo, Telefono.');
  }

  const destinations: string[] = [];
  const duplicateRows: SmsFileDuplicate[] = [];
  const issues: SmsFileIssue[] = [];
  const seen = new Map<string, number>();
  let totalRows = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  for (let index = 1; index < rows.length; index += 1) {
    const rowNumber = index + 1;
    const raw = (rows[index] ?? []).map(cellText);
    if (isBlankRow(raw)) continue;
    totalRows += 1;

    const cells = trimTrailingEmpty(raw);
    if (cells.length !== 2) {
      invalidCount += 1;
      if (issues.length < MAX_REPORTED_ISSUES) {
        issues.push({
          row: rowNumber,
          message: 'La fila debe tener exactamente dos columnas: Indicativo y Telefono.',
        });
      }
      continue;
    }

    const [indicative, phone] = cells as [string, string];
    let message: string | null = null;
    if (!INDICATIVE_PATTERN.test(indicative)) {
      message = 'El indicativo debe contener solo números (por ejemplo 57).';
    } else if (!PHONE_PATTERN.test(phone)) {
      message = 'El teléfono debe contener solo números, sin espacios ni caracteres especiales.';
    } else if (indicative.length + phone.length > 15) {
      message = 'El número completo no puede superar 15 dígitos.';
    }

    if (message) {
      invalidCount += 1;
      if (issues.length < MAX_REPORTED_ISSUES) issues.push({ row: rowNumber, message });
      continue;
    }

    const destination = `${indicative}${phone}`;
    if (seen.has(destination)) {
      duplicateCount += 1;
      if (duplicateRows.length < MAX_REPORTED_DUPLICATES) {
        duplicateRows.push({ row: rowNumber, destination });
      }
      continue;
    }
    seen.set(destination, rowNumber);
    destinations.push(destination);
  }

  return {
    ...empty,
    totalRows,
    destinations,
    duplicateCount,
    duplicateRows,
    invalidCount,
    issues,
  };
}

/** Lee un CSV o XLSX y lo valida con las reglas fijas de destinatarios. */
export async function parseSmsDestinationsFile(file: File): Promise<SmsFileSummary> {
  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith('.csv') && !lowerName.endsWith('.xlsx')) {
    throw new Error('Selecciona un archivo .csv o .xlsx.');
  }
  if (file.size > SMS_FILE_MAX_BYTES) {
    throw new Error(`El archivo supera el tamaño máximo de ${SMS_FILE_MAX_BYTES / 1_000_000} MB.`);
  }

  let rows: unknown[][];
  try {
    if (lowerName.endsWith('.csv')) {
      rows = parseCsvRows(await file.text());
    } else {
      const { default: readXlsxFile } = await import('read-excel-file/browser');
      const sheets = await readXlsxFile(file);
      rows = sheets[0]?.data ?? [];
    }
  } catch {
    throw new Error('No pudimos leer el archivo. Verifica que sea un CSV o XLSX válido.');
  }

  return validateSmsFileRows(rows, file.name);
}
