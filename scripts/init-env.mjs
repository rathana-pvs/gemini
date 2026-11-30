// Creates a .env with freshly generated secrets (does nothing if .env exists).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

if (existsSync('.env')) {
  console.log('.env already exists — leaving it alone.');
  process.exit(0);
}
const tpl = readFileSync('.env.example', 'utf8')
  .replace(/^MASTER_KEY=.*$/m, `MASTER_KEY=${randomBytes(32).toString('base64url')}`)
  .replace(/^ADMIN_TOKEN=.*$/m, `ADMIN_TOKEN=${randomBytes(24).toString('base64url')}`);
writeFileSync('.env', tpl, { mode: 0o600 });
console.log('Created .env with a new MASTER_KEY and ADMIN_TOKEN.');
console.log('Keep MASTER_KEY safe: without it the stored Gemini keys cannot be decrypted.');
