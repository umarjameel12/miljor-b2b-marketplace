'use strict';

// =============================================================================
// Safe Local Sourcing Sandbox Launcher
// Starts the backend strictly against isolated 'miljor_b6_isolated_sandbox_db'.
// Never modifies backend/.env, never creates/migrates/falls back to miljor_db.
// =============================================================================

const path = require('node:path');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');

const backendRoot = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(backendRoot, '.env') });

const ALLOWED_SANDBOX_DBS = ['miljor_b6_isolated_sandbox_db', 'miljor_local_dev_db'];
const dbArg = process.argv.find((a) => a.startsWith('--db='));
const REQUIRED_SANDBOX_DB = dbArg ? dbArg.slice(5) : (process.env.MILJOR_SANDBOX_TARGET || 'miljor_b6_isolated_sandbox_db');
if (!ALLOWED_SANDBOX_DBS.includes(REQUIRED_SANDBOX_DB)) {
  console.error(`[SOURCING_SANDBOX] Refusing non-allowlisted database target '${REQUIRED_SANDBOX_DB}'.`);
  process.exit(1);
}
const REQUIRED_TABLES = [
  'flash_purchase_holds',
  'supplier_inventory_allocations',
  'procurement_awards',
  'procurement_award_orders',
  'procurement_award_lines',
];

async function verifyIsolatedSandboxDb() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: REQUIRED_SANDBOX_DB,
  });

  try {
    const [[identity]] = await connection.query('SELECT DATABASE() AS db_name');
    if (!identity || identity.db_name !== REQUIRED_SANDBOX_DB) {
      throw new Error(
        `SANDBOX_DB_IDENTITY_MISMATCH: expected '${REQUIRED_SANDBOX_DB}', got '${identity?.db_name || 'null'}'. Aborting.`
      );
    }

    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)`,
      [REQUIRED_TABLES]
    );
    if (tables.length !== REQUIRED_TABLES.length) {
      const found = new Set(tables.map((t) => t.TABLE_NAME));
      const missing = REQUIRED_TABLES.filter((t) => !found.has(t));
      throw new Error(
        `SANDBOX_SCHEMA_INCOMPLETE: missing required tables [${missing.join(', ')}] in '${REQUIRED_SANDBOX_DB}'.`
      );
    }

    console.log(`[SOURCING_SANDBOX] Verified isolated database: ${identity.db_name}`);
  } finally {
    await connection.end();
  }
}

async function main() {
  await verifyIsolatedSandboxDb();

  const sandboxEnv = {
    ...process.env,
    NODE_ENV: 'sandbox',
    SANDBOX_DB_NAME: REQUIRED_SANDBOX_DB,
    SAFEPAY_ENV: 'sandbox',
    ALLOW_EXTERNAL_MONEY_MOVEMENT: 'false',
  };

  console.log(
    `[SOURCING_SANDBOX] Starting backend (NODE_ENV=${sandboxEnv.NODE_ENV}, DB=${sandboxEnv.SANDBOX_DB_NAME}, SAFEPAY_ENV=${sandboxEnv.SAFEPAY_ENV}, EXTERNAL_PAYOUT=${sandboxEnv.ALLOW_EXTERNAL_MONEY_MOVEMENT})`
  );

  const child = spawn(process.execPath, [path.join(backendRoot, 'server.js')], {
    cwd: backendRoot,
    env: sandboxEnv,
    stdio: 'inherit',
  });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      child.kill(signal);
    }
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('[SOURCING_SANDBOX] Startup aborted:', err.message);
  process.exit(1);
});
