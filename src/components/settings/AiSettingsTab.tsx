import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import { feedback } from '../../utils/feedback';
import { useSettingsStore, type AiConfig } from '../../stores/settingsStore';
import { ipcClient } from '../../services/ipcClient';
import { LineIcon } from '../common/LineIcon';
import { classifyAiEndpointUrl } from '@shared/constants/aiEndpointPolicy';
import sInline from './AiSettingsTab.module.css';

interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  hint: string;
}

const PRESETS: ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI（ChatGPT）', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '官方 OpenAI 接口，需要可访问外网的网络环境' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'DeepSeek 官方 API，国内直连性价比高' },
  { id: 'moonshot', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: 'Moonshot AI 官方开放平台接口' },
  { id: 'qwen', label: '通义千问（阿里云）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '阿里云百炼 DashScope 兼容 OpenAI 接口' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: '智谱开放平台接口（glm-4-flash 可免费调用）' },
  { id: 'ollama', label: '本地 Ollama（免 Key）', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', hint: '连接你本机运行的 Ollama，数据不出本机，无需 API Key' },
  { id: 'custom', label: '自定义 OpenAI 兼容接口', baseUrl: '', model: '', hint: '支持任何 OpenAI 兼容的 /chat/completions 接口' },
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
        messages: [{ role: 'user', content: '请只回复两个字：正常' }],
        maxTokens: 20,
        temperature: 0,
        timeoutMs: 30000,
      });
      setTestResult({ ok: true, text: `连接成功 · 延迟 ${res.latencyMs}ms · 模型回复：${res.content.trim().slice(0, 30)}` });
      feedback.toast.success('AI 接口连接成功');
    } catch (err) {
      setTestResult({ ok: false, text: (err as Error).message || '连接失败' });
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
          AI 风格分析与智能选样
        </div>
        <div className={sInline.c5} data-ui={uiClassTokens([sInline], (sInline.c5))}>
          接入大模型后，告诉它你想做的音乐（例如「我想做个 afrobeat」「雨夜开车感觉的暗黑 synth」），它会分析曲风、BPM、调性搭配与配器结构，再从你的<strong>本地真实曲库</strong>里自动挑出能直接搭在一起的采样，支持一键试听和直接拖进 DAW。
          <div className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
            未配置 API Key 时也能正常使用内置的 22 种主流曲风知识库进行推荐。
          </div>
        </div>
      </div>

      {/* Preset selector */}
      <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
        <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>服务商预设</label>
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
                {p.label}
              </button>
            );
          })}
        </div>
        <div className={sInline.c10} data-ui={uiClassTokens([sInline], (sInline.c10))}>{activePreset.hint}</div>
      </div>

      {/* Base URL */}
      <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
        <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>接口地址（Base URL）</label>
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
            该地址属于内网或链路本地网段，出于安全考虑会被拒绝。请改用公网接口地址；本地模型请填 localhost / 127.0.0.1。
          </div>
        )}
        {endpointKind === 'loopback' && (
          <div data-ai-endpoint-note style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
            本机回环地址：只会连接这台电脑上运行的本地模型服务（如 Ollama），请求不会离开本机。
          </div>
        )}
      </div>

      {/* API Key & Model */}
      <div className={sInline.c12} data-ui={uiClassTokens([sInline], (sInline.c12))}>
        <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
          <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>API Key（本地 Ollama 可留空）</label>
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
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        <div className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>
          <label className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>模型名称（Model）</label>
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
            {testing ? '正在连接测试…' : '测试连接'}
          </button>
          <span className={sInline.c19} data-ui={uiClassTokens([sInline], (sInline.c19))}>所有更改即时自动保存</span>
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
        隐私与安全说明：API Key 使用系统级加密（Windows DPAPI / macOS 钥匙串 / Linux 密钥环）保存在本机，不会明文写入应用配置或导出文件，也不会上传到任何第三方服务器。分析请求由软件后端直接发送到你配置的接口地址（只发送你的风格描述与曲风需求，不上传你的音频文件或完整曲库）；接口地址不允许指向内网或链路本地网段。点击「测试连接」会向该接口发送一条极短的测试消息。
      </div>
    </div>
  );
};

export default AiSettingsTab;
