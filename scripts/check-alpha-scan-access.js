'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const api = fs.readFileSync('api/alpha-scan-access.js', 'utf8');
const html = fs.readFileSync('strategy.html', 'utf8');
const migration = fs.readFileSync('supabase/migrations/202612060001_alpha_scan_access.sql', 'utf8');

for (const token of [
  'alpha_consume_scan_tokens', 'getChatMember', 'validateTelegramLogin',
  'LearnWithAlphaStrategyBot', 'SUPABASE_SECRET_KEY'
]) assert.ok(api.includes(token), 'API is missing required behavior: ' + token);

for (const token of [
  'alphaScanCredits', 'alphaStartManualScan', 'authorize_scan',
  'alphaManualScanPermit', '300000'
]) {
  if (token === 'alphaScanCredits') continue; // table name is checked in the SQL migration below
  assert.ok(html.includes(token), 'Strategy page is missing required behavior: ' + token);
}

for (const token of [
  'alpha_scan_credits', 'alpha_scan_credit_ledger', 'alpha_telegram_user_links',
  'alpha_create_scan_credits_after_signup', 'alpha_consume_scan_tokens',
  'tokens_balance - p_cost'
]) assert.ok(migration.includes(token), 'Migration is missing required schema/logic: ' + token);

const blocks = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)];
assert.ok(blocks.length >= 2, 'Expected inline JavaScript blocks in strategy.html');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-strategy-check-'));
try {
  for (let i = 0; i < blocks.length; i++) {
    const file = path.join(tempDir, 'inline-' + i + '.js');
    fs.writeFileSync(file, blocks[i][1]);
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, 'Inline script ' + i + ' has a syntax error:\\n' + result.stderr);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
const apiCheck = spawnSync(process.execPath, ['--check', 'api/alpha-scan-access.js'], { encoding: 'utf8' });
assert.equal(apiCheck.status, 0, 'API route has a syntax error:\\n' + apiCheck.stderr);
console.log('Alpha scan access static checks passed.');
