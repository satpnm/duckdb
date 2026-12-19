import { element, legendLabel } from './dom.js';

const collections = [
  ['decimal', 'DECIMAL'],
  ['array', 'ARRAY · fixed length'],
  ['list', 'LIST · variable length'],
  ['struct', 'STRUCT'],
  ['map', 'MAP'],
  ['enum', 'ENUM'],
  ['union', 'UNION'],
  ['named', 'Named type'],
  ['custom', 'Custom type expression'],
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

export function typeControl(type, choices, update, dirty, depth = 0, label = 'Data type') {
  const selection = type.kind === 'scalar' ? type.name : type.kind;
  const select = element(
    'select',
    {
      'aria-label': label,
      onchange: (event) => {
        const value = event.currentTarget.value;
        const next = choices.includes(value) ? simpleType(value) : model(value);
        control.replaceWith(typeControl(next, choices, update, dirty, depth, label));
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
        depth + 1,
        name,
      ),
    );
  switch (type.kind) {
    case 'decimal':
      control.append(
        element(
          'div',
          { class: 'type-inline' },
          input('width', 'Precision', { type: 'number', min: 1, max: 38, required: true }),
          input('scale', 'Scale', { type: 'number', min: 0, max: 38, required: true }),
        ),
      );
      break;
    case 'array':
      control.append(
        input('length', 'Array length', { type: 'number', min: 1, max: 100000, required: true }),
        child('valueType', 'Element type'),
      );
      break;
    case 'list':
      control.append(child('valueType', 'Element type'));
      break;
    case 'map':
      control.append(child('keyType', 'Key type'), child('valueType', 'Value type'));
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
      control.append(legendLabel('Labels, one per line', values));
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
                depth + 1,
                'Field type',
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
                'Remove field',
              ),
            ),
          ),
        );
      };
      draw();
      control.append(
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
          'Add field',
        ),
      );
      break;
    }
    case 'named':
      control.append(
        input('schema', 'Type schema', { required: true }),
        input('name', 'Type name', { required: true }),
      );
      break;
    case 'custom':
      control.append(
        input('expression', 'DuckDB type expression', {
          required: true,
          placeholder: 'Example: VARCHAR[3][]',
        }),
      );
      break;
  }
  return control;
}
