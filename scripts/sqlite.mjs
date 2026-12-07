import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function openDatabase(filename) {
  const connection = new DatabaseSync(filename);
  connection.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  connection.exec("BEGIN IMMEDIATE");
  try {
    const version = connection.prepare("PRAGMA user_version").get().user_version;
    if (version === 0) {
      connection.exec(readFileSync(new URL("../server/001_initial.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 1");
    }
    if (version < 2) {
      connection.exec(readFileSync(new URL("../server/002_session.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 2");
    }
    if (version < 3) {
      connection.exec(readFileSync(new URL("../server/003_account.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 3");
    }
    if (version < 4) {
      connection.exec(readFileSync(new URL("../server/004_voucher_lock.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 4");
    }
    if (version < 5) {
      connection.exec(readFileSync(new URL("../server/005_supplier.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 5");
    }
    if (version < 6) {
      connection.exec(readFileSync(new URL("../server/006_admin.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 6");
    }
    if (version < 7) {
      connection.exec(readFileSync(new URL("../server/007_supplier_permissions.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 7");
    }
    if (version < 8) {
      connection.exec(readFileSync(new URL("../server/008_settlement.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 8");
    }
    if (version < 9) {
      connection.exec(readFileSync(new URL("../server/009_voucher_admin.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 9");
    }
    if (version < 10) {
      connection.exec(readFileSync(new URL("../server/010_profit.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 10");
    }
    if (version < 11) {
      connection.exec(readFileSync(new URL("../server/011_currency.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 11");
    }
    if (version < 12) {
      connection.exec(readFileSync(new URL("../server/012_customer_confirmation.sql", import.meta.url), "utf8"));
      connection.exec("PRAGMA user_version = 12");
    } else if (version !== 12) {
      throw new Error("数据库版本高于程序支持的版本");
    }
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    connection.close();
    throw error;
  }
  return {
    close: () => connection.close(),
    prepare(sql) {
      const statement = connection.prepare(sql);
      function bind(...args) {
        return {
          first: async () => statement.get(...args) ?? null,
          all: async () => ({ results: statement.all(...args) }),
          run: async () => ({ success: true, meta: statement.run(...args) })
        };
      }
      return { bind, ...bind() };
    }
  };
}
