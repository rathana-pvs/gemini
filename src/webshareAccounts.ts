import type { Db } from './db.js';
import { sha256, type Vault } from './crypto.js';

export class WebshareAccounts {
  constructor(private readonly db: Db, private readonly vault: Vault) {}

  async list() {
    const rows = await this.db.query(
      'select id, label, key_last4, enabled from gkr_webshare_accounts order by id',
    );
    return rows.map((r) => ({ id: Number(r.id), label: r.label, last4: r.key_last4, enabled: r.enabled }));
  }

  async add(label: string, apiKey: string): Promise<number | null> {
    const rows = await this.db.query(
      `insert into gkr_webshare_accounts (label, key_enc, key_hash, key_last4)
       values ($1, $2, $3, $4) on conflict (key_hash) do nothing returning id`,
      [label, this.vault.encrypt(apiKey), sha256(apiKey), apiKey.slice(-4)],
    );
    return rows.length ? Number(rows[0].id) : null;
  }

  async update(id: number, patch: { label?: string; apiKey?: string; enabled?: boolean }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_webshare_accounts set label = coalesce($2, label),
       key_enc = coalesce($3, key_enc), key_hash = coalesce($4, key_hash),
       key_last4 = coalesce($5, key_last4), enabled = coalesce($6::boolean, enabled)
       where id = $1 returning id`,
      [id, patch.label ?? null, patch.apiKey ? this.vault.encrypt(patch.apiKey) : null,
        patch.apiKey ? sha256(patch.apiKey) : null, patch.apiKey?.slice(-4) ?? null, patch.enabled ?? null],
    );
    return rows.length > 0;
  }

  async keyForImport(id: number): Promise<string | null> {
    const [row] = await this.db.query('select key_enc from gkr_webshare_accounts where id = $1 and enabled', [id]);
    return row ? this.vault.decrypt(row.key_enc) : null;
  }

  async remove(id: number): Promise<boolean> {
    return (await this.db.query('delete from gkr_webshare_accounts where id = $1 returning id', [id])).length > 0;
  }
}
