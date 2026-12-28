export interface ModManifestLike {
  id: string;
  name?: string;
  version?: string;
  author?: string;
  description?: string;
  apiVersion?: string;
  minAppVersion?: string;
  homepage?: string;
  permissions: string[];
  entry?: unknown;
  hooks?: unknown;
}

export interface ModCapabilityPayload {
  modId: string;
  capabilityToken?: string;
}

export interface ModInstallPayload {
  manifest?: Partial<ModManifestLike> & { id?: string };
  rendererCode?: string;
  mainCode?: string | null;
  styles?: string | null;
  enabled?: boolean;
}

export interface ModIdPayload {
  id: string;
}

export interface ModSetEnabledPayload {
  id: string;
  enabled: boolean;
}

export interface ModRpcInvokePayload extends ModCapabilityPayload {
  channel: string;
  args?: unknown[];
}

export interface ModInvokeAppPayload extends ModCapabilityPayload {
  channel: string;
  args?: unknown[];
}

export interface ModDbQueryPayload extends ModCapabilityPayload {
  sql: string;
  params?: unknown[];
}

export interface ModDbInsertPayload extends ModCapabilityPayload {
  table: string;
  data: Record<string, unknown>;
}

export interface ModFsReadPayload extends ModCapabilityPayload {
  path: string;
}

export interface ModFsWritePayload extends ModCapabilityPayload {
  path: string;
  content: string;
}

export interface ModFsListPayload extends ModCapabilityPayload {
  path?: string;
}

export interface ModHttpPayload extends ModCapabilityPayload {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  params?: Record<string, unknown>;
  timeout?: number;
  responseType?: 'json' | 'text' | 'arraybuffer';
}

export interface ModKvPayload extends ModCapabilityPayload {
  key: string;
  value?: unknown;
}

export interface ModPackageInfo {
  manifest: ModManifestLike;
  enabled: boolean;
  code: string;
  styles: string;
  mainCode?: string;
}
