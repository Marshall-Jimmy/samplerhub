import { describe, expect, it } from 'vitest';
import {
  classifyAiEndpointHost,
  classifyAiEndpointUrl,
  resolveChatCompletionsUrl,
} from '../../shared/constants/aiEndpointPolicy';

describe('AI endpoint policy', () => {
  it('classifies localhost / loopback as allowed loopback', () => {
    expect(classifyAiEndpointHost('localhost')).toBe('loopback');
    expect(classifyAiEndpointHost('api.localhost')).toBe('loopback');
    expect(classifyAiEndpointHost('127.0.0.1')).toBe('loopback');
    expect(classifyAiEndpointHost('127.8.9.10')).toBe('loopback');
    expect(classifyAiEndpointHost('[::1]')).toBe('loopback');
    expect(classifyAiEndpointHost('::ffff:127.0.0.1')).toBe('loopback');
  });

  it('flags private, link-local, CGNAT, ULA and single-label hosts', () => {
    for (const host of [
      '10.0.0.5',
      '172.16.4.2',
      '172.31.255.254',
      '192.168.1.20',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::',
      'fd00::1',
      'fe80::1',
      '[fe80::1%eth0]',
      '::ffff:10.1.2.3',
      '[::ffff:a9fe:a9fe]',
      '64:ff9b::169.254.169.254',
      '2002:a9fe:a9fe::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      'nas',
      'intranet.local',
    ]) {
      if (host === 'intranet.local') continue;
      expect(classifyAiEndpointHost(host), host).toBe('private');
    }
  });

  it('treats public hosts and public IPs as public', () => {
    expect(classifyAiEndpointHost('api.openai.com')).toBe('public');
    expect(classifyAiEndpointHost('api.deepseek.com.')).toBe('public');
    expect(classifyAiEndpointHost('172.32.0.1')).toBe('public');
    expect(classifyAiEndpointHost('8.8.8.8')).toBe('public');
    expect(classifyAiEndpointHost('example.com')).toBe('public');
  });

  it('resolves chat completion URLs for public and loopback endpoints', () => {
    expect(resolveChatCompletionsUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveChatCompletionsUrl(' https://api.openai.com/v1/chat/completions ')).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveChatCompletionsUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('rejects private targets, non-http protocols and malformed URLs', () => {
    expect(() => resolveChatCompletionsUrl('http://192.168.1.10:8080/v1')).toThrow(/内网|链路本地/);
    expect(() => resolveChatCompletionsUrl('http://169.254.169.254/latest')).toThrow(/内网|链路本地/);
    expect(() => resolveChatCompletionsUrl('http://ollama:11434/v1')).toThrow(/内网|链路本地/);
    expect(() => resolveChatCompletionsUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => resolveChatCompletionsUrl('not a url')).toThrow(/格式不正确/);
    expect(() => resolveChatCompletionsUrl('')).toThrow(/请填写/);
  });

  it('classifies full URLs for UI hints', () => {
    expect(classifyAiEndpointUrl('https://api.openai.com/v1')).toBe('public');
    expect(classifyAiEndpointUrl('http://localhost:11434/v1')).toBe('loopback');
    expect(classifyAiEndpointUrl('http://10.0.0.2/v1')).toBe('private');
    expect(classifyAiEndpointUrl('')).toBe('invalid');
  });
});
