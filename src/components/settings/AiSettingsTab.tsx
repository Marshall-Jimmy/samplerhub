import React, { useState } from 'react';
import { toast } from 'sonner';
import { useSettingsStore, type AiConfig } from '../../stores/settingsStore';
import { ipcClient } from '../../services/ipcClient';
import { LineIcon } from '../common/LineIcon';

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
      toast.success('AI 接口连接成功');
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
    <div style={{ padding: '4px 2px 12px', display: 'flex', flexDirection: 'column', gap: 13 }} data-ai-settings>
      {/* Intro card */}
      <div style={{
        padding: '11px 14px', borderRadius: 12, background: 'var(--brand-soft)',
        border: '0.5px solid rgba(0,122,255,0.16)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
          <LineIcon name="sparkles" size={16} style={{ color: 'var(--brand-primary)' }} />
          AI 风格分析与智能选样
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          接入大模型后，告诉它你想做的音乐（例如「我想做个 afrobeat」「雨夜开车感觉的暗黑 synth」），它会分析曲风、BPM、调性搭配与配器结构，再从你的<strong>本地真实曲库</strong>里自动挑出能直接搭在一起的采样，支持一键试听和直接拖进 DAW。
          <div style={{ marginTop: 4, color: 'var(--text-tertiary)', fontSize: 11.5 }}>
            未配置 API Key 时也能正常使用内置的 22 种主流曲风知识库进行推荐。
          </div>
        </div>
      </div>

      {/* Preset selector */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>服务商预设</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {PRESETS.map(p => {
            const active = (aiConfig.provider === p.id) || (!PRESETS.some(x => x.id === aiConfig.provider) && p.id === 'custom');
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handlePresetChange(p.id)}
                style={{
                  height: 30, padding: '0 12px', borderRadius: 7, border: 'none', cursor: 'pointer',
                  fontSize: 12, fontWeight: active ? 600 : 500, fontFamily: 'var(--font-sans)',
                  background: active ? 'var(--brand-soft)' : 'rgba(120,120,128,0.09)',
                  color: active ? 'var(--brand-primary)' : 'var(--text-secondary)',
                  boxShadow: active ? 'inset 0 0 0 0.5px rgba(0,122,255,0.28)' : 'none',
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: 2 }}>{activePreset.hint}</div>
      </div>

      {/* Base URL */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>接口地址（Base URL）</label>
        <input
          type="text"
          value={aiConfig.baseUrl}
          onChange={(e) => updateField('baseUrl', e.target.value)}
          placeholder="https://api.openai.com/v1 或 http://localhost:11434/v1"
          aria-label="AI Base URL"
          className="ant-input"
          style={{
            height: 32, borderRadius: 8, fontSize: 13, padding: '0 12px',
            background: 'var(--glass-fill-2, rgba(120,120,128,0.1))', border: 'none', boxShadow: 'none',
          }}
        />
      </div>

      {/* API Key & Model */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>API Key（本地 Ollama 可留空）</label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              type={showKey ? 'text' : 'password'}
              value={aiConfig.apiKey}
              onChange={(e) => updateField('apiKey', e.target.value)}
              placeholder="sk-..."
              aria-label="AI API Key"
              className="ant-input"
              style={{
                width: '100%', height: 32, borderRadius: 8, fontSize: 13, padding: '0 54px 0 12px',
                background: 'var(--glass-fill-2, rgba(120,120,128,0.1))', border: 'none', boxShadow: 'none',
              }}
            />
            <button
              type="button"
              onClick={() => setShowKey(v => !v)}
              style={{
                position: 'absolute', right: 6, height: 22, padding: '0 7px', borderRadius: 5,
                border: 'none', background: 'transparent', color: 'var(--text-tertiary)', fontSize: 11, cursor: 'pointer',
              }}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>模型名称（Model）</label>
          <input
            type="text"
            value={aiConfig.model}
            onChange={(e) => updateField('model', e.target.value)}
            placeholder="gpt-4o-mini / deepseek-chat"
            aria-label="AI Model"
            className="ant-input"
            style={{
              width: '100%', height: 32, borderRadius: 8, fontSize: 13, padding: '0 12px',
              background: 'var(--glass-fill-2, rgba(120,120,128,0.1))', border: 'none', boxShadow: 'none',
            }}
          />
        </div>
      </div>

      {/* Test connection row */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testing}
            data-ai-test-connection
            style={{
              height: 32, padding: '0 18px', borderRadius: 8, border: 'none', cursor: testing ? 'default' : 'pointer',
              background: 'var(--brand-primary)', color: '#fff', fontSize: 12.5, fontWeight: 500,
              fontFamily: 'var(--font-sans)', opacity: testing ? 0.65 : 1,
            }}
          >
            {testing ? '正在连接测试…' : '测试连接'}
          </button>
          <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>所有更改即时自动保存</span>
        </div>

        {testResult && (
          <div
            data-ai-test-result
            style={{
              padding: '9px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.5,
              background: testResult.ok ? 'rgba(48,209,88,0.11)' : 'rgba(255,69,58,0.1)',
              color: testResult.ok ? '#248a3d' : '#d70015',
              wordBreak: 'break-all',
            }}
          >
            {testResult.text}
          </div>
        )}
      </div>

      {/* Privacy note */}
      <div style={{
        fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.65,
        paddingTop: 8, borderTop: '0.5px solid var(--glass-separator, rgba(0,0,0,0.08))',
      }}>
        隐私与安全说明：API Key 仅保存在本机软件配置中，不会上传到任何第三方服务器。分析请求由软件后端直接发送到你配置的接口地址（只发送你的风格描述与曲风需求，不上传你的音频文件或完整曲库）。点击「测试连接」会向该接口发送一条极短的测试消息。
      </div>
    </div>
  );
};

export default AiSettingsTab;
