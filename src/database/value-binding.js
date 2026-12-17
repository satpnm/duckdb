import { DuckDBTypeId as id } from '@duckdb/node-api';
import { quoteIdentifier } from './identifiers.js';

export class ValueError extends Error {}

const precisionTypes = new Set([id.BIGINT, id.UBIGINT, id.HUGEINT, id.UHUGEINT, id.BIGNUM, id.DECIMAL]);

export function valueSql(value, type, parameters, depth = 0) {
  if (depth > 20 || parameters.length >= 4000)
    throw new ValueError('Value exceeds the supported nesting or element limit');
  if (value === null) return `CAST(NULL AS ${type})`;
  const add = (input, logicalType) => valueSql(input, logicalType, parameters, depth + 1);
  const bind = (input) => {
    parameters.push(input);
    return `$${parameters.length}`;
  };
  const cast = (expression) => `CAST(${expression} AS ${type})`;
  if (type.typeId === id.ARRAY || type.typeId === id.LIST) {
    if (!Array.isArray(value) || value.length > 4000)
      throw new ValueError('Expected a collection with no more than 4,000 elements');
    if (type.typeId === id.ARRAY && value.length !== type.length)
      throw new ValueError(`Expected exactly ${type.length} ARRAY elements`);
    return cast(`list_value(${value.map((item) => add(item, type.valueType)).join(', ')})`);
  }
  if (type.typeId === id.STRUCT) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== type.entryNames.length ||
      !type.entryNames.every((name) => Object.hasOwn(value, name))
    )
      throw new ValueError('Provide a value for each STRUCT field');
    const fields = type.entryNames.map(
      (name, index) => `${quoteIdentifier(name)} := ${add(value[name], type.entryTypes[index])}`,
    );
    return cast(`struct_pack(${fields.join(', ')})`);
  }
  if (type.typeId === id.MAP) {
    if (
      !Array.isArray(value) ||
      value.length > 2000 ||
      value.some(
        (entry) =>
          !entry ||
          typeof entry !== 'object' ||
          entry.key === null ||
          !Object.hasOwn(entry, 'key') ||
          !Object.hasOwn(entry, 'value'),
      )
    ) {
      throw new ValueError('MAP values must be an array of key-value entries with non-null keys');
    }
    const keys = value.map((entry) => add(entry.key, type.keyType));
    const vals = value.map((entry) => add(entry.value, type.valueType));
    return cast(`map(list_value(${keys.join(', ')}), list_value(${vals.join(', ')}))`);
  }
  if (type.typeId === id.UNION) {
    const index = type.memberTags.indexOf(value?.tag);
    if (index < 0 || !Object.hasOwn(value, 'value'))
      throw new ValueError('Choose a UNION tag and supply its value');
    return cast(`union_value(${quoteIdentifier(value.tag)} := ${add(value.value, type.memberTypes[index])})`);
  }
  if (type.alias === 'JSON') {
    const json = typeof value === 'string' ? value : JSON.stringify(value);
    return cast(bind(json));
  }
  if (type.typeId === id.INTERVAL && typeof value === 'object') {
    if (
      !value ||
      !Number.isSafeInteger(value.months) ||
      !Number.isSafeInteger(value.days) ||
      !/^-?\d+$/.test(String(value.micros))
    ) {
      throw new ValueError('INTERVAL values require months, days and micros');
    }
    return `(to_months(CAST(${bind(value.months)} AS INTEGER)) + to_days(CAST(${bind(value.days)} AS INTEGER)) + to_microseconds(CAST(${bind(String(value.micros))} AS BIGINT)))`;
  }
  if (precisionTypes.has(type.typeId) && typeof value !== 'string' && !Number.isSafeInteger(value)) {
    throw new ValueError('Use a string for a large integer or exact decimal');
  }
  if (!['number', 'string', 'boolean'].includes(typeof value))
    throw new ValueError(`Invalid value for ${type}`);
  return cast(bind(value));
}
