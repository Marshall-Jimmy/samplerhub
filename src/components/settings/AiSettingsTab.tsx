import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import { feedback } from '../../utils/feedback';
import { useSettingsStore, type AiConfig } from '../../stores/settingsStore';
import { ipcClient } from '../../services/ipcClient';
import { LineIcon } from '../common/LineIcon';
import { classifyAiEndpointUrl } from '@shared/constants/aiEndpointPolicy';
import { tr } from '../../i18n/uiLang';
import sInline from './AiSettingsTab.module.css';

interface ProviderPreset {
  id: string;
  label: string;
  labelEn: string;
  baseUrl: string;
  model: string;
  hint: string;
  hintEn: string;
}

const PRESETS: ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI（ChatGPT）', labelEn: 'OpenAI (ChatGPT)', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '官方 OpenAI 接口，需要可访问外网的网络环境', hintEn: 'Official OpenAI API; requires internet access' },
  { id: 'deepseek', label: 'DeepSeek', labelEn: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'DeepSeek 官方 API，国内直连性价比高', hintEn: 'Official DeepSeek API with direct connection in China' },
  { id: 'moonshot', label: 'Kimi（月之暗面）', labelEn: 'Kimi (Moonshot AI)', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: 'Moonshot AI 官方开放平台接口', hintEn: 'Official Moonshot AI platform API' },
  { id: 'qwen', label: '通义千问（阿里云）', labelEn: 'Qwen (Alibaba Cloud)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '阿里云百炼 DashScope 兼容 OpenAI 接口', hintEn: 'Alibaba Cloud DashScope OpenAI-compatible API' },
  { id: 'zhipu', label: '智谱 GLM', labelEn: 'Zhipu GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: '智谱开放平台接口（glm-4-flash 可免费调用）', hintEn: 'Zhipu AI platform API (glm-4-flash has a free tier)' },
  { id: 'ollama', label: '本地 Ollama（免 Key）', labelEn: 'Local Ollama (no key)', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', hint: '连接你本机运行的 Ollama，数据不出本机，无需 API Key', hintEn: 'Connect to Ollama running locally — no API key, data stays on your machine' },
  { id: 'custom', label: '自定义 OpenAI 兼容接口', labelEn: 'Custom OpenAI-compatible API', baseUrl: '', model: '', hint: '支持任何 OpenAI 兼容的 /chat/completions 接口', hintEn: 'Supports any OpenAI-compatible /chat/completions endpoint' },
];

export const AiSettingsTab: React.FC = () => {
  const aiConfig = useSettingsStore(s => s.aiConfig);
  const setAiConfig = useSettingsStore(s => s.setAiConfig);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const activePreset = PRESETS.find(p => p.id === aiConfig.provider) || PRESETS[PRESETS.length - 1];
  // 内网 / 链路本地地址会被主进程请求层拒绝，这里提前提示
  const endpointKind = classifyAiEndpointUrl(aiConfig.baseUrl);

  const handlePresetChange = (id: string) => {
    const preset = PRESETS.find(p => p.id === id);
    if (!preset) return;
    setTestResult(null);
    if (preset.id === 'custom') {
      setAiConfig({ provider: 'custom' });
      return;
    }
    setAiConfig({ provider: preset.id, baseUrl: preset.baseUrl, model: preset.model });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await ipcClient.aiChatCompletion({
        baseUrl: aiConfig.baseUrl,
        apiKey: aiConfig.apiKey,
        model: aiConfig.model,
        messages: [{ role: 'user', content: tr('请只回复两个字：正常', 'Reply with only the word "OK"') }],
        maxTokens: 20,
        temperature: 0,
        timeoutMs: 30000,
      });
      setTestResult({ ok: true, text: tr('连接成功 · 延迟 {{latency}}ms · 模型回复：{{reply}}', 'Connected · latency {{latency}}ms · model replied: {{reply}}').replace('{{latency}}', String(res.latencyMs)).replace('{{reply}}', res.content.trim().slice(0, 30)) });
      feedback.toast.success(tr('AI 接口连接成功', 'AI endpoint connected'));
    } catch (err) {
      setTestResult({ ok: false, text: (err as Error).message || tr('连接失败', 'Connection failed') });
    } finally {
      setTesting(false);
    }
  };

  const updateField = (field: keyof AiConfig, value: string) => {
    setTestResult(null);
    setAiConfig({ [field]: value } as Partial<AiConfig>);
  };

  return (
    <div className={sInline.c1} data-ai-settings data-ui={uiClassTokens([sInline], (sInline.c1))}>
      {/* Intro card */}
      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
          <LineIcon name="sparkles" size={16} className={sInline.c4} />
          AI {tr('风格分析与智能选样', 'style analysis & smart sample picking')}
        </div>
        <div className={sInline.c5} data-ui={uiClassTokens([sInline], (sInline.c5))}>
          {tr('接入大模型后，告诉它你想做的音乐（例如「我想做个 afrobeat」「雨夜开车感觉的暗黑 synth」），它会分析曲风、BPM、调性搭配与配器结构，再从你的', 'Connect an LLM and describe the music you want to make (e.g. “an afrobeat track”, “dark synth for a night drive”). It analyzes genre, BPM, key and instrumentation, then picks compatible samples from your ')}
          <strong>{tr('本地真实曲库', 'real local library')}</strong>
          {tr('里自动挑出能直接搭在一起的采样，支持一键试听和直接拖进 DAW。', ' with one-click preview and direct drag into your DAW.')}
          <div className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
            {tr('未配置 API Key 时也能正常使用内置的 22 种主流曲风知识库进行推荐。', 'Without an API key, the built-in 20-genre knowledge base still provides recommendations.')}
          </div>
        </div>
      </div>

      {/* Preset selector */}
      <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
        <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>{tr('服务商预设', 'Provider presets')}</label>
        <div className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>
          {PRESETS.map(p => {
            const active = (aiConfig.provider === p.id) || (!PRESETS.some(x => x.id === aiConfig.provider) && p.id === 'custom');
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handlePresetChange(p.id)}
                className={`${sInline.p1} ai-preset-chip`} style={{ fontWeight: active ? 600 : 500, fontFamily: 'var(--font-sans)', background: active ? 'var(--brand-soft)' : 'rgba(120,120,128,0.09)', color: active ? 'var(--brand-primary)' : 'var(--text-secondary)', boxShadow: 'none' }}
               data-ui={uiClassTokens([sInline], (`${sInline.p1} ai-preset-chip`))}>
                {tr(p.label, p.labelEn)}
              </button>
            );
          })}
        </div>
        <div className={sInline.c10} data-ui={uiClassTokens([sInline], (sInline.c10))}>{tr(activePreset.hint, activePreset.hintEn)}</div>
      </div>

      {/* Base URL */}
      <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
        <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>{tr('接口地址（Base URL）', 'Base URL')}</label>
        <input
          type="text"
          value={aiConfig.baseUrl}
          onChange={(e) => updateField('baseUrl', e.target.value)}
          placeholder="https://api.openai.com/v1 或 http://localhost:11434/v1"
          aria-label="AI Base URL"
          className={`ant-input ${sInline.c11}`}
         data-ui={uiClassTokens([sInline], (`ant-input ${sInline.c11}`))}/>
        {endpointKind === 'private' && (
          <div data-ai-endpoint-warning style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: '#d70015' }}>
            {tr('该地址属于内网或链路本地网段，出于安全考虑会被拒绝。请改用公网接口地址；本地模型请填 localhost / 127.0.0.1。', 'This address is in a private or link-local range and is blocked for security. Use a public endpoint; for local models use localhost / 127.0.0.1.')}
          </div>
        )}
        {endpointKind === 'loopback' && (
          <div data-ai-endpoint-note style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
            {tr('本机回环地址：只会连接这台电脑上运行的本地模型服务（如 Ollama），请求不会离开本机。', 'Loopback address: connects only to local model services on this computer (such as Ollama); requests never leave your machine.')}
          </div>
        )}
      </div>

      {/* API Key & Model */}
      <div className={sInline.c12} data-ui={uiClassTokens([sInline], (sInline.c12))}>
        <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
          <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>{tr('API Key（本地 Ollama 可留空）', 'API Key (leave blank for local Ollama)')}</label>
          <div className={sInline.c13} data-ui={uiClassTokens([sInline], (sInline.c13))}>
            <input
              type={showKey ? 'text' : 'password'}
              value={aiConfig.apiKey}
              onChange={(e) => updateField('apiKey', e.target.value)}
              placeholder="sk-..."
              aria-label="AI API Key"
              className={`ant-input ${sInline.c14}`}
             data-ui={uiClassTokens([sInline], (`ant-input ${sInline.c14}`))}/>
            <button
              type="button"
              onClick={() => setShowKey(v => !v)}
              className={sInline.c15}
             data-ui={uiClassTokens([sInline], (sInline.c15))}>
              {showKey ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
            </button>
          </div>
        </div>

        <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
          <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>{tr('模型名称（Model）', 'Model name')}</label>
          <input
            type="text"
            value={aiConfig.model}
            onChange={(e) => updateField('model', e.target.value)}
            placeholder="gpt-4o-mini / deepseek-chat"
            aria-label="AI Model"
            className={`ant-input ${sInline.c16}`}
           data-ui={uiClassTokens([sInline], (`ant-input ${sInline.c16}`))}/>
        </div>
      </div>

      {/* Test connection row */}
      <div className={sInline.c17} data-ui={uiClassTokens([sInline], (sInline.c17))}>
        <div className={sInline.c18} data-ui={uiClassTokens([sInline], (sInline.c18))}>
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testing}
            data-ai-test-connection
            className={sInline.p2} style={{ cursor: testing ? 'default' : 'pointer', fontFamily: 'var(--font-sans)', opacity: testing ? 0.65 : 1 }}
           data-ui={uiClassTokens([sInline], (sInline.p2))}>
            {testing ? tr('正在连接测试…', 'Testing connection…') : tr('测试连接', 'Test connection')}
          </button>
          <span className={sInline.c19} data-ui={uiClassTokens([sInline], (sInline.c19))}>{tr('所有更改即时自动保存', 'All changes are saved automatically')}</span>
        </div>

        {testResult && (
          <div
            data-ai-test-result
            className={sInline.p3} style={{ background: testResult.ok ? 'rgba(48,209,88,0.11)' : 'rgba(255,69,58,0.1)', color: testResult.ok ? '#248a3d' : '#d70015' }}
           data-ui={uiClassTokens([sInline], (sInline.p3))}>
            {testResult.text}
          </div>
        )}
      </div>

      {/* Privacy note */}
      <div className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
        {tr('隐私与安全说明：API Key 使用系统级加密（Windows DPAPI / macOS 钥匙串 / Linux 密钥环）保存在本机，不会明文写入应用配置或导出文件，也不会上传到任何第三方服务器。分析请求由软件后端直接发送到你配置的接口地址（只发送你的风格描述与曲风需求，不上传你的音频文件或完整曲库）；接口地址不允许指向内网或链路本地网段。点击「测试连接」会向该接口发送一条极短的测试消息。', 'Privacy & security: your API key is stored locally with OS-level encryption (Windows DPAPI / macOS Keychain / Linux keyring), never written in plaintext to config or exports, and never uploaded to third-party servers. Analysis requests go directly from the app to your configured endpoint (only your style description and genre needs — never your audio files or full library); private and link-local endpoints are blocked. Clicking “Test connection” sends one very short test message to that endpoint.')}
      </div>
    </div>
  );
};

export default AiSettingsTab;
