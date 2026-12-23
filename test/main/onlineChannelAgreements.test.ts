// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acceptChannelAgreement,
  getChannelAgreementStatus,
  hasAcceptedChannelAgreement,
  revokeChannelAgreement,
  setAgreementFileForTests,
} from '../../electron/main/services/onlineChannelAgreements';
import { SPLICE_AGREEMENT } from '../../shared/constants/onlineChannels';

const tempDirs: string[] = [];
afterEach(() => {
  setAgreementFileForTests(null);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempAgreementFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-agreement-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'channel-agreements.json');
  setAgreementFileForTests(file);
  return file;
}

describe('online channel agreements', () => {
  it('ships a complete Splice agreement with versioned terms', () => {
    expect(SPLICE_AGREEMENT.channel).toBe('splice');
    expect(SPLICE_AGREEMENT.version).toMatch(/^\d{4}-\d{2}-\d{2}-v\d+$/);
    expect(SPLICE_AGREEMENT.sections.length).toBeGreaterThanOrEqual(5);
    expect(SPLICE_AGREEMENT.sections.every(sec => sec.heading.zh && sec.heading.en && sec.body.zh && sec.body.en)).toBe(true);
  });

  it('locks the channel until every user accepts, and persists consent', () => {
    const file = tempAgreementFile();
    expect(hasAcceptedChannelAgreement('splice')).toBe(false);

    const accepted = acceptChannelAgreement('splice');
    expect(accepted.accepted).toBe(true);
    expect(accepted.acceptedVersion).toBe(SPLICE_AGREEMENT.version);
    expect(accepted.acceptedAt).toBeTruthy();
    expect(fs.existsSync(file)).toBe(true);

    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.splice.version).toBe(SPLICE_AGREEMENT.version);
  });

  it('requires re-consent when the agreement version changes', () => {
    const file = tempAgreementFile();
    acceptChannelAgreement('splice');
    // Simulate a record stored under an older version of the terms
    fs.writeFileSync(file, JSON.stringify({ splice: { version: '2020-01-01-v1', acceptedAt: '2020-01-01T00:00:00.000Z' } }));
    const status = getChannelAgreementStatus('splice');
    expect(status.accepted).toBe(false);
    expect(status.acceptedVersion).toBe('2020-01-01-v1');
    expect(status.currentVersion).toBe(SPLICE_AGREEMENT.version);
    expect(hasAcceptedChannelAgreement('splice')).toBe(false);

    const reAccepted = acceptChannelAgreement('splice');
    expect(reAccepted.accepted).toBe(true);
    expect(reAccepted.acceptedVersion).toBe(SPLICE_AGREEMENT.version);
  });

  it('revoking consent locks the channel again immediately', () => {
    const file = tempAgreementFile();
    acceptChannelAgreement('splice');
    const revoked = revokeChannelAgreement('splice');
    expect(revoked.accepted).toBe(false);
    expect(revoked.acceptedVersion).toBeNull();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({});
  });

  it('treats missing or corrupt agreement files as not accepted', () => {
    const file = tempAgreementFile();
    fs.writeFileSync(file, '{broken json');
    expect(hasAcceptedChannelAgreement('splice')).toBe(false);
  });
});
