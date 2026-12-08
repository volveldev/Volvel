import {
  createTestMssql,
  createTestMysql,
  type TestSourceDatabase,
} from "../packages/db/src/testing-sources.ts";
import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A MySQL source and a SQL Server source, each made in the console, connected with the one form
 * that binds a source (#598), tested, and its table read read-only. The databases are throwaway
 * ones on the servers CI starts for this group (`E2E_MYSQL_URL`, `E2E_MSSQL_URL`); both servers
 * sign their own certificates, so the certificate is not checked.
 */

const stamp = Date.now().toString(36);

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const call = (page: Page, method: string, path: string, body?: unknown): Promise<any> =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/v1${path}`, {
        method: method as string,
        headers: body ? { "content-type": "application/json" } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : null;
    },
    [method, path, body] as const,
  );

let page: Page;
let W: string;
let link: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `engines-${stamp}`,
    name: "Engines",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
});

test.afterAll(async () => {
  await page?.context().close();
});

/** Declares a data source of `connector` in the console's editor, and deploys it. */
async function declare(path: string, connector: "mysql" | "sqlserver", title: string) {
  await page.goto(`${link}/resources/new/data_source`);
  await page.getByLabel("Path").fill(path);
  await page.getByLabel("What kind of database it is").selectOption(connector);
  // The editor says what the chosen one is, and that Volvel only reads it.
  await expect(
    page.getByText(`Volvel reads ${title} sources and does not write to them.`),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^(Save|Create)/ })
    .first()
    .click();
  await expect(page.getByText(/Saved|Draft/).first()).toBeVisible();
  await call(page, "POST", `${W}/changes/deploy`, { paths: [path] });
}

/** Opens a source's Connect from Data sources, with its kind's fields and its read-only line. */
async function openConnect(path: string, title: string) {
  await page.goto(`${link}/sources`);
  await page.getByRole("button", { name: `Connect ${path}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(`Volvel reads ${title} sources and does not write to them.`),
  ).toBeVisible();
  return dialog;
}

/** Tests the source from its row, then opens its table: its rows are shown, not changed. */
async function testAndRead(path: string, table: string, row: string) {
  const line = page.getByRole("row").filter({ hasText: path });
  await line.getByRole("button", { name: /^Test/ }).click();
  await expect(page.getByText(`${path}: reached.`)).toBeVisible({ timeout: 30_000 });
  await page.goto(`${link}/sources/${path}?item=${table}`);
  await expect(page.getByText(row).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/does not write to them/).first()).toBeVisible();
}

test("a MySQL source is declared, connected with MySQL's fields, tested and read, read-only (#598) @sources", async () => {
  test.setTimeout(180_000);
  test.skip(!process.env.E2E_MYSQL_URL, "Set E2E_MYSQL_URL to a MySQL 8.4 to read.");
  process.env.TEST_MYSQL_URL = process.env.E2E_MYSQL_URL;
  let db: TestSourceDatabase | undefined;
  try {
    db = await createTestMysql();
    await db.query(
      "CREATE TABLE stock (id INT PRIMARY KEY, item VARCHAR(80) NOT NULL, on_hand INT)",
    );
    await db.query("INSERT INTO stock VALUES (1, 'Bandage roll', 40), (2, 'Ear cleaner', 12)");
    const path = `supplier-${stamp}`;
    await declare(path, "mysql", "MySQL");
    const dialog = await openConnect(path, "MySQL");
    // A MySQL database is its own schema, and it is never plain.
    await expect(dialog.getByLabel("Schema")).toHaveCount(0);
    await expect(dialog.getByLabel("Port")).toHaveAttribute("placeholder", "3306");
    await dialog.getByLabel("Host").fill(db.host);
    await dialog.getByLabel("Port").fill(String(db.port));
    await dialog.getByLabel("Database").fill(db.database);
    await dialog.getByLabel("User").fill(db.readUser);
    await dialog.getByLabel("Password").fill(db.readPassword);
    await dialog.getByLabel("Check the server's certificate").selectOption("encrypt");
    await page
      .getByRole("button", { name: `Connect ${path}` })
      .last()
      .click();
    await expect(page.getByText(`${path} was connected.`)).toBeVisible();
    await testAndRead(path, "stock", "Bandage roll");
  } finally {
    await db?.drop();
  }
});

test("a SQL Server source is connected with a SQL login, its sign-in chosen, tested and read, read-only (#598) @sources", async () => {
  test.setTimeout(180_000);
  test.skip(!process.env.E2E_MSSQL_URL, "Set E2E_MSSQL_URL to a SQL Server 2022 to read.");
  process.env.TEST_MSSQL_URL = process.env.E2E_MSSQL_URL;
  let db: TestSourceDatabase | undefined;
  try {
    db = await createTestMssql();
    await db.query(
      "CREATE TABLE dbo.invoice (id int PRIMARY KEY, owner nvarchar(80) NOT NULL, total decimal(10,2)); INSERT INTO dbo.invoice VALUES (1, N'Avery Hale', 120.50);",
    );
    const path = `ledger-${stamp}`;
    await declare(path, "sqlserver", "SQL Server");
    const dialog = await openConnect(path, "SQL Server");
    const signIn = dialog.getByLabel("Sign in with");
    // The worker's Azure identity is offered only to a source only workers reach.
    await expect(signIn.locator("option[value=azure-identity]")).toHaveCount(0);
    await signIn.selectOption("entra-secret");
    await expect(dialog.getByLabel("Client secret")).toBeVisible();
    await expect(dialog.getByLabel("SQL login")).toHaveCount(0);
    await signIn.selectOption("sql-login");
    await dialog.getByLabel("Host").fill(db.host);
    await dialog.getByLabel("Port").fill(String(db.port));
    await dialog.getByLabel("Database").fill(db.database);
    await dialog.getByLabel("SQL login").fill(db.readUser);
    await dialog.getByLabel("Password").fill(db.readPassword);
    await dialog.getByLabel("Check the server's certificate").selectOption("encrypt");
    await page
      .getByRole("button", { name: `Connect ${path}` })
      .last()
      .click();
    await expect(page.getByText(`${path} was connected.`)).toBeVisible();
    await testAndRead(path, "invoice", "Avery Hale");
  } finally {
    await db?.drop();
  }
});
