import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { openDatabase, type Database } from "../apps/api/src/database";
import type { Context } from "../apps/api/src/context";
import { searchLocalCatalog } from "../apps/api/src/market/search";

const enabled = process.env.TAPEBELL_TEST_DB === "1";
let db: Database;

async function cleanup() {
  await db
    .prepare(
      "DELETE FROM market_instrument_catalog WHERE symbol LIKE 'QZ%' OR symbol LIKE 'QREC%'",
    )
    .run();
}

before(async () => {
  if (!enabled) return;
  db = await openDatabase();
  await cleanup();
  for (let index = 0; index < 620; index += 1) {
    const symbol = `QZ${String(index).padStart(4, "0")}`;
    await db
      .prepare(
        "INSERT INTO market_instrument_catalog(symbol, exchange, exchange_code, name, currency, asset_class, quote_type, provider, provider_symbol, source, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        symbol,
        "TEST",
        "TST",
        index === 0 ? "Old Fuzzing Corp" : `Catalog Company ${index}`,
        "USD",
        "EQUITY",
        "EQUITY",
        "yfinance",
        symbol,
        "search",
        index === 0 ? 1 : 1000 + index,
      )
      .run();
  }
  for (let index = 0; index < 20; index += 1) {
    const symbol = `QREC${String(index).padStart(2, "0")}`;
    await db
      .prepare(
        "INSERT INTO market_instrument_catalog(symbol, exchange, exchange_code, name, currency, asset_class, quote_type, provider, provider_symbol, source, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        symbol,
        "TEST",
        "TST",
        `Recent Company ${index}`,
        "USD",
        "EQUITY",
        "EQUITY",
        "yfinance",
        symbol,
        "search",
        9_000_000 + index,
      )
      .run();
  }
});

after(async () => {
  if (!enabled) return;
  await cleanup();
  await db.close();
});

function makeContext(): Context {
  const url = new URL("http://127.0.0.1:8080/api/market/search?q=qz");
  return {
    request: new Request(url),
    url,
    owner: "tester",
    db,
    env: {},
  } as Context;
}

test(
  "local catalog fuzzy search covers older instruments beyond the newest 500",
  { skip: !enabled },
  async () => {
    const ctx = makeContext();
    const typo = await searchLocalCatalog(ctx, "QZ000X", 10);
    assert.ok(typo.catalogSize >= 640);
    assert.equal(typo.entries[0]?.symbol, "QZ0000");
    assert.equal(typo.entries[0]?.source, "local");
    const company = await searchLocalCatalog(ctx, "Old Fuzzing", 10);
    assert.equal(company.entries[0]?.symbol, "QZ0000");
    const typoCompany = await searchLocalCatalog(ctx, "Fuzing", 10);
    assert.equal(typoCompany.entries[0]?.symbol, "QZ0000");
    const recent = await searchLocalCatalog(ctx, "QREC19", 10);
    assert.equal(recent.entries[0]?.symbol, "QREC19");
  },
);
