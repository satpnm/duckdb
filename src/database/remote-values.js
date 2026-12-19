import {
  DuckDBTypeId as id,
  JsonDuckDBValueConverter,
  arrayValue,
  blobValue,
  decimalValue,
  listValue,
  mapValue,
  structValue,
  timestampTZValue,
  tupleValue,
  unionValue,
} from '@duckdb/node-api';
import { z } from 'zod';

// The request body is already byte-bounded by Express. Limit nesting separately
// before converting any value to its native representation.
const objectValue = z.object({ type: z.string(), value: z.unknown() }).strict();
const scalarValue = z.union([z.string(), z.boolean(), z.number().finite(), z.null()]);
const integer = /^-?\d+$/;

function decodeParameter(wire, depth = 0) {
  if (depth > 20) throw new Error('Parameter nesting exceeds 20 levels');
  const scalar = scalarValue.safeParse(wire);
  if (scalar.success) {
    if (typeof wire === 'number' && Number.isInteger(wire) && !Number.isSafeInteger(wire))
      throw new Error('Use bigint or a string for integers outside the safe JavaScript range');
    return scalar.data;
  }
  const { type, value } = objectValue.parse(wire);
  const decode = (item) => decodeParameter(item, depth + 1);
  switch (type) {
    case 'bigint':
      return BigInt(z.string().regex(integer).max(10000).parse(value));
    case 'number':
      return Number(z.enum(['NaN', 'Infinity', '-Infinity', '-0']).parse(value));
    case 'date':
      return new Date(z.iso.datetime().parse(value));
    case 'binary':
      return Buffer.from(z.base64().parse(value), 'base64');
    case 'array':
      return z.array(z.unknown()).max(4000).parse(value).map(decode);
    case 'object': {
      const entries = z
        .array(z.tuple([z.string(), z.unknown()]))
        .max(4000)
        .parse(value);
      if (new Set(entries.map(([key]) => key)).size !== entries.length)
        throw new Error('Duplicate object field');
      return Object.fromEntries(entries.map(([key, item]) => [key, decode(item)]));
    }
    case 'map': {
      const entries = z
        .array(z.tuple([z.unknown(), z.unknown()]))
        .max(2000)
        .parse(value);
      return new Map(entries.map(([key, item]) => [decode(key), decode(item)]));
    }
    default:
      throw new Error('Unsupported remote SQL parameter type');
  }
}

const smallIntegers = new Map([
  [id.TINYINT, [-128, 127]],
  [id.SMALLINT, [-32768, 32767]],
  [id.INTEGER, [-2147483648, 2147483647]],
  [id.UTINYINT, [0, 255]],
  [id.USMALLINT, [0, 65535]],
  [id.UINTEGER, [0, 4294967295]],
]);
const largeIntegers = new Map([
  [id.BIGINT, [-(2n ** 63n), 2n ** 63n - 1n]],
  [id.UBIGINT, [0n, 2n ** 64n - 1n]],
  [id.HUGEINT, [-(2n ** 127n), 2n ** 127n - 1n]],
  [id.UHUGEINT, [0n, 2n ** 128n - 1n]],
]);

function asInteger(value) {
  if (typeof value === 'bigint' || (typeof value === 'number' && Number.isSafeInteger(value)))
    return BigInt(value);
  if (typeof value === 'string' && integer.test(value)) return BigInt(value);
  throw new Error('Expected an exact integer');
}

