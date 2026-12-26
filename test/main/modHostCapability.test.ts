import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const src = fs.readFileSync(path.join(root, 'electron/main/services/modHost.ts'), 'utf8');

const DATA_HANDLERS = [
  'MOD_RPC_INVOKE', 'MOD_INVOKE_APP', 'MOD_DB_QUERY', 'MOD_DB_INSERT',
  'MOD_FS_READ', 'MOD_FS_WRITE', 'MOD_FS_LIST', 'MOD_HTTP',
  'MOD_KV_GET', 'MOD_KV_SET', 'MOD_KV_DELETE', 'MOD_KV_KEYS', 'MOD_KV_CLEAR',
];

describe('modHost capability token enforcement', () => {
  it('issues a random capability token on MOD_SET_ENABLED (enabled:true) and revokes on disable', () => {
    expect(src).toMatch(/crypto\.randomBytes\(24\)\.toString\('hex'\)/);
    expect(src).toMatch(/modCapabilityTokens\.set\(modId, token\)/);
    expect(src).toMatch(/mintCapabilityToken\(id\)/);
    expect(src).toMatch(/modCapabilityTokens\.delete\(modId\)/);
  });

  it('every mod:* data handler verifies the mod capability token', () => {
    for (const name of DATA_HANDLERS) {
      const start = src.indexOf(`ipcMain.handle(IPC_CHANNELS.${name},`);
      expect(start, `missing handler ${name}`).toBeGreaterThanOrEqual(0);
      const end = src.indexOf('\n  });', start);
      const block = src.slice(start, end);
      expect(block, `${name} 必须校验能力令牌`).toContain('requireCapability(payload, modId)');
    }
  });

  it('requireCapability rejects missing or mismatched tokens', () => {
    expect(src).toMatch(/typeof payload\?\.capabilityToken !== 'string' \|\| payload\.capabilityToken !== expected/);
  });
});
