import { quoteIdentifier } from './identifiers.js';

const comparisons = new Map([
  ['equal', '='],
  ['notEqual', '<>'],
  ['greater', '>'],
  ['greaterOrEqual', '>='],
  ['less', '<'],
  ['lessOrEqual', '<='],
]);
const textFunctions = new Map([
  ['contains', 'contains'],
  ['notContains', 'contains'],
  ['startsWith', 'starts_with'],
  ['endsWith', 'ends_with'],
]);

export class FilterError extends Error {}

export function compileVisualFilter(filter) {
  const bindings = [];
  let nodes = 0;
  const bind = (value) => {
    if (typeof value !== 'string' || value.length > 10000 || bindings.length >= 300)
      throw new FilterError('Invalid filter value');
    bindings.push(value);
    return `$${bindings.length}`;
  };
  const build = (item, depth) => {
    if (!item || typeof item !== 'object' || depth > 4 || ++nodes > 50)
      throw new FilterError('Filter is too deeply nested or contains too many conditions');
    if (Array.isArray(item.children)) {
      if (!['AND', 'OR'].includes(item.join) || !item.children.length)
        throw new FilterError('Choose AND or OR and add a condition to each group');
      return '(' + item.children.map((child) => build(child, depth + 1)).join(` ${item.join} `) + ')';
    }
    if (
      typeof item.column !== 'string' ||
      !item.column ||
      item.column.length > 256 ||
      item.column.includes('\0')
    ) {
      throw new FilterError('Select a filter column');
    }
    const column = quoteIdentifier(item.column);
    const { operator, value } = item;
    if (comparisons.has(operator)) return `${column} ${comparisons.get(operator)} ${bind(value)}`;
    if (textFunctions.has(operator)) {
      return `${operator === 'notContains' ? 'NOT ' : ''}${textFunctions.get(operator)}(CAST(${column} AS VARCHAR), ${bind(value)})`;
    }
    if (operator === 'isNull' || operator === 'isNotNull')
      return `${column} IS ${operator === 'isNotNull' ? 'NOT ' : ''}NULL`;
    if (operator === 'between' && Array.isArray(value) && value.length === 2)
      return `${column} BETWEEN ${bind(value[0])} AND ${bind(value[1])}`;
    if (
      (operator === 'in' || operator === 'notIn') &&
      Array.isArray(value) &&
      value.length &&
      value.length <= 100
    ) {
      return `${column} ${operator === 'notIn' ? 'NOT ' : ''}IN (${value.map(bind).join(', ')})`;
    }
    throw new FilterError('Invalid filter operator or value');
  };
  return { expression: filter == null ? '' : build(filter, 0), bindings };
}
