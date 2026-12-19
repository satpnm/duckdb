import { element, legendLabel } from './dom.js';

const collections = [
  ['decimal', 'DECIMAL'],
  ['array', 'ARRAY · Fixed Length'],
  ['list', 'LIST · Variable Length'],
  ['struct', 'STRUCT'],
  ['map', 'MAP'],
  ['enum', 'ENUM'],
  ['union', 'UNION'],
  ['named', 'Named Type'],
  ['custom', 'Custom Type Expression'],
];
export const simpleType = (name = 'VARCHAR') => ({ kind: 'scalar', name });

function model(kind) {
  switch (kind) {
    case 'decimal':
      return { kind, width: 18, scale: 3 };
    case 'array':
      return { kind, length: 3, valueType: simpleType() };
    case 'list':
      return { kind, valueType: simpleType() };
    case 'map':
      return { kind, keyType: simpleType(), valueType: simpleType() };
    case 'enum':
      return { kind, values: [] };
    case 'struct':
    case 'union':
      return { kind, fields: [{ name: 'value', type: simpleType() }] };
    case 'named':
      return { kind, schema: '', name: '' };
    default:
      return { kind, expression: '' };
  }
}

export function typeControl(
  type,
  choices,
  update,
  dirty,
  { depth = 0, label = 'Data Type', columnLayout = false } = {},
) {
  const selection = type.kind === 'scalar' ? type.name : type.kind;
  const select = element(
    'select',
    {
      'aria-label': label,
      onchange: (event) => {
        const value = event.currentTarget.value;
        const next = choices.includes(value) ? simpleType(value) : model(value);
        control.replaceWith(typeControl(next, choices, update, dirty, { depth, label, columnLayout }));
        update(next);
        dirty();
      },
    },
    ...[...choices.map((name) => [name, name]), ...(depth < 11 ? collections : collections.slice(-2))].map(
      ([value, text]) => element('option', { value, selected: value === selection }, text),
    ),
  );
  const selector = legendLabel(label, select);
  selector.classList.add('type-selector');
  const control = element('div', { class: 'type-control' }, selector);
  const details = element('div', { class: 'type-details' });
  const input = (key, name, options = {}) =>
    legendLabel(
      name,
      element('input', {
        ...options,
        value: type[key],
        oninput: (event) => {
          type[key] =
            options.type === 'number' ? Number(event.currentTarget.value) : event.currentTarget.value;
          dirty();
        },
      }),
    );
  const child = (key, name) =>
    element(
      'div',
      { class: 'type-child' },
      typeControl(
        type[key],
        choices,
        (value) => {
          type[key] = value;
        },
        dirty,
        { depth: depth + 1, label: name },
      ),
    );
  const arrayLength = () =>
    input('length', 'Array Length', { type: 'number', min: 1, max: 100000, required: true });
  const elementType = () => child('valueType', 'Element Type');
  const typeSchema = () => input('schema', 'Type Schema', { required: true });
  const typeName = () => input('name', 'Type Name', { required: true });
  const typeExpression = () =>
    input('expression', 'DuckDB Type Expression', {
      required: true,
      placeholder: 'Example: VARCHAR[3][]',
    });

  function decimalParameters() {
    const message = 'Enter precision and scale separated by a comma (precision 1–38, scale 0–precision).';
    const field = element('input', {
      value: type.invalidParameters ?? `${type.width}, ${type.scale}`,
      required: true,
      title: message,
      oninput: () => {
        const match = /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(field.value);
        const width = Number(match?.[1]);
        const scale = Number(match?.[2]);
        const valid = Boolean(match && width >= 1 && width <= 38 && scale <= width);
        if (valid) {
          type.width = width;
          type.scale = scale;
          delete type.invalidParameters;
        } else {
          type.invalidParameters = field.value;
        }
        field.setCustomValidity(valid ? '' : message);
        dirty();
      },
    });
    if (type.invalidParameters !== undefined) field.setCustomValidity(message);
    return legendLabel('Precision, Scale', field);
  }

  if (columnLayout) {
    let parameterSlot = legendLabel('Array Length', element('input', { type: 'number', disabled: true }));
    let valueSlot = legendLabel(
      'Element Type',
      element('select', { 'aria-label': 'Element Type', disabled: true }, element('option', { value: '' })),
    );
    switch (type.kind) {
      case 'array':
        parameterSlot = arrayLength();
        valueSlot = elementType();
        break;
      case 'list':
        valueSlot = elementType();
        break;
      case 'decimal':
        parameterSlot = decimalParameters();
        break;
      case 'map':
        parameterSlot = child('keyType', 'Key Type');
        valueSlot = child('valueType', 'Value Type');
        break;
      case 'named':
        parameterSlot = typeSchema();
        valueSlot = typeName();
        break;
      case 'custom':
        valueSlot = typeExpression();
        break;
    }
    parameterSlot.classList.add('type-parameter-slot');
    valueSlot.classList.add('type-value-slot');
    control.append(parameterSlot, valueSlot);
  }
  switch (type.kind) {
    case 'decimal':
      if (!columnLayout)
        details.append(
          element(
            'div',
            { class: 'type-inline' },
            input('width', 'Precision', { type: 'number', min: 1, max: 38, required: true }),
            input('scale', 'Scale', { type: 'number', min: 0, max: 38, required: true }),
          ),
        );
      break;
    case 'array':
      if (!columnLayout) details.append(arrayLength(), elementType());
      break;
    case 'list':
      if (!columnLayout) details.append(elementType());
      break;
    case 'map':
      if (!columnLayout) details.append(child('keyType', 'Key Type'), child('valueType', 'Value Type'));
      break;
    case 'enum': {
      const values = element(
        'textarea',
        {
          rows: 3,
          oninput: (event) => {
            type.values = event.currentTarget.value.split('\n');
            dirty();
          },
        },
        type.values.join('\n'),
      );
      details.append(legendLabel('Labels, One per Line', values));
      break;
    }
    case 'struct':
    case 'union': {
      const fields = element('div', { class: 'type-fields' });
      const draw = () => {
        fields.replaceChildren(
          ...type.fields.map((field, index) =>
            element(
              'fieldset',
              { class: 'type-child' },
              legendLabel(
                'Name',
                element('input', {
                  value: field.name,
                  required: true,
                  oninput: (event) => {
                    field.name = event.currentTarget.value;
                    dirty();
                  },
                }),
              ),
              typeControl(
                field.type,
                choices,
                (value) => {
                  field.type = value;
                },
                dirty,
                { depth: depth + 1, label: 'Field Type' },
              ),
              element(
                'button',
                {
                  type: 'button',
                  onclick: () => {
                    type.fields.splice(index, 1);
                    draw();
                    dirty();
                  },
                },
                'Remove Field',
              ),
            ),
          ),
        );
      };
      draw();
      details.append(
        fields,
        element(
          'button',
          {
            type: 'button',
            onclick: () => {
              type.fields.push({ name: '', type: simpleType() });
              draw();
              dirty();
            },
          },
          'Add Field',
        ),
      );
      break;
    }
    case 'named':
      if (!columnLayout) details.append(typeSchema(), typeName());
      break;
    case 'custom':
      if (!columnLayout) details.append(typeExpression());
      break;
  }
  if (details.childElementCount) control.append(details);
  return control;
}
