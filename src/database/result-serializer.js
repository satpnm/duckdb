import { JsonDuckDBValueConverter, ResultReturnType } from '@duckdb/node-api';

export function resultColumns(result) {
  return result.columnNames().map((name, index) => ({
    name,
    type: result.columnType(index).toString(),
    logicalType: result.columnTypeJson(index),
  }));
}

export async function readBoundedResult(result, { maxRows, maxBytes, signal }) {
  if (result.returnType !== ResultReturnType.QUERY_RESULT) {
    return {
      columns: [],
      rows: [],
      truncated: false,
      affectedRows: result.returnType === ResultReturnType.CHANGED_ROWS ? String(result.rowsChanged) : null,
    };
  }

  const columns = resultColumns(result);
  const rows = [];
  let bytes = Buffer.byteLength(JSON.stringify(columns)) + 2;
  if (bytes > maxBytes) return { columns: [], rows, truncated: true, affectedRows: null };

  for await (const chunk of result) {
    for (let index = 0; index < chunk.rowCount; index++) {
      signal?.throwIfAborted();
      if (rows.length >= maxRows) return { columns, rows, truncated: true, affectedRows: null };
      const row = chunk.convertRowValues(index, JsonDuckDBValueConverter);
      bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (bytes > maxBytes) return { columns, rows, truncated: true, affectedRows: null };
      rows.push(row);
    }
  }
  return { columns, rows, truncated: false, affectedRows: null };
}
