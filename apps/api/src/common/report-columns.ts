import { BadRequestException } from '@nestjs/common';

/**
 * Report CSVs with chosen columns: `columns` is a comma-separated list of the report's
 * column keys, kept once each in the order asked; without it, every column. Unknown keys are refused.
 */
export function chosenColumns(known: readonly { key: string; label: string }[], requested: string | undefined) {
  const keys =
    requested === undefined
      ? known.map((column) => column.key)
      : [
          ...new Set(
            requested
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.some((column) => column.key === key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  return keys.map((key) => known.find((column) => column.key === key)!);
}