// Only concrete composite parameter types need explicit native wrappers.
// Scalar values at the top level use DuckDB's ordinary implicit casts.
function typedValue(value, type) {
  if (value === null) return null;
  const convert = (item, itemType) => typedValue(item, itemType);
  if (smallIntegers.has(type.typeId)) {
    const [min, max] = smallIntegers.get(type.typeId);
    const number = asInteger(value);
    if (number < BigInt(min) || number > BigInt(max)) throw new Error('Integer is out of range');
    return Number(number);
  }
  if (largeIntegers.has(type.typeId)) {
    const [min, max] = largeIntegers.get(type.typeId);
    const number = asInteger(value);
    if (number < min || number > max) throw new Error('Integer is out of range');
    return number;
  }
  if (type.typeId === id.BIGNUM) return asInteger(value);
  if (type.typeId === id.DECIMAL) {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
    if (!match || (match[3]?.length ?? 0) > type.scale)
      throw new Error('Provide an exact decimal at the declared scale');
    const scaled = BigInt(`${match[1]}${match[2]}${(match[3] ?? '').padEnd(type.scale, '0')}`);
    if (scaled <= -(10n ** BigInt(type.width)) || scaled >= 10n ** BigInt(type.width))
      throw new Error('Decimal is out of range');
    return decimalValue(scaled, type.width, type.scale);
  }
  if (type.typeId === id.ARRAY || type.typeId === id.LIST) {
    if (!Array.isArray(value) || (type.typeId === id.ARRAY && value.length !== type.length))
      throw new Error('Collection does not match its declared type');
    const items = value.map((item) => convert(item, type.valueType));
    return type.typeId === id.ARRAY ? arrayValue(items) : listValue(items);
  }
  if (type.typeId === id.STRUCT) {
    if (type.isTuple) {
      if (!Array.isArray(value) || value.length !== type.entryCount)
        throw new Error('Tuple fields do not match its declared type');
      return tupleValue(value.map((item, index) => convert(item, type.entryTypes[index])));
    }
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== type.entryNames.length ||
      !type.entryNames.every((name) => Object.hasOwn(value, name))
    )
      throw new Error('STRUCT fields do not match its declared type');
    return structValue(
      Object.fromEntries(
        type.entryNames.map((name, index) => [name, convert(value[name], type.entryTypes[index])]),
      ),
    );
  }
  if (type.typeId === id.MAP) {
    if (!(value instanceof Map)) throw new Error('Use a JavaScript Map for a MAP parameter');
    return mapValue(
      [...value].map(([key, item]) => ({
        key: convert(key, type.keyType),
        value: convert(item, type.valueType),
      })),
    );
  }
  if (type.typeId === id.UNION) {
    if (
      !value ||
      typeof value !== 'object' ||
      !type.memberTags.includes(value.tag) ||
      !Object.hasOwn(value, 'value')
    )
      throw new Error('Supply a UNION object with a valid tag and value');
    return unionValue(value.tag, convert(value.value, type.memberTypeForTag(value.tag)));
  }
  if (type.typeId === id.BLOB && value instanceof Uint8Array) return blobValue(value);
  if (type.typeId === id.TIMESTAMP_TZ && value instanceof Date)
    return timestampTZValue(BigInt(value.getTime()) * 1000n);
  if (type.alias === 'JSON' && typeof value === 'object') return JSON.stringify(value);
  return value;
}

const composite = new Set([id.ARRAY, id.LIST, id.STRUCT, id.MAP, id.UNION]);

export function bindRemoteParameters(prepared, parameters) {
  if (prepared.parameterCount !== parameters.length)
    throw new Error('SQL parameter count does not match supplied values');
  for (let index = 0; index < parameters.length; index++) {
    const value = decodeParameter(parameters[index]);
    const position = index + 1;
    if (value === null) prepared.bindNull(position);
    else if (typeof value === 'bigint') {
      if (value >= -(2n ** 127n) && value < 2n ** 127n) prepared.bindHugeInt(position, value);
      else prepared.bindBigNum(position, value);
    } else if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || !Number.isInteger(value) || Object.is(value, -0))
    )
      prepared.bindDouble(position, value);
    else if (typeof value !== 'object') prepared.bindValue(position, value);
    else if (value instanceof Uint8Array) prepared.bindBlob(position, value);
    else if (value instanceof Date)
      prepared.bindTimestampTZ(position, timestampTZValue(BigInt(value.getTime()) * 1000n));
    else {
      const type = prepared.parameterType(position);
      if (composite.has(type.typeId)) prepared.bindValue(position, typedValue(value, type), type);
      else if (type.alias === 'JSON') prepared.bindVarchar(position, JSON.stringify(value));
      else throw new Error('Use an explicit DuckDB collection or JSON type for structured parameters');
    }
  }
}

export function remoteResultValue(value, type, recurse) {
  if (value === null) return null;
  if (typeof value === 'bigint') return { type: 'bigint', value: String(value) };
  if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'number', value: String(value) };
  if (Object.is(value, -0)) return { type: 'number', value: '-0' };
  if (type.typeId === id.BLOB) return { type: 'binary', value: Buffer.from(value.bytes).toString('base64') };
  if (type.typeId === id.VARIANT)
    return { type: 'variant', value: JsonDuckDBValueConverter(value, type, JsonDuckDBValueConverter) };
  if (type.typeId === id.MAP)
    return {
      type: 'map',
      value: value.entries.map(({ key, value: item }) => [
        recurse(key, type.keyType, recurse),
        recurse(item, type.valueType, recurse),
      ]),
    };
  if (type.typeId === id.STRUCT && !type.isTuple)
    return {
      type: 'object',
      value: type.entryNames.map((name, index) => [
        name,
        recurse(value.entries[name], type.entryTypes[index], recurse),
      ]),
    };
  const converted = JsonDuckDBValueConverter(value, type, recurse);
  if (Array.isArray(converted)) return { type: 'array', value: converted };
  if (converted && typeof converted === 'object') return { type: 'object', value: Object.entries(converted) };
  return converted;
}
