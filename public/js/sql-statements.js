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
    const commentEnd = endOfCommentToken(sql, index);
    if (commentEnd > index) {
      index = commentEnd;
      continue;
    }
    if (char === ';') {
      finish(index++);
      continue;
    }
    if (!/\s/u.test(char) && firstToken < 0) firstToken = index;
    index = Math.max(index + 1, endOfLiteralToken(sql, index));
  }
  finish(sql.length);
  return spans;
}

// Render a copyable statement for display without changing how DuckDB executed it.
export function sqlWithParameters(sql, parameters) {
  let rendered = '';
  let start = 0;
  let index = 0;
  while (index < sql.length) {
    const protectedEnd = Math.max(endOfCommentToken(sql, index), endOfLiteralToken(sql, index));
    if (protectedEnd > index) {
      index = protectedEnd;
      continue;
    }
    const parameter =
      sql[index] === '$' && !/[\w$\u0080-\uFFFF]/u.test(sql[index - 1] ?? '')
        ? /^\$(\d+)(?![\w$\u0080-\uFFFF])/u.exec(sql.slice(index))
        : null;
    if (!parameter) {
      index++;
      continue;
    }
    const position = Number(parameter[1]) - 1;
    if (!Object.hasOwn(parameters, position)) throw new Error('Missing SQL parameter');
    rendered += sql.slice(start, index) + sqlLiteral(parameters[position]);
    index += parameter[0].length;
    start = index;
  }
  return rendered + sql.slice(start);
}

function sqlLiteral(value) {
  if (typeof value === 'string') {
    const quote = (part) => "'" + part.replaceAll("'", "''") + "'";
    return value.includes('\0') ? `concat(${value.split('\0').map(quote).join(', chr(0), ')})` : quote(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (value === null) return 'NULL';
  throw new Error('Unsupported SQL parameter');
}

function endOfCommentToken(sql, index) {
  if (sql.startsWith('--', index)) {
    const end = sql.indexOf('\n', index + 2);
    return end < 0 ? sql.length : end;
  }
  if (sql.startsWith('/*', index)) return endOfComment(sql, index + 2);
  return index;
}

function endOfLiteralToken(sql, index) {
  const char = sql[index];
  if (char === "'" || char === '"') {
    const escaped =
      char === "'" && /[Ee]/.test(sql[index - 1] ?? '') && !/[\w$\u0080-\uFFFF]/u.test(sql[index - 2] ?? '');
    return endOfQuotedToken(sql, index + 1, char, escaped);
  }
  if (char === '$' && !/[\w$\u0080-\uFFFF]/u.test(sql[index - 1] ?? '')) {
    const delimiter = /^\$(?:[A-Za-z_][\w]*)?\$/.exec(sql.slice(index))?.[0];
    if (delimiter) {
      const end = sql.indexOf(delimiter, index + delimiter.length);
      return end < 0 ? sql.length : end + delimiter.length;
    }
  }
  return index;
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
