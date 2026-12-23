/**
 * Persistent, versioned consent records for online channels that require an
 * explicit user agreement (currently: Splice).
 *
 * Stored in `<userData>/channel-agreements.json`. Every entry records the
 * agreement version the user accepted; if the current version differs the
 * channel is locked again until the user re-accepts. The main process is the
 * source of truth — IPC handlers check it before any network request.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { CHANNEL_AGREEMENTS, type OnlineChannelId } from '../../../shared/constants/onlineChannels';

interface AgreementRecord {
  version: string;
  acceptedAt: string;
}

type AgreementFile = Record<string, AgreementRecord>;

const require = createRequire(import.meta.url);
let overrideFilePath: string | null = null;

/** Test seam: point storage at a temp file (pass null to reset). */
export function setAgreementFileForTests(filePath: string | null): void {
  overrideFilePath = filePath;
}

function getAgreementFilePath(): string {
  if (overrideFilePath) return overrideFilePath;
  // Imported lazily so this module can be unit-tested outside Electron.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'channel-agreements.json');
}

function readFile(): AgreementFile {
  try {
    const raw = fs.readFileSync(getAgreementFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeFile(data: AgreementFile): void {
  const filePath = getAgreementFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export interface ChannelAgreementStatus {
  channel: OnlineChannelId;
  accepted: boolean;
  currentVersion: string;
  acceptedVersion: string | null;
  acceptedAt: string | null;
}

export function getChannelAgreementStatus(channel: OnlineChannelId): ChannelAgreementStatus {
  const agreement = CHANNEL_AGREEMENTS[channel];
  const record = readFile()[channel];
  const accepted = Boolean(record && record.version === agreement.version);
  return {
    channel,
    accepted,
    currentVersion: agreement.version,
    acceptedVersion: record?.version ?? null,
    acceptedAt: record?.acceptedAt ?? null,
  };
}

export function hasAcceptedChannelAgreement(channel: OnlineChannelId): boolean {
  return getChannelAgreementStatus(channel).accepted;
}

/** Record consent for the *current* agreement version. */
export function acceptChannelAgreement(channel: OnlineChannelId): ChannelAgreementStatus {
  const agreement = CHANNEL_AGREEMENTS[channel];
  const data = readFile();
  data[channel] = { version: agreement.version, acceptedAt: new Date().toISOString() };
  writeFile(data);
  return getChannelAgreementStatus(channel);
}

/** Withdraw consent (the channel is locked again immediately). */
export function revokeChannelAgreement(channel: OnlineChannelId): ChannelAgreementStatus {
  const data = readFile();
  if (channel in data) {
    delete data[channel];
    writeFile(data);
  }
  return getChannelAgreementStatus(channel);
}
