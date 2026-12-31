import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Input, Button, Switch, Select, Empty } from 'antd';
import { feedback } from '../../utils/feedback';
import { useTranslation } from 'react-i18next';
import { handleIpcError } from '../../utils/ipcError';
import { tr } from '../../i18n/uiLang';
import {
  PlusOutlined,
  DeleteOutlined,
  PlayCircleOutlined,
  ExportOutlined,
  ImportOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { ipcClient } from '../../services/ipcClient';
import type { ClassificationRule, Category } from '@shared/types/sample.types';
import { doesRuleMatch } from '../../../electron/main/services/classifier';
import s from './ClassificationRuleEditor.module.css';

// 规则类型标记色属内容色板（非主题令牌），不随主题切换
const RuleTypeColors: Record<string, string> = {
  keyword: '#6366F1',
  regex: '#F59E0B',
  folder: '#34D399',
};

const ClassificationRuleEditor: React.FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [testInput, setTestInput] = useState('');
  const [testResult, setTestResult] = useState<{ rule: ClassificationRule; matched: boolean }[] | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editPattern, setEditPattern] = useState('');
  const [editRuleType, setEditRuleType] = useState<string>('keyword');
  const [editTargetCategoryId, setEditTargetCategoryId] = useState<number | null>(null);
  const [editPriority, setEditPriority] = useState(100);

  const { data: rules, isLoading } = useQuery({
    queryKey: ['classification-rules'],
    queryFn: () => ipcClient.getRules(),
  });

  const { data: categories } = useQuery({
    queryKey: ['categories', 'v2'],
    queryFn: () => ipcClient.getCategories(),
  });

  const categoryMap = useMemo(() =>
    new Map((categories || []).map((c: Category) => [c.id, c.name])),
    [categories]
  );

  const categoryOptions = useMemo(() =>
    (categories || []).map((c: Category) => ({ value: c.id, label: c.name })),
    [categories]
  );

  const ruleTypeOptions = useMemo(() => [
    { value: 'keyword', label: t('rules.keyword') },
    { value: 'regex', label: t('rules.regex') },
    { value: 'folder', label: t('rules.folder') },
  ], [t]);

  const processedRules = useMemo(() => {
    return (rules || []).map(rule => ({
      ...rule,
      typeColor: RuleTypeColors[rule.ruleType] || '#6B7280',
      typeLabel: t(`rules.${rule.ruleType}`),
      // 展示时隐藏内部标记前缀与冗余类型后缀（类型徽章已说明关键词/正则/文件夹）
      displayName: rule.name
        .replace(/^\[Built-in\]\s*/i, '')
        .replace(/\s+-\s+(keyword|folder|regex|bracket)$/i, ''),
    }));
  }, [rules, t]);

  const handleCreate = useCallback(async () => {
    try {
      await ipcClient.createRule({
        name: t('rules.newRule'),
        pattern: '',
        ruleType: 'keyword',
        targetCategoryId: 106, // Uncategorized (19 no longer exists in schema — caused FK failure)
        priority: 100,
      });
      queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
      feedback.toast.success(t('rules.ruleCreated'));
    } catch (err) {
      handleIpcError(err, t('rules.createFailed'));
    }
  }, [queryClient, t]);

  const handleDelete = useCallback(async (id: number) => {
    try {
      await ipcClient.deleteRule(id);
      queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
      feedback.toast.success(t('rules.ruleDeleted'));
    } catch (err) {
      handleIpcError(err, t('rules.deleteFailed'));
    }
  }, [queryClient, t]);

  const handleToggleActive = useCallback(async (id: number, isActive: boolean) => {
    try {
      await ipcClient.updateRule(id, { isActive: !isActive });
      queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
    } catch (err) {
      handleIpcError(err, t('rules.updateFailed'));
    }
  }, [queryClient, t]);

  const handleStartEdit = useCallback((rule: ClassificationRule) => {
    setEditingId(rule.id);
    setEditName(rule.name);
    setEditPattern(rule.pattern);
    setEditRuleType(rule.ruleType);
    setEditTargetCategoryId(rule.targetCategoryId);
    setEditPriority(rule.priority);
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editingId || !editTargetCategoryId) return;
    try {
      await ipcClient.updateRule(editingId, {
        name: editName,
        pattern: editPattern,
        ruleType: editRuleType,
        targetCategoryId: editTargetCategoryId,
        priority: editPriority,
      });
      setEditingId(null);
      queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
      feedback.toast.success(t('rules.ruleUpdated'));
    } catch (err) {
      handleIpcError(err, t('rules.updateFailed'));
    }
  }, [editingId, editName, editPattern, editRuleType, editTargetCategoryId, editPriority, queryClient, t]);

  const handleTest = useCallback(() => {
    if (!testInput.trim() || !rules) return;
    const input = testInput.trim();
    const isPathLike = input.includes('/') || input.includes('\\');
    const fileName = isPathLike ? input.split(/[\\/]/).pop()! : input;
    const results = [...rules]
      .sort((a, b) => b.priority - a.priority)
      .map(rule => ({
        rule,
        matched: rule.isActive && doesRuleMatch(rule, fileName, isPathLike ? input : input),
      }))
      .sort((a, b) => Number(b.matched) - Number(a.matched));
    setTestResult(results);
  }, [testInput, rules]);

  const handleClassifyAll = useCallback(async () => {
    try {
      const count = await ipcClient.classifyAll();
      feedback.toast.success(t('rules.classified', { count }));
      queryClient.invalidateQueries({ queryKey: ['samples'] });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    } catch (err) {
      handleIpcError(err, t('rules.classifyFailed'));
    }
  }, [queryClient, t]);

  const handleResetDefaults = useCallback(() => {
    feedback.dialog.confirm({
      title: tr('恢复默认内置分类规则？', 'Restore default built-in classification rules?'),
      content: tr('将恢复为软件内置的优化规则（不影响你自建的自定义规则）。恢复后点击“重新分类”即可应用。', 'This restores the built-in optimized rules (your custom rules are untouched). Click “Reclassify” afterwards to apply.'),
      okText: tr('恢复默认', 'Restore defaults'),
      cancelText: tr('取消', 'Cancel'),
      onOk: async () => {
        try {
          await ipcClient.resetClassificationRules();
          queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
          feedback.toast.success(tr('已恢复默认内置规则', 'Default built-in rules restored'));
        } catch (err) {
          handleIpcError(err, t('rules.updateFailed'));
        }
      },
    });
  }, [queryClient, t]);

  const handleExport = useCallback(() => {
    if (!rules) return;
    const json = JSON.stringify(rules, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'classification-rules.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [rules]);

  const handleImport = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const imported = JSON.parse(text) as ClassificationRule[];
        for (const rule of imported) {
          await ipcClient.createRule({
            name: rule.name,
            pattern: rule.pattern,
            ruleType: rule.ruleType,
            targetCategoryId: rule.targetCategoryId,
            priority: rule.priority,
          });
        }
        queryClient.invalidateQueries({ queryKey: ['classification-rules'] });
        feedback.toast.success(t('rules.imported', { count: imported.length }));
      } catch (err) {
        handleIpcError(err, t('rules.importFailed'));
      }
    };
    input.click();
  }, [queryClient, t]);

  if (isLoading) {
    return (
      <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
        <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
          <div className={s.c3}  data-ui={uiClassTokens([s], (s.c3))}/>
          <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
            <div className={s.c5}  data-ui={uiClassTokens([s], (s.c5))}/>
            <div className={s.c5}  data-ui={uiClassTokens([s], (s.c5))}/>
            <div className={s.c5}  data-ui={uiClassTokens([s], (s.c5))}/>
            <div className={s.c5}  data-ui={uiClassTokens([s], (s.c5))}/>
          </div>
        </div>
        <div className={s.c6}  data-ui={uiClassTokens([s], (s.c6))}/>
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className={s.p1} style={{ animation: `pulse 1.5s ease-in-out ${i * 0.1}s infinite` }}  data-ui={uiClassTokens([s], (s.p1))}/>
        ))}
      </div>
    );
  }

  return (
    <div className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>
      {/* Header */}
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <h2 className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
          {t('rules.title')}
        </h2>
        <div className={`${s.c4} rules-header-actions`} data-ui={uiClassTokens([s], (`${s.c4} rules-header-actions`))}>
          <Button size="small" icon={<ImportOutlined />} onClick={handleImport}>{t('rules.import')}</Button>
          <Button size="small" icon={<ExportOutlined />} onClick={handleExport}>{t('rules.export')}</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={handleResetDefaults}>{t('rules.resetDefaults', '恢复默认规则')}</Button>
          <Button size="small" icon={<PlayCircleOutlined />} onClick={handleClassifyAll}>{t('rules.reclassify')}</Button>
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={handleCreate}>{t('rules.createRule')}</Button>
        </div>
      </div>

      {/* Test area */}
      <div className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>
        <Input
          placeholder={t('rules.testPlaceholder')}
          value={testInput}
          onChange={e => setTestInput(e.target.value)}
          onPressEnter={handleTest}
          size="small"
          style={{ flex: 1 }}
        />
        <Button size="small" type="primary" onClick={handleTest}>{t('rules.test')}</Button>
      </div>

      {/* Test results */}
      {testResult && (
        <div className={s.c10} data-ui={uiClassTokens([s], (s.c10))}>
          {testResult.map(({ rule, matched }, i) => (
            <div key={i} className={s.p2} style={{ color: matched ? 'var(--text-primary)' : 'var(--text-tertiary)' }} data-ui={uiClassTokens([s], (s.p2))}>
              {matched ? <CheckCircleOutlined className={s.c11} /> : <CloseCircleOutlined className={s.c12} />}
              <span>{rule.name.replace(/^\[Built-in\]\s*/i, '')}</span>
              <span className={s.c12} data-ui={uiClassTokens([s], (s.c12))}>→</span>
              <span>{categoryMap.get(rule.targetCategoryId) || `ID:${rule.targetCategoryId}`}</span>
            </div>
          ))}
        </div>
      )}

      {/* Rules list */}
      <div className={`${s.c13} rules-list`} data-ui={uiClassTokens([s], (`${s.c13} rules-list`))}>
        {processedRules.length === 0 && <Empty description={t('rules.noRules')} />}
        {processedRules.map(rule => {
          const isEditing = editingId === rule.id;

          return (
            <div
              key={rule.id}
              className={`${s.p3} rule-row${isEditing ? ' rule-row--editing' : ''}`}
              style={{ opacity: rule.isActive ? 1 : 0.5 }}
             data-ui={uiClassTokens([s], (`${s.p3} rule-row${isEditing ? ' rule-row--editing' : ''}`))}>
              {isEditing ? (
                <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
                  <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
                    <Input size="small" value={editName} onChange={e => setEditName(e.target.value)} placeholder={t('rules.ruleName')} style={{ flex: 1 }} />
                    <Select size="small" value={editRuleType} onChange={setEditRuleType} style={{ width: 100 }}
                      options={ruleTypeOptions}
                    />
                    <Input size="small" type="number" value={editPriority} onChange={e => setEditPriority(Number(e.target.value))} style={{ width: 70 }} placeholder={t('rules.priority')} />
                  </div>
                  <Input size="small" value={editPattern} onChange={e => setEditPattern(e.target.value)} placeholder={t('rules.matchPattern')} />
                  <div className={s.c14} data-ui={uiClassTokens([s], (s.c14))}>
                    <Select size="small" value={editTargetCategoryId} onChange={setEditTargetCategoryId} style={{ flex: 1 }}
                      options={categoryOptions}
                      placeholder={t('rules.targetCategory')}
                    />
                    <Button size="small" type="primary" onClick={handleSaveEdit}>{t('rules.save')}</Button>
                    <Button size="small" onClick={() => setEditingId(null)}>{t('rules.cancel')}</Button>
                  </div>
                </div>
              ) : (
                <div className={s.c15} data-ui={uiClassTokens([s], (s.c15))}>
                  <div className={s.c16} data-ui={uiClassTokens([s], (s.c16))}>
                    <Switch size="small" checked={rule.isActive} onChange={() => handleToggleActive(rule.id, rule.isActive)} />
                  </div>
                  <span className={s.c17} data-ui={uiClassTokens([s], (s.c17))}>
                    <span className={s.p4} style={{ background: rule.typeColor }}  data-ui={uiClassTokens([s], (s.p4))}/>
                    {rule.typeLabel}
                  </span>
                  <span title={rule.name} className={s.c18} data-ui={uiClassTokens([s], (s.c18))}>
                    {rule.displayName}
                  </span>
                  <code title={rule.pattern} className={s.c19} data-ui={uiClassTokens([s], (s.c19))}>
                    {rule.pattern}
                  </code>
                  <span className={s.c20} data-ui={uiClassTokens([s], (s.c20))}>
                    → {categoryMap.get(rule.targetCategoryId) || `ID:${rule.targetCategoryId}`}
                  </span>
                  <span className={s.c21} data-ui={uiClassTokens([s], (s.c21))}>
                    P{rule.priority}
                  </span>
                  <div className={s.c22} data-ui={uiClassTokens([s], (s.c22))}>
                    <Button size="small" type="text" onClick={() => handleStartEdit(rule)} style={{ padding: '0 6px' }}>{t('rules.edit')}</Button>
                    <Button size="small" type="text" danger onClick={() => handleDelete(rule.id)} icon={<DeleteOutlined />} style={{ padding: '0 4px' }} />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default React.memo(ClassificationRuleEditor);
