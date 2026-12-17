// DuckDB validates and extracts executable statements. These spans are for display and
// transaction labels, since the driver's extracted statements do not expose source offsets.
export function sqlStatementSpans(sql) {
  const spans = [];
  let start = 0;
  let firstToken = -1;
  let index = 0;

  function finish(end) {
    if (firstToken >= 0) {
      const keyword = /^[a-z]+/i.exec(sql.slice(firstToken, end))?.[0]?.toUpperCase();
      spans.push({ start, end, keyword });
    }
    start = end + 1;
    firstToken = -1;
  }

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === '-' && next === '-') {
      index = sql.indexOf('\n', index + 2);
      if (index < 0) index = sql.length;
      continue;
    }
    if (char === '/' && next === '*') {
      index = endOfComment(sql, index + 2);
      continue;
    }
    if (char === ';') {
      finish(index++);
      continue;
    }
    if (!/\s/u.test(char) && firstToken < 0) firstToken = index;
    if (char === "'" || char === '"') {
      const escaped =
        char === "'" && /[Ee]/.test(sql[index - 1] ?? '') && !/[\w$]/u.test(sql[index - 2] ?? '');
      index = endOfQuotedToken(sql, index + 1, char, escaped);
      continue;
    }
    if (char === '$' && !/[\w$]/u.test(sql[index - 1] ?? '')) {
      const delimiter = /^\$(?:[A-Za-z_][\w]*)?\$/.exec(sql.slice(index))?.[0];
      if (delimiter) {
        const end = sql.indexOf(delimiter, index + delimiter.length);
        index = end < 0 ? sql.length : end + delimiter.length;
        continue;
      }
    }
    index++;
  }
  finish(sql.length);
  return spans;
}

function endOfComment(sql, start) {
  let depth = 1;
  let index = start;
  while (index < sql.length && depth > 0) {
    const pair = sql.slice(index, index + 2);
    if (pair === '/*') {
      depth++;
      index += 2;
    } else if (pair === '*/') {
      depth--;
      index += 2;
    } else {
      index++;
    }
  }
  return index;
}

function endOfQuotedToken(sql, start, quote, escaped) {
  for (let index = start; index < sql.length; index++) {
    if (escaped && sql[index] === '\\') {
      index++;
    } else if (sql[index] === quote) {
      if (sql[index + 1] !== quote) return index + 1;
      index++;
    }
  }
  return sql.length;
}
