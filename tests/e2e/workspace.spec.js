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
      '/vendor/fontawesome/css/fontawesome.min.css',
      '/vendor/fontawesome/css/solid.min.css',
      '/vendor/fontawesome/webfonts/fa-solid-900.woff2',
    ]) {
      expect((await page.request.get(origin + path)).ok()).toBe(true);
    }
    await expect(page.getByLabel('Username')).toHaveCSS('height', '32px');
    await expect(page.getByLabel('Username')).toHaveCSS('border-radius', '2px');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill(config.AUTH_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('browser.duckdb')).toBeVisible();
    await page.getByRole('button', { name: '+ Schema' }).click();
    await page.getByLabel('Schema name').fill('sales space');
    await expect(page.getByText('CREATE SCHEMA "sales space"')).toBeVisible();
    await page.getByRole('button', { name: 'Create schema' }).click();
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
    await page.getByLabel('WHERE expression').fill('id > 1');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('cell', { name: '["a"]', exact: true })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '["b"]', exact: true })).toBeVisible();
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-workspace.png') });
    await page.getByRole('button', { name: 'Visual filters', exact: true }).click();
    const visual = page.getByRole('dialog', { name: 'Visual filters' });
    await visual.getByRole('button', { name: 'Add condition' }).click();
    await visual.getByLabel('Column').selectOption('id');
    await visual.getByLabel('Value').fill('2');
    await visual.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByRole('cell', { name: '["b"]', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '["b"]', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Inspect tags' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Inspect tags' })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await page.getByRole('tab', { name: 'Query 1' }).click();
    await expect(page.getByText('Statement 3', { exact: false })).toBeVisible();
    await page.getByRole('tab', { name: 'products' }).click();
    await expect(page.getByLabel('WHERE expression')).toHaveValue('id > 1');

    const splitter = page.getByRole('separator', { name: 'Explorer width' });
    await splitter.focus();
    await splitter.press('ArrowRight');
    await expect(splitter).toHaveAttribute('aria-valuenow', '245');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    expect((await settings.boundingBox()).y).toBe(10);
    await page.getByLabel('Theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await settings.getByRole('button', { name: 'Close dialog' }).click();
    await expect(settings).not.toBeVisible();
    await expect(page.getByRole('button', { name: '+ SQL Query' })).toHaveCSS('height', '32px');
    await expect(page.getByRole('button', { name: '+ SQL Query' })).toHaveCSS('border-radius', '2px');
    await expect(page.getByLabel('Schema', { exact: true })).toHaveCSS('height', '32px');
    await expect(page.getByLabel('Schema', { exact: true })).toHaveCSS('border-radius', '2px');

    await page.getByRole('button', { name: 'Create table', exact: true }).click();
    const designer = page.getByRole('dialog', { name: 'Create table' });
    const firstColumn = designer.getByRole('group', { name: 'Column 1' });
    const nameBox = await firstColumn.getByLabel('Column name').boundingBox();
    const modalBox = await designer.boundingBox();
    expect(modalBox.width).toBeGreaterThan(1230);
    expect(modalBox.y).toBe(10);
    const tableNameBox = await designer.getByLabel('Table name').boundingBox();
    const ifNotExistsBox = await designer.getByLabel('If not exists').boundingBox();
    expect(
      Math.abs(tableNameBox.y + tableNameBox.height / 2 - ifNotExistsBox.y - ifNotExistsBox.height / 2),
    ).toBeLessThan(2);
    for (const [scope, label] of [
      [designer, 'Table name'],
      [firstColumn, 'Column name'],
      [firstColumn, 'Data type'],
    ]) {
      const labelBox = await scope.getByText(label, { exact: true }).boundingBox();
      const inputBox = await scope.getByLabel(label, { exact: true }).boundingBox();
      expect(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y)).toBeLessThan(2);
    }
    for (const control of [
      firstColumn.getByLabel('Data type'),
      firstColumn.getByLabel('Nullable'),
      firstColumn.getByLabel('Primary key'),
      firstColumn.getByLabel('Unique'),
      firstColumn.getByRole('button', { name: 'Default and generated expressions' }),
      firstColumn.getByRole('button', { name: 'Remove' }),
    ]) {
      const box = await control.boundingBox();
      expect(Math.abs(box.y + box.height / 2 - nameBox.y - nameBox.height / 2)).toBeLessThan(2);
    }
    const options = firstColumn.getByRole('group', { name: 'Column options' });
    expect((await options.boundingBox()).width).toBeLessThan(165);
    const columnActions = firstColumn.getByRole('group', { name: 'Column actions' });
    expect((await columnActions.boundingBox()).width).toBeLessThanOrEqual(140);
    for (const label of ['Move up', 'Move down', 'Duplicate', 'Remove']) {
      const button = columnActions.getByRole('button', { name: label });
      await expect(button).toHaveAttribute('title', label);
      await expect(button).toHaveCSS('width', '32px');
      await expect(button).toHaveCSS('height', '32px');
    }
    await expect(columnActions.getByRole('button', { name: 'Move up' })).toBeDisabled();
    await expect(columnActions.getByRole('button', { name: 'Move down' })).toBeDisabled();
    await expect(columnActions.getByRole('button', { name: 'Remove' })).toBeDisabled();
    const nullable = options.getByRole('button', { name: 'Nullable' });
    await expect(nullable).toHaveAttribute('aria-pressed', 'true');
    await nullable.click();
    await expect(nullable).toHaveAttribute('aria-pressed', 'false');
    await nullable.click();
    const unique = options.getByRole('button', { name: 'Unique' });
    await unique.click();
    await expect(unique).toHaveAttribute('aria-pressed', 'true');
    await unique.click();
    const expressions = options.getByRole('button', { name: 'Default and generated expressions' });
    await expressions.click();
    await expect(expressions).toHaveAttribute('aria-expanded', 'true');
    await expect(firstColumn.getByLabel('Default expression')).toBeVisible();
    await expect(firstColumn.getByLabel('Generated expression', { exact: true })).toBeVisible();
    await firstColumn.getByLabel('Default expression').fill('42');
    await expressions.click();
    await expect(expressions).toHaveAttribute('aria-expanded', 'false');
    await expect(expressions).toHaveAttribute('title', /configured/);
    await expect(firstColumn.getByLabel('Default expression')).not.toBeVisible();
    await page.setViewportSize({ width: 800, height: 820 });
    await expect(firstColumn.getByRole('button', { name: 'Remove' })).toBeInViewport();
    expect(await firstColumn.evaluate((column) => column.scrollWidth)).toBeLessThanOrEqual(
      await firstColumn.evaluate((column) => column.clientWidth),
    );
    await page.setViewportSize({ width: 800, height: 320 });
    const header = designer.locator('.dialog-header');
    const headerBox = await header.boundingBox();
    const closeBox = await header.getByRole('button', { name: 'Close dialog' }).boundingBox();
    expect(headerBox.x + headerBox.width - closeBox.x - closeBox.width).toBeLessThan(20);
    const scroll = await designer.locator('.dialog-body').evaluate((body) => {
      body.scrollTop = body.scrollHeight;
      return body.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    expect((await header.boundingBox()).y).toBe(headerBox.y);
    await page.setViewportSize({ width: 1280, height: 820 });
    await designer.getByLabel('Table name').fill('shipments');
    await firstColumn.getByRole('button', { name: 'Primary key' }).click();
    await expect(firstColumn.getByRole('button', { name: 'Primary key' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await designer.getByRole('button', { name: 'Add column' }).click();
    const secondColumn = designer.getByRole('group', { name: 'Column 2' });
    await secondColumn.getByLabel('Column name').fill('dimensions');
    await secondColumn.getByLabel('Data type').selectOption('array');
    await secondColumn.getByLabel('Array length').fill('2');
    await secondColumn.getByLabel('Element type', { exact: true }).selectOption('INTEGER');
    for (const label of ['Array length', 'Element type']) {
      const labelBox = await secondColumn.getByText(label, { exact: true }).boundingBox();
      const inputBox = await secondColumn.getByLabel(label, { exact: true }).boundingBox();
      expect(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y)).toBeLessThan(2);
    }
    const arrayNameBox = await secondColumn.getByLabel('Column name').boundingBox();
    for (const control of [
      secondColumn.getByLabel('Array length'),
      secondColumn.getByLabel('Element type', { exact: true }),
      secondColumn.getByRole('button', { name: 'Remove' }),
    ]) {
      const box = await control.boundingBox();
      expect(Math.abs(box.y - arrayNameBox.y)).toBeLessThan(2);
    }
    expect((await secondColumn.getByLabel('Array length').boundingBox()).width).toBeLessThan(100);
    await secondColumn.getByRole('button', { name: 'Duplicate' }).click();
    const thirdColumn = designer.getByRole('group', { name: 'Column 3' });
    await expect(thirdColumn.getByLabel('Array length')).toHaveValue('2');
    await expect(thirdColumn.getByLabel('Element type', { exact: true })).toHaveValue('INTEGER');
    await thirdColumn.getByLabel('Column name').fill('temporary');
    await thirdColumn.getByRole('button', { name: 'Move up' }).click();
    await expect(secondColumn.getByLabel('Column name')).toHaveValue('temporary');
    await secondColumn.getByRole('button', { name: 'Move down' }).click();
    await expect(thirdColumn.getByLabel('Column name')).toHaveValue('temporary');
    await thirdColumn.getByRole('button', { name: 'Remove' }).click();
    await expect(thirdColumn).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 820 });
    expect(await secondColumn.evaluate((column) => column.scrollWidth)).toBeLessThanOrEqual(
      await secondColumn.evaluate((column) => column.clientWidth),
    );
    await page.setViewportSize({ width: 1280, height: 820 });
    if (process.env.STUDIO_CAPTURE === 'true')
      await page.screenshot({ path: testInfo.outputPath('table-designer.png') });
    await designer.getByRole('button', { name: 'Preview SQL' }).click();
    await expect(designer.getByText(/"dimensions" INTEGER\[2\]/)).toBeVisible();
    await expect(designer.locator('.preview')).toContainText(/DEFAULT\s*\(42\s*\)/);
    await designer.getByRole('button', { name: 'Create table', exact: true }).click();
    await page.getByRole('button', { name: 'shipments', exact: true }).click();
    await page.getByRole('button', { name: '+ Insert' }).click();
    const editor = page.getByRole('dialog', { name: 'Insert record' });
    const id = editor.getByRole('group', { name: 'id', exact: true });
    await id.getByLabel('NULL', { exact: true }).uncheck();
    await id.getByRole('textbox', { name: 'id', exact: true }).fill('9007199254740999');
    const dimensions = editor.getByRole('group', { name: 'dimensions', exact: true });
    await dimensions.getByLabel('NULL', { exact: true }).first().uncheck();
    const nullControls = dimensions.getByLabel('NULL', { exact: true });
    await nullControls.nth(1).uncheck();
    await dimensions.getByRole('textbox', { name: 'Element 1' }).fill('10');
    await nullControls.nth(2).uncheck();
    await dimensions.getByRole('textbox', { name: 'Element 2' }).fill('20');
    await editor.getByRole('button', { name: 'Save record' }).click();
    await expect(page.getByRole('cell', { name: '9007199254740999', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '[10,20]', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Alter table', exact: true }).click();
    const alter = page.getByRole('dialog', { name: 'Alter table' });
    await alter.getByLabel('Operation').selectOption('addColumn');
    await alter.getByLabel('New name').fill('note');
    await alter.getByRole('button', { name: 'Preview SQL' }).click();
    await expect(alter.getByText(/ADD COLUMN "note" VARCHAR/)).toBeVisible();
    await alter.getByRole('button', { name: 'Apply change' }).click();
    await expect(page.getByRole('cell', { name: 'note', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const importTab = page.getByRole('tabpanel', { name: 'Import' });
    await importTab.getByLabel('Source file').setInputFiles({
      name: 'incoming.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('id,name\n1,one\n2,two\n'),
    });
    await importTab.getByRole('button', { name: 'Upload and preview' }).click();
    await expect(importTab.getByRole('cell', { name: 'two', exact: true })).toBeVisible();
    await importTab.getByRole('button', { name: 'Import rows', exact: true }).click();
    await expect(importTab.getByText('Imported 2 rows', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'incoming', exact: true }).click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exporter = page.getByRole('dialog', { name: 'Export table' });
    await exporter.getByRole('button', { name: 'Export', exact: true }).click();
    const file = page.waitForEvent('download');
    await exporter.getByRole('link', { name: 'Download incoming.csv' }).click();
    expect((await file).suggestedFilename()).toBe('incoming.csv');
    await exporter.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
    await page.getByRole('button', { name: 'Administration', exact: true }).click();
    await page.getByRole('button', { name: 'Backups', exact: true }).click();
    await page.getByRole('button', { name: 'Create backup', exact: true }).click();
    await expect(page.getByText('Backup created and verified', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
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
    await page.getByRole('button', { name: 'Sign in' }).click();
    const table = page.getByRole('button', { name: 'samples', exact: true });
    await expect(table).toBeVisible();
    const opened = performance.now();
    await table.click();
    const panel = page.getByRole('tabpanel', { name: 'samples' });
    await expect(panel.getByText('Showing 1–100', { exact: true })).toBeVisible();
    const openMs = performance.now() - opened;
    await expect(panel.getByRole('row')).toHaveCount(101);
    await panel.getByLabel('WHERE expression').fill('category = 42');
    await panel.getByLabel('ORDER BY expression').fill('id DESC');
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
