/**
 * The questions chosen for the checklist report table, its CSV download and its email. `chosen` is null until someone
 * changes the choice: every question.
 */
export type ReportQuestion = { fieldId: string };

/** The chosen questions, in the report's order. */
export function shownQuestions<T extends ReportQuestion>(columns: T[], chosen: string[] | null): T[] {
  return chosen ? columns.filter((column) => chosen.includes(column.fieldId)) : columns;
}

/** The `columns` value for the CSV and email routes; undefined asks for every question. */
export function questionsParam(columns: ReportQuestion[], chosen: string[] | null): string | undefined {
  return chosen
    ? shownQuestions(columns, chosen)
        .map((column) => column.fieldId)
        .join(',')
    : undefined;
}

/** The choice after one question is ticked or cleared; choosing every question again goes back to null. */
export function toggleQuestion(
  columns: ReportQuestion[],
  chosen: string[] | null,
  fieldId: string,
  on: boolean,
): string[] | null {
  const current = shownQuestions(columns, chosen).map((column) => column.fieldId);
  const next = on ? [...current, fieldId] : current.filter((id) => id !== fieldId);
  const ordered = columns.map((column) => column.fieldId).filter((id) => next.includes(id));
  return ordered.length === columns.length ? null : ordered;
}

/** The CSV download path for the report query, with the chosen questions when not all of them. */
export function reportCsvPath(query: string, columns: ReportQuestion[], chosen: string[] | null): string {
  const param = questionsParam(columns, chosen);
  return `checklist-reports/csv?${query}${param === undefined ? '' : `&columns=${encodeURIComponent(param)}`}`;
}
