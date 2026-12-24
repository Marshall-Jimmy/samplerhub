import { describe, it, expect } from 'vitest';
import { buildFolderTree, normalizeFolderPath } from '../../electron/main/services/folderTreeBuilder';

describe('文件夹树构建与子树采样计数', () => {
  it('监控根本身无直属文件、中间祖先也不直接含采样时，所有层级 sampleCount 依然正确递归汇总（不为 0）', () => {
    const rows = [
      { file_path: 'D:\\Samples\\Drums\\Kicks\\k1.wav' },
      { file_path: 'D:\\Samples\\Drums\\Kicks\\k2.wav' },
      { file_path: 'D:\\Samples\\Drums\\Snares\\Deep\\s1.wav' },
      { file_path: 'D:\\Samples\\Loops\\loop1.wav' },
      { file_path: 'D:\\BaiduNetdiskDownload\\VocalLoops\\Pack\\v1.wav' },
      { file_path: 'D:\\BaiduNetdiskDownload\\VocalLoops\\Pack\\v2.wav' },
      { file_path: 'D:\\BaiduNetdiskDownload\\VocalLoops\\Pack\\Sub\\v3.wav' },
    ];
    const tree = buildFolderTree(rows, ['D:\\Samples', 'D:/BaiduNetdiskDownload/']);
    expect(tree).toHaveLength(2);
    expect(tree[0].name).toBe('BaiduNetdiskDownload');
    expect(tree[0].sampleCount).toBe(3); // 不再为 0
    expect(tree[1].name).toBe('Samples');
    expect(tree[1].sampleCount).toBe(4);

    const vocalLoops = tree[0].children.find(c => c.name === 'VocalLoops')!;
    expect(vocalLoops).toBeTruthy();
    expect(vocalLoops.sampleCount).toBe(3); // 2 直属深层 + 1 子目录

    const drums = tree[1].children.find(c => c.name === 'Drums')!;
    expect(drums.sampleCount).toBe(3);
    const kicks = drums.children.find(c => c.name === 'Kicks')!;
    expect(kicks.sampleCount).toBe(2);
    expect(kicks.children).toHaveLength(0);

    // 所有节点递归求和自洽：父节点 sampleCount = 自身直属 + 子节点之和
    const verify = (n: any): number => {
      const direct = rows.filter(r => normalizeFolderPath(r.file_path).slice(0, normalizeFolderPath(r.file_path).lastIndexOf('/')) === n.path).length;
      const childSum = n.children.reduce((s: number, c: any) => s + verify(c), 0);
      expect(n.sampleCount).toBe(direct + childSum);
      return n.sampleCount;
    };
    for (const t of tree) verify(t);
  });

  it('监控根本身有直属采样时也包含在总数内，盘符根不混进树', () => {
    const rows = [
      { file_path: 'D:/Root/loose.wav' },
      { file_path: 'D:/Root/Sub/a.wav' },
      { file_path: 'D:/Root/Sub/b.wav' },
    ];
    const tree = buildFolderTree(rows, ['D:/Root']);
    expect(tree).toHaveLength(1);
    expect(tree[0].sampleCount).toBe(3);
    expect(tree[0].children[0].sampleCount).toBe(2);
    // 不应出现 D: 盘符节点
    const names = tree.map(n => n.path);
    expect(names).toEqual(['D:/Root']);
  });

  it('混合斜杠与大小写正斜杠规范化，watchedPaths 无匹配监控目录时不会误挂其它盘目录', () => {
    const rows = [
      { file_path: 'E:\\Other\\x\\a.wav' },
      { file_path: 'D:/Samples/Kick/b.wav' },
    ];
    const tree = buildFolderTree(rows, ['D:\\Samples', 'E:\\Other']);
    expect(tree).toHaveLength(2);
    const s = tree.find(n => n.path === 'D:/Samples')!;
    const e = tree.find(n => n.path === 'E:/Other')!;
    expect(s.sampleCount).toBe(1);
    expect(e.sampleCount).toBe(1);
    expect(s.children[0].sampleCount).toBe(1);
    expect(e.children[0].sampleCount).toBe(1);
  });
});
