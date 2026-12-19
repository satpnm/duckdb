import { expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql as query } from 'kysely';
import { readConfig } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';

test('sign in, manage a schema, use independent tabs, filter a table and switch theme', async ({
  page,
}, testInfo) => {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-playwright-'));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable browser fixture password',
    DUCKDB_PATH: join(directory, 'browser.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'tmp'),
    DUCKDB_CREATE_IF_MISSING: 'true',
    AUTO_CHECKPOINT_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    APP_METADATA_DIRECTORY: join(directory, 'storage'),
    IMPORT_DIRECTORY: join(directory, 'imports'),
    EXPORT_DIRECTORY: join(directory, 'exports'),
    BACKUP_DIRECTORY: join(directory, 'backups'),
  });
  const runtime = await startServer({ ...config, PORT: 0 });
  try {
    const errors = [];
    const externalRequests = [];
    const origin = `http://127.0.0.1:${runtime.server.address().port}`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        externalRequests.push(url.href);
        return route.abort();
      }
      return route.continue();
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    for (const path of [
      '/generated/utilities.css',
      '/vendor/inter/index.css',
      '/vendor/inter/files/inter-latin-wght-normal.woff2',
      '/vendor/fontawesome/css/fontawesome.min.css',
      '/vendor/fontawesome/css/solid.min.css',
      '/vendor/fontawesome/webfonts/fa-solid-900.woff2',
    ]) {
      expect((await page.request.get(origin + path)).ok()).toBe(true);
    }
    await expect(page.getByLabel('Username')).toHaveCSS('height', '32px');
    await expect(page.getByLabel('Username')).toHaveCSS(
      'font-family',
      '"Inter Variable", system-ui, sans-serif',
    );
    expect(
      await page.evaluate(async () => (await document.fonts.load('13px "Inter Variable"')).length),
    ).toBeGreaterThan(0);
    await expect(page.getByLabel('Username')).toHaveCSS('border-radius', '2px');
    await page.getByLabel('Username').fill('admin');
    await expect(page.getByLabel('Username')).toHaveCSS('outline-width', '1px');
    await page.getByLabel('Password', { exact: true }).fill(config.AUTH_PASSWORD);
    await expect(page.getByRole('button', { name: 'Sign In' })).toHaveCSS(
      'background-color',
      'rgb(103, 67, 153)',
    );
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page.locator('#ready-status')).toHaveText('Ready');
    const titlebar = page.locator('.titlebar');
    await expect(titlebar.getByRole('img', { name: 'DuckDB Studio' })).toBeVisible();
    await expect(titlebar.getByRole('img', { name: 'DuckDB Studio' })).toHaveCSS('height', '32px');
    await expect(titlebar.getByRole('img', { name: 'DuckDB Studio' })).toHaveCSS('width', '32px');
    await expect(titlebar.locator('#toggle-explorer')).toHaveCount(0);
    await expect(titlebar.getByRole('button', { name: 'Settings' })).toBeVisible();
    await expect(titlebar.getByRole('button', { name: 'Settings' })).toHaveCSS('width', '32px');
    await expect(titlebar.getByRole('button', { name: 'Settings' })).toHaveCSS('height', '32px');
    await expect(titlebar.getByRole('button', { name: 'Settings' })).toHaveCSS('border-top-width', '1px');
    await expect(titlebar.getByLabel('Schema', { exact: true })).toBeVisible();
    await expect(titlebar.getByRole('button', { name: '+ SQL Query' })).toBeVisible();
    await expect(titlebar.getByRole('button', { name: '+ SQL Query' })).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)',
    );
    await expect(page.locator('.statusbar')).toHaveCSS('background-color', 'rgb(57, 35, 83)');
    await titlebar.getByLabel('Schema', { exact: true }).focus();
    await expect(titlebar.getByLabel('Schema', { exact: true })).toHaveCSS('outline-width', '1px');
    const signOut = titlebar.getByRole('button', { name: 'Sign Out (admin)', exact: true });
    await expect(signOut).toBeVisible();
    await expect(signOut).toHaveCSS('border-top-width', '0px');
    await expect(signOut).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(titlebar).toHaveCSS('height', '44px');
    await expect(titlebar).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(titlebar).toHaveCSS('border-bottom-width', '1px');
    await expect(page.locator('#studio > .global-toolbar')).toHaveCount(0);
    await page.getByRole('button', { name: '+ Schema' }).click();
    await expect(page.getByRole('dialog', { name: 'Create Schema' }).locator('.dialog-header')).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)',
    );
    await page.getByLabel('Schema Name').fill('sales space');
    await expect(page.getByText('CREATE SCHEMA "sales space"')).toBeVisible();
    await page.getByRole('button', { name: 'Create Schema' }).click();
    await expect(page.getByLabel('Schema', { exact: true })).toHaveValue('sales space');
    await page.getByRole('button', { name: '+ SQL Query' }).click();
    const sql = page.locator('.monaco-host[data-ready="true"]');
    await expect(sql).toBeVisible();
    await sql.click();
    await page.keyboard.insertText(
      `
      CREATE TABLE "sales space".products (id BIGINT PRIMARY KEY, tags VARCHAR[], size INTEGER[2]);
      INSERT INTO "sales space".products VALUES (1, ['a'], [10, 11]), (2, ['b'], [20, 21]);
      SELECT 42 AS result
    `.trim(),
    );
    await page.getByRole('button', { name: 'Run SQL' }).click();
    await expect(page.getByText('Statement 3', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'products', exact: true }).click();
    await expect(page.getByRole('cell', { name: '["a"]', exact: true })).toBeVisible();
    const explorer = page.locator('#objects');
    const tablesHeading = explorer.getByRole('heading', { name: 'Tables', exact: true });
    await expect(tablesHeading).toBeVisible();
    await expect(tablesHeading).toHaveCSS('text-transform', 'uppercase');
    await expect(tablesHeading).toHaveCSS('color', 'rgb(103, 67, 153)');
    await expect(tablesHeading).toHaveCSS('font-size', '11px');
    await expect(explorer.getByRole('button', { name: 'products', exact: true })).toHaveCSS(
      'padding-left',
      '6px',
    );
    await expect(explorer.locator('details, .explorer-columns, .explorer-expand')).toHaveCount(0);
    const productsPanel = page.getByRole('tabpanel', { name: 'products', exact: true });
    await expect(
      productsPanel
        .getByRole('columnheader', { name: /^id\b/ })
        .getByRole('button', { name: 'id', exact: true }),
    ).toBeVisible();
    await expect(productsPanel.locator('thead th code')).toHaveCount(0);
    const whereBox = await page.getByLabel('WHERE Expression').boundingBox();
    const orderBox = await page.getByLabel('ORDER BY Expression').boundingBox();
    expect(Math.abs(whereBox.y - orderBox.y)).toBeLessThan(2);
    expect(whereBox.width).toBeGreaterThan(orderBox.width);
    for (const [label, box] of [
      ['WHERE', whereBox],
      ['ORDER BY', orderBox],
    ]) {
      const caption = productsPanel.locator('.filter-form').getByText(label, { exact: true });
      const captionBox = await caption.boundingBox();
      expect(Math.abs(captionBox.y + captionBox.height / 2 - box.y)).toBeLessThan(2);
      await expect(caption).toHaveCSS('font-weight', '500');
    }
    await expect(productsPanel.locator('.row-number')).toHaveCount(0);
    const selectionCell = productsPanel.locator('tbody tr').first().locator('td').first();
    const selectRecord = selectionCell.getByRole('checkbox', { name: 'Select record 1' });
    await expect(selectRecord).toBeVisible();
    expect((await selectionCell.boundingBox()).width).toBeLessThanOrEqual(28);
    await expect(selectionCell).toHaveCSS('vertical-align', 'middle');
    await expect(productsPanel.locator('thead th').last()).toHaveText('');
    await expect(productsPanel.locator('.row-actions input')).toHaveCount(0);
    const recordActions = productsPanel.locator('.row-actions').first();
    await expect(recordActions.getByRole('button', { name: 'Edit' })).toHaveCSS('color', 'rgb(103, 67, 153)');
    await expect(recordActions.getByRole('button', { name: 'Duplicate' })).toHaveCSS(
      'color',
      'rgb(34, 102, 158)',
    );
    await expect(recordActions.getByRole('button', { name: 'Delete' })).toHaveCSS(
      'color',
      'rgb(165, 41, 50)',
    );
    await selectRecord.check();
    await expect(productsPanel.getByRole('button', { name: 'Delete Selected' })).toBeEnabled();
    await selectRecord.uncheck();
    await expect(productsPanel.getByRole('button', { name: 'Delete Selected' })).toBeDisabled();
    const showQuery = productsPanel.getByRole('button', { name: 'Show Query', exact: true });
    const executedDialog = page.getByRole('dialog', { name: 'Executed SQL' });
    const executedSql = executedDialog.locator('.preview');
    await expect(executedDialog).toHaveCount(0);
    await showQuery.click();
    await expect(executedSql).toContainText('SELECT * FROM "sales space"."products"');
    await expect(executedSql).toContainText('LIMIT 101 OFFSET 0');
    await expect(executedSql).not.toContainText('Parameters:');
    const executedDialogBox = await executedDialog.boundingBox();
    expect(executedDialogBox.width).toBeLessThanOrEqual(600);
    expect(executedDialogBox.y).toBe(10);
    await executedDialog.getByRole('button', { name: 'Close Dialog' }).click();
    await expect(executedDialog).toHaveCount(0);
    for (const label of ['Edit', 'Duplicate', 'Delete']) {
      const button = page
        .getByRole('row')
        .filter({ has: page.getByRole('cell', { name: '["a"]', exact: true }) })
        .getByRole('button', { name: label, exact: true });
      await expect(button).toHaveCSS('width', '24px');
      await expect(button).toHaveAttribute('title', label);
    }
    await page.getByLabel('WHERE Expression').fill('id > 1');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('cell', { name: '["a"]', exact: true })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '["b"]', exact: true })).toBeVisible();
    await showQuery.click();
    await expect(executedSql).toContainText('id > 1');
    await expect(executedSql).toContainText('LIMIT 101 OFFSET 0');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.copiedQuery = text;
          },
        },
      });
    });
    await executedDialog.getByRole('button', { name: 'Copy SQL' }).click();
    await expect(executedDialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => window.copiedQuery)).toBe(await executedSql.textContent());
    await page.evaluate(() => {
      delete navigator.clipboard;
    });
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-executed-query.png') });
    await executedDialog.getByRole('button', { name: 'Close', exact: true }).click();
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-workspace.png') });
    await page.getByRole('button', { name: 'Visual Filters', exact: true }).click();
    const visual = page.getByRole('dialog', { name: 'Visual Filters' });
    await visual.getByRole('button', { name: 'Add Condition' }).click();
    await visual.getByLabel('Column').selectOption('id');
    await visual.getByLabel('Value').fill('2');
    await visual.getByRole('button', { name: 'Apply Filters' }).click();
    await expect(page.getByRole('cell', { name: '["b"]', exact: true })).toBeVisible();
    await showQuery.click();
    await expect(executedSql).toContainText(`"id" = '2'`);
    await expect(executedSql).toContainText('LIMIT 101 OFFSET 0');
    await executedDialog.getByRole('button', { name: 'Close Dialog' }).click();
    await page.route(
      '**/data',
      async (route) => {
        const response = await route.fetch();
        const result = await response.json();
        delete result.data.query;
        await route.fulfill({ response, json: result });
      },
      { times: 1 },
    );
    await productsPanel.getByRole('button', { name: 'Refresh Data' }).click();
    await showQuery.click();
    await expect(
      executedDialog.getByText('Query details are unavailable. Restart the server and refresh the table.'),
    ).toBeVisible();
    await executedDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: '["b"]', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Inspect tags' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Inspect tags' })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await page.getByRole('tab', { name: 'Query 1' }).click();
    await expect(page.getByText('Statement 3', { exact: false })).toBeVisible();
    await page.getByRole('tab', { name: 'products' }).click();
    await expect(page.getByLabel('WHERE Expression')).toHaveValue('id > 1');

    const splitter = page.getByRole('separator', { name: 'Explorer Width' });
    await splitter.focus();
    await splitter.press('ArrowRight');
    await expect(splitter).toHaveAttribute('aria-valuenow', '245');
    const sidebar = page.getByRole('complementary', { name: 'Database Explorer' });
    const collapseExplorer = sidebar.getByRole('button', { name: 'Collapse Explorer' });
    await collapseExplorer.click();
    const expandExplorer = sidebar.getByRole('button', { name: 'Expand Explorer' });
    await expect(expandExplorer).toBeVisible();
    await expect(expandExplorer).toBeFocused();
    await expect(expandExplorer).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar).toHaveCSS('width', '40px');
    await expect(sidebar.getByRole('searchbox')).toHaveCount(0);
    await expandExplorer.press('Enter');
    await expect(collapseExplorer).toHaveAttribute('aria-expanded', 'true');
    await expect(sidebar).toHaveCSS('width', '245px');
    await expect(sidebar.getByRole('searchbox')).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    expect((await settings.boundingBox()).y).toBe(10);
    await page.getByLabel('Theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(titlebar).toHaveCSS('background-color', 'rgb(40, 34, 54)');
    await expect(settings.locator('.dialog-header')).toHaveCSS('background-color', 'rgb(40, 34, 54)');
    await expect(sql.locator('.monaco-editor').first()).toHaveCSS('background-color', 'rgb(40, 34, 54)');
    await settings.getByRole('button', { name: 'Close Dialog' }).click();
    await expect(settings).not.toBeVisible();
    await expect(recordActions.getByRole('button', { name: 'Edit' })).toHaveCSS(
      'color',
      'rgb(196, 166, 255)',
    );
    await expect(recordActions.getByRole('button', { name: 'Duplicate' })).toHaveCSS(
      'color',
      'rgb(134, 196, 255)',
    );
    await expect(recordActions.getByRole('button', { name: 'Delete' })).toHaveCSS(
      'color',
      'rgb(255, 155, 163)',
    );
    await expect(page.getByRole('button', { name: '+ SQL Query' })).toHaveCSS('height', '32px');
    await expect(page.getByRole('button', { name: '+ SQL Query' })).toHaveCSS('border-radius', '2px');
    await expect(page.getByLabel('Schema', { exact: true })).toHaveCSS('height', '32px');
    await expect(page.getByLabel('Schema', { exact: true })).toHaveCSS('border-radius', '2px');

    await page.getByRole('button', { name: 'Create Table', exact: true }).click();
    const designer = page.getByRole('dialog', { name: 'Create Table' });
    const firstColumn = designer.getByRole('group', { name: 'Column 1' });
    await expect(firstColumn.getByLabel('1. Column Name', { exact: true })).toHaveValue('id');
    await expect(firstColumn.getByLabel('Data Type')).toHaveValue('BIGINT');
    for (const label of ['Array Length', 'Element Type']) {
      await expect(firstColumn.getByLabel(label, { exact: true })).toBeDisabled();
      await expect(firstColumn.getByLabel(label, { exact: true })).toHaveValue('');
    }
    const nameBox = await firstColumn.getByLabel('1. Column Name', { exact: true }).boundingBox();
    await expect(firstColumn.locator('.designer-row-number')).toHaveCount(0);
    await expect(firstColumn).toHaveCSS('border-top-width', '0px');
    const firstRowBox = await firstColumn.boundingBox();
    expect(Math.abs(nameBox.x - firstRowBox.x)).toBeLessThan(2);
    expect(firstRowBox.height).toBeLessThan(35);
    const modalBox = await designer.boundingBox();
    expect(modalBox.width).toBeGreaterThan(1230);
    expect(modalBox.y).toBe(10);
    const tableNameBox = await designer.getByLabel('Table Name').boundingBox();
    const ifNotExistsBox = await designer.getByLabel('If Not Exists').boundingBox();
    expect(
      Math.abs(tableNameBox.y + tableNameBox.height / 2 - ifNotExistsBox.y - ifNotExistsBox.height / 2),
    ).toBeLessThan(2);
    for (const [scope, label] of [
      [designer, 'Table Name'],
      [firstColumn, '1. Column Name'],
      [firstColumn, 'Data Type'],
    ]) {
      const caption = scope.getByText(label, { exact: true });
      await expect(caption).toHaveCSS('font-weight', '500');
      const labelBox = await caption.boundingBox();
      const inputBox = await scope.getByLabel(label, { exact: true }).boundingBox();
      expect(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y)).toBeLessThan(2);
    }
    for (const control of [
      firstColumn.getByLabel('Data Type'),
      firstColumn.getByLabel('Array Length'),
      firstColumn.getByLabel('Element Type', { exact: true }),
      firstColumn.getByLabel('Nullable'),
      firstColumn.getByLabel('Primary Key'),
      firstColumn.getByLabel('Unique'),
      firstColumn.getByRole('button', { name: 'Default and Generated Expressions' }),
      firstColumn.getByRole('button', { name: 'Remove' }),
    ]) {
      const box = await control.boundingBox();
      expect(Math.abs(box.y + box.height / 2 - nameBox.y - nameBox.height / 2)).toBeLessThan(2);
    }
    const options = firstColumn.getByRole('group', { name: 'Column Options' });
    expect((await options.boundingBox()).width).toBeLessThan(165);
    const columnActions = firstColumn.getByRole('group', { name: 'Column Actions' });
    expect((await columnActions.boundingBox()).width).toBeLessThanOrEqual(140);
    for (const label of ['Move Up', 'Move Down', 'Duplicate', 'Remove']) {
      const button = columnActions.getByRole('button', { name: label });
      await expect(button).toHaveAttribute('title', label);
      await expect(button).toHaveCSS('width', '32px');
      await expect(button).toHaveCSS('height', '32px');
    }
    await expect(columnActions.getByRole('button', { name: 'Move Up' })).toBeDisabled();
    await expect(columnActions.getByRole('button', { name: 'Move Down' })).toBeDisabled();
    await expect(columnActions.getByRole('button', { name: 'Remove' })).toBeDisabled();
    const nullable = options.getByRole('button', { name: 'Nullable' });
    await expect(nullable).toHaveAttribute('aria-pressed', 'false');
    await nullable.click();
    await expect(nullable).toHaveAttribute('aria-pressed', 'true');
    await nullable.click();
    const unique = options.getByRole('button', { name: 'Unique' });
    await unique.click();
    await expect(unique).toHaveAttribute('aria-pressed', 'true');
    await unique.click();
    const expressions = options.getByRole('button', { name: 'Default and Generated Expressions' });
    await expect(expressions).toHaveAttribute('title', /Configured/);
    await expect(firstColumn.getByRole('button', { name: 'Primary Key' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expressions.click();
    const expressionDialog = page.getByRole('dialog', { name: 'Column Expressions' });
    await expect(expressionDialog.getByLabel('Default Expression', { exact: true })).toHaveValue(
      "nextval('id_seq')",
    );
    await expect(expressionDialog.getByLabel('Generated Expression', { exact: true })).toHaveValue('');
    expect((await expressionDialog.boundingBox()).width).toBeLessThanOrEqual(600);
    await expressionDialog.getByLabel('Default Expression', { exact: true }).fill('42');
    await expressionDialog.getByRole('button', { name: 'Done' }).click();
    await expect(expressions).toHaveAttribute('aria-expanded', 'false');
    await expect(expressions).toHaveAttribute('title', /Configured/);
    await expect(expressionDialog).toHaveCount(0);
    await expressions.click();
    await expect(expressionDialog.getByLabel('Default Expression', { exact: true })).toHaveValue('42');
    await expressionDialog.getByLabel('Default Expression', { exact: true }).fill("nextval('id_seq')");
    await expressionDialog.getByRole('button', { name: 'Close Dialog' }).click();
    await expect(expressionDialog).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 820 });
    await expect(firstColumn.getByRole('button', { name: 'Remove' })).toBeInViewport();
    expect(await firstColumn.evaluate((column) => column.scrollWidth)).toBeLessThanOrEqual(
      await firstColumn.evaluate((column) => column.clientWidth),
    );
    await page.setViewportSize({ width: 800, height: 320 });
    const header = designer.locator('.dialog-header');
    const headerBox = await header.boundingBox();
    const closeBox = await header.getByRole('button', { name: 'Close Dialog' }).boundingBox();
    expect(headerBox.x + headerBox.width - closeBox.x - closeBox.width).toBeLessThan(20);
    const scroll = await designer.locator('.dialog-body').evaluate((body) => {
      body.scrollTop = body.scrollHeight;
      return body.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    expect((await header.boundingBox()).y).toBe(headerBox.y);
    await page.setViewportSize({ width: 1280, height: 820 });
    await designer.getByLabel('Table Name').fill('shipments');
    await expect(firstColumn.getByRole('button', { name: 'Primary Key' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await designer.getByRole('button', { name: 'Add Column' }).click();
    const secondColumn = designer.getByRole('group', { name: 'Column 2' });
    await secondColumn.getByLabel('2. Column Name', { exact: true }).fill('dimensions');
    await secondColumn.getByLabel('Data Type').selectOption('list');
    await expect(secondColumn.getByLabel('Array Length')).toBeDisabled();
    await expect(secondColumn.getByLabel('Array Length')).toHaveValue('');
    await expect(secondColumn.getByLabel('Element Type', { exact: true })).toBeEnabled();
    await secondColumn.getByLabel('Element Type', { exact: true }).selectOption('array');
    await expect(secondColumn.getByLabel('Array Length').last()).toBeEnabled();
    await expect(secondColumn.getByLabel('Element Type', { exact: true }).last()).toHaveValue('VARCHAR');
    await secondColumn.getByLabel('Data Type').selectOption('decimal');
    const decimalParameters = secondColumn.getByLabel('Precision, Scale', { exact: true });
    await expect(decimalParameters).toHaveValue('18, 3');
    await expect(secondColumn.getByLabel('Element Type', { exact: true })).toBeDisabled();
    const decimalBox = await decimalParameters.boundingBox();
    const arraySlotBox = await firstColumn.getByLabel('Array Length').boundingBox();
    expect(Math.abs(decimalBox.x - arraySlotBox.x)).toBeLessThan(2);
    expect(Math.abs(decimalBox.width - arraySlotBox.width)).toBeLessThan(2);
    expect(
      Math.abs(decimalBox.y - (await secondColumn.getByLabel('2. Column Name').boundingBox()).y),
    ).toBeLessThan(2);
    await decimalParameters.fill('3, 5');
    expect(await decimalParameters.evaluate((input) => input.validity.valid)).toBe(false);
    await designer.getByRole('button', { name: 'Preview SQL' }).click();
    await expect(page.getByRole('dialog', { name: 'SQL Preview' })).toHaveCount(0);
    await decimalParameters.fill('12, 4');
    expect(await decimalParameters.evaluate((input) => input.validity.valid)).toBe(true);
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-designer-decimal.png') });
    await designer.getByRole('button', { name: 'Preview SQL' }).click();
    const decimalPreview = page.getByRole('dialog', { name: 'SQL Preview' });
    await expect(decimalPreview.locator('.preview')).toContainText('DECIMAL(12, 4)');
    await decimalPreview.getByRole('button', { name: 'Close Dialog' }).click();
    await secondColumn.getByLabel('Data Type').selectOption('map');
    for (const label of ['Key Type', 'Value Type']) {
      const field = secondColumn.getByLabel(label, { exact: true });
      await expect(field).toBeEnabled();
      expect(
        Math.abs(
          (await field.boundingBox()).y - (await secondColumn.getByLabel('2. Column Name').boundingBox()).y,
        ),
      ).toBeLessThan(2);
    }
    await secondColumn.getByLabel('Data Type').selectOption('named');
    await expect(secondColumn.getByLabel('Type Schema')).toBeVisible();
    await expect(secondColumn.getByLabel('Type Name')).toBeVisible();
    await secondColumn.getByLabel('Data Type').selectOption('custom');
    await expect(secondColumn.getByLabel('DuckDB Type Expression')).toBeVisible();
    await secondColumn.getByLabel('Data Type').selectOption('array');
    await expect(secondColumn.getByLabel('Array Length')).toBeEnabled();
    await expect(secondColumn.getByLabel('Element Type', { exact: true })).toBeEnabled();
    await secondColumn.getByLabel('Array Length').fill('2');
    await secondColumn.getByLabel('Element Type', { exact: true }).selectOption('INTEGER');
    for (const label of ['Array Length', 'Element Type']) {
      const labelBox = await secondColumn.getByText(label, { exact: true }).boundingBox();
      const inputBox = await secondColumn.getByLabel(label, { exact: true }).boundingBox();
      expect(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y)).toBeLessThan(2);
    }
    const arrayNameBox = await secondColumn.getByLabel('2. Column Name', { exact: true }).boundingBox();
    for (const control of [
      secondColumn.getByLabel('Array Length'),
      secondColumn.getByLabel('Element Type', { exact: true }),
      secondColumn.getByRole('button', { name: 'Remove' }),
    ]) {
      const box = await control.boundingBox();
      expect(Math.abs(box.y - arrayNameBox.y)).toBeLessThan(2);
    }
    expect((await secondColumn.getByLabel('Array Length').boundingBox()).width).toBeLessThanOrEqual(100);
    for (const [firstLabel, secondLabel] of [
      ['1. Column Name', '2. Column Name'],
      ['Data Type', 'Data Type'],
      ['Array Length', 'Array Length'],
      ['Element Type', 'Element Type'],
    ]) {
      const firstBox = await firstColumn.getByLabel(firstLabel, { exact: true }).boundingBox();
      const secondBox = await secondColumn.getByLabel(secondLabel, { exact: true }).boundingBox();
      expect(Math.abs(firstBox.x - secondBox.x)).toBeLessThan(2);
      expect(Math.abs(firstBox.width - secondBox.width)).toBeLessThan(2);
    }
    await secondColumn.getByRole('button', { name: 'Duplicate' }).click();
    const thirdColumn = designer.getByRole('group', { name: 'Column 3' });
    await expect(thirdColumn.getByLabel('3. Column Name', { exact: true })).toHaveValue('dimensions');
    await expect(thirdColumn.getByLabel('Array Length')).toHaveValue('2');
    await expect(thirdColumn.getByLabel('Element Type', { exact: true })).toHaveValue('INTEGER');
    await thirdColumn.getByLabel('3. Column Name', { exact: true }).fill('temporary');
    await thirdColumn.getByRole('button', { name: 'Move Up' }).click();
    await expect(secondColumn.getByLabel('2. Column Name', { exact: true })).toHaveValue('temporary');
    await secondColumn.getByRole('button', { name: 'Move Down' }).click();
    await expect(thirdColumn.getByLabel('3. Column Name', { exact: true })).toHaveValue('temporary');
    await thirdColumn.getByRole('button', { name: 'Remove' }).click();
    await expect(thirdColumn).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 820 });
    expect(await secondColumn.evaluate((column) => column.scrollWidth)).toBeLessThanOrEqual(
      await secondColumn.evaluate((column) => column.clientWidth),
    );
    await page.setViewportSize({ width: 1280, height: 820 });
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-designer.png') });
    await expect(designer.locator('.preview')).toHaveCount(0);
    const createTable = designer.getByRole('button', { name: 'Create Table', exact: true });
    await expect(createTable).toBeDisabled();
    await designer.getByRole('button', { name: 'Preview SQL' }).click();
    const sqlPreview = page.getByRole('dialog', { name: 'SQL Preview' });
    await expect(sqlPreview.getByText(/"dimensions" INTEGER\[2\]/)).toBeVisible();
    await expect(sqlPreview.locator('.preview')).toContainText("nextval('id_seq')");
    await expect(sqlPreview.locator('.preview')).toContainText(
      'CREATE SEQUENCE IF NOT EXISTS "sales space"."id_seq" START 1',
    );
    await expect(sqlPreview.locator('.preview')).toContainText('PRIMARY KEY ("id")');
    const sequencesBefore =
      await query`SELECT sequence_name FROM duckdb_sequences() WHERE schema_name = 'sales space' AND sequence_name = 'id_seq'`.execute(
        runtime.database.kysely,
      );
    expect(sequencesBefore.rows).toEqual([]);
    const sqlPreviewBox = await sqlPreview.boundingBox();
    expect(sqlPreviewBox.width).toBeLessThanOrEqual(600);
    expect(sqlPreviewBox.y).toBe(10);
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-sql-preview.png') });
    await sqlPreview.getByRole('button', { name: 'Close Dialog' }).click();
    await expect(sqlPreview).not.toBeVisible();
    await expect(designer.locator('.preview')).toHaveCount(0);
    await expect(createTable).toBeEnabled();
    await secondColumn.getByLabel('Array Length').fill('3');
    await expect(createTable).toBeDisabled();
    await secondColumn.getByLabel('Array Length').fill('2');
    await designer.getByRole('button', { name: 'Preview SQL' }).click();
    await expect(sqlPreview.getByText(/"dimensions" INTEGER\[2\]/)).toBeVisible();
    await sqlPreview.getByRole('button', { name: 'Close', exact: true }).click();
    await createTable.click();
    await page.getByRole('button', { name: 'shipments', exact: true }).click();
    await expect(explorer.getByRole('heading', { name: 'Sequences', exact: true })).toBeVisible();
    await expect(explorer.getByRole('button', { name: 'id_seq', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '+ Insert' }).click();
    const editor = page.getByRole('dialog', { name: 'Insert Record' });
    const id = editor.getByRole('group', { name: 'id', exact: true });
    await expect(id.getByLabel('Supply a Value')).not.toBeChecked();
    await editor.getByRole('button', { name: 'Save Record' }).click();
    await expect(editor).not.toBeVisible();
    const generatedIds = await query`SELECT id FROM "sales space".shipments`.execute(runtime.database.kysely);
    expect(generatedIds.rows.map(({ id }) => String(id))).toEqual(['1']);
    await page.getByRole('button', { name: '+ Insert' }).click();
    await id.getByLabel('NULL', { exact: true }).uncheck();
    await id.getByRole('textbox', { name: 'id', exact: true }).fill('9007199254740999');
    const dimensions = editor.getByRole('group', { name: 'dimensions', exact: true });
    await dimensions.getByLabel('NULL', { exact: true }).first().uncheck();
    const nullControls = dimensions.getByLabel('NULL', { exact: true });
    await nullControls.nth(1).uncheck();
    await dimensions.getByRole('textbox', { name: 'Element 1' }).fill('10');
    await nullControls.nth(2).uncheck();
    await dimensions.getByRole('textbox', { name: 'Element 2' }).fill('20');
    await editor.getByRole('button', { name: 'Save Record' }).click();
    await expect(page.getByRole('cell', { name: '9007199254740999', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '[10,20]', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Alter Table', exact: true }).click();
    const alter = page.getByRole('dialog', { name: 'Alter Table' });
    await alter.getByLabel('Operation').selectOption('addColumn');
    await alter.getByLabel('New Name').fill('note');
    await alter.getByRole('button', { name: 'Preview SQL' }).click();
    await expect(alter.getByText(/ADD COLUMN "note" VARCHAR/)).toBeVisible();
    await alter.getByRole('button', { name: 'Apply Change' }).click();
    await expect(page.getByRole('cell', { name: 'note', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Data', exact: true }).click();
    const shipments = page.getByRole('tabpanel', { name: 'shipments' });
    const firstShipment = shipments
      .getByRole('row')
      .filter({ has: page.getByRole('checkbox', { name: 'Select record 1', exact: true }) });
    await firstShipment.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteRecord = page.getByRole('dialog', { name: 'Delete Record' });
    await expect(deleteRecord.getByText('Delete this record from "shipments"?')).toBeVisible();
    await expect(deleteRecord.locator('input, pre')).toHaveCount(0);
    await expect(deleteRecord.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await deleteRecord.getByRole('button', { name: 'Cancel' }).click();
    await expect(firstShipment).toBeVisible();
    await shipments.getByRole('checkbox', { name: 'Select record 1', exact: true }).check();
    await shipments.getByRole('checkbox', { name: 'Select record 9007199254740999', exact: true }).check();
    await shipments.getByRole('button', { name: 'Delete Selected' }).click();
    const deleteBatch = page.getByRole('dialog', { name: 'Delete 2 Records' });
    await expect(deleteBatch.getByText('Delete 2 records from "shipments"?')).toBeVisible();
    await expect(deleteBatch.locator('input, pre')).toHaveCount(0);
    await deleteBatch.getByRole('button', { name: 'Delete 2 Records' }).click();
    await expect(shipments.locator('tbody tr')).toHaveCount(0);

    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const importTab = page.getByRole('tabpanel', { name: 'Import' });
    await importTab.getByLabel('Source File').setInputFiles({
      name: 'incoming.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('id,name\n1,one\n2,two\n'),
    });
    await importTab.getByRole('button', { name: 'Upload and Preview' }).click();
    await expect(importTab.getByRole('cell', { name: 'two', exact: true })).toBeVisible();
    await importTab.getByRole('button', { name: 'Import Rows', exact: true }).click();
    await expect(importTab.getByText('Imported 2 rows', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'incoming', exact: true }).click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exporter = page.getByRole('dialog', { name: 'Export Table' });
    await exporter.getByRole('button', { name: 'Export', exact: true }).click();
    const file = page.waitForEvent('download');
    await exporter.getByRole('link', { name: 'Download incoming.csv' }).click();
    expect((await file).suggestedFilename()).toBe('incoming.csv');
    await exporter.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
    await page.getByRole('button', { name: 'Administration', exact: true }).click();
    await page.getByRole('button', { name: 'Backups', exact: true }).click();
    await page.getByRole('button', { name: 'Create Backup', exact: true }).click();
    await expect(page.getByText('Backup created and verified', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Keep SQL Drafts on This Browser').check();
    await settings.getByRole('button', { name: 'Close Dialog' }).click();
    await page.getByRole('button', { name: '+ SQL Query' }).click();
    const draftEditor = page
      .getByRole('tabpanel', { name: 'Query 2' })
      .locator('.monaco-host[data-ready="true"]');
    await expect(draftEditor).toBeVisible();
    await draftEditor.click();
    await page.keyboard.insertText('SELECT 123456 AS logout_draft');
    await page.getByRole('tab', { name: 'incoming', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) => key.startsWith('duckdb-studio.workspace:'))
            .some((key) => localStorage.getItem(key).includes('logout_draft')),
        ),
      )
      .toBe(true);
    await page.reload();
    await expect(page.getByRole('tab', { name: 'incoming', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tab', { name: 'Query 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'incoming', exact: true })).toHaveAttribute(
      'aria-current',
      'true',
    );

    await signOut.click();
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((key) => key.startsWith('duckdb-studio.workspace:')),
      ),
    ).toEqual([]);
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill(config.AUTH_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page.getByLabel('Schema', { exact: true })).toHaveValue('main');
    await expect(page.locator('#empty-workspace')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.locator('#objects .selected')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await signOut.click();
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
    expect(errors).toEqual([]);
    expect(externalRequests).toEqual([]);
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('browser renders bounded pages on a two-million-row fixture', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-browser-scale-'));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable browser scale password',
    DUCKDB_CREATE_IF_MISSING: 'true',
    AUTO_CHECKPOINT_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    DUCKDB_PATH: join(directory, 'browser-scale.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'tmp'),
    APP_METADATA_DIRECTORY: join(directory, 'storage'),
    IMPORT_DIRECTORY: join(directory, 'imports'),
    EXPORT_DIRECTORY: join(directory, 'exports'),
    BACKUP_DIRECTORY: join(directory, 'backups'),
  });
  const runtime = await startServer({ ...config, PORT: 0 });
  try {
    await query`CREATE TABLE samples AS SELECT range AS id, range % 100 AS category, 'row-' || range AS label FROM range(2000000)`.execute(
      runtime.database.kysely,
    );
    await page.goto(`http://127.0.0.1:${runtime.server.address().port}`);
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill(config.AUTH_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    const table = page.getByRole('button', { name: 'samples', exact: true });
    await expect(table).toBeVisible();
    const opened = performance.now();
    await table.click();
    const panel = page.getByRole('tabpanel', { name: 'samples' });
    await expect(panel.getByText('Showing 1–100', { exact: true })).toBeVisible();
    const openMs = performance.now() - opened;
    await expect(panel.getByRole('row')).toHaveCount(101);
    await panel.getByLabel('WHERE Expression').fill('category = 42');
    await panel.getByLabel('ORDER BY Expression').fill('id DESC');
    const filtered = performance.now();
    await panel.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(panel.getByRole('cell', { name: 'row-1999942', exact: true })).toBeVisible();
    const filterMs = performance.now() - filtered;
    await expect(panel.getByRole('row')).toHaveCount(101);
    console.log(
      `Browser scale: first 100 rows ${openMs.toFixed(1)} ms, filtered 100 rows ${filterMs.toFixed(1)} ms`,
    );
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
