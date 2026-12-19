// Wire values use tagged containers so that user-provided object keys never
// conflict with protocol metadata. Primitive JSON values remain primitives.
export function encodeParameter(value, depth = 0) {
  if (depth > 20) throw new TypeError('Parameter nesting exceeds 20 levels');
  const encode = (item) => encodeParameter(item, depth + 1);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { type: 'number', value: String(value) };
    if (Object.is(value, -0)) return { type: 'number', value: '-0' };
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      throw new TypeError('Use bigint or a string for integers outside the safe JavaScript range');
    return value;
  }
  if (typeof value === 'bigint') return { type: 'bigint', value: String(value) };
  if (value instanceof Date) return { type: 'date', value: value.toISOString() };
  if (value instanceof Uint8Array) return { type: 'binary', value: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return { type: 'array', value: Array.from(value, encode) };
  if (value instanceof Map)
    return { type: 'map', value: [...value].map(([key, item]) => [encode(key), encode(item)]) };
  if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return { type: 'object', value: Object.entries(value).map(([key, item]) => [key, encode(item)]) };
  throw new TypeError(
    'Unsupported remote SQL parameter. Use a supported JavaScript value or an explicit SQL cast.',
  );
}

export function decodeResult(value) {
  if (value === null || typeof value !== 'object') return value;
  switch (value.type) {
    case 'bigint':
      return BigInt(value.value);
    case 'number':
      return Number(value.value);
    case 'binary':
      return Buffer.from(value.value, 'base64');
    case 'array':
      return value.value.map(decodeResult);
    case 'object':
      return Object.fromEntries(value.value.map(([key, item]) => [key, decodeResult(item)]));
    case 'map':
      return new Map(value.value.map(([key, item]) => [decodeResult(key), decodeResult(item)]));
    case 'variant':
      return value.value;
    default:
      throw new Error('Invalid remote DuckDB result value');
  }
}
