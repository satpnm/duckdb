export function quoteIdentifier(value) {
  if (!value || typeof value !== 'string' || value.includes('\0')) throw new Error('Invalid SQL identifier');
  return '"' + value.replaceAll('"', '""') + '"';
}

export function qualifiedName(...names) {
  return names.map(quoteIdentifier).join('.');
}
