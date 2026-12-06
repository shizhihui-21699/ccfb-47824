/* node -I test/engine.test.js —— 排版引擎行为测试 */
const assert = require('assert');
const engine = require('../src/engine.js');
const sample = require('../src/sample.js');
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

// 1. MMR 合并 + 排练号/换拍号切断
test('连续休止合并为 MMR, 排练号强制断开', () => {
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  const mmrs = blocks.filter(b => b.type === 'mmr');
  assert.ok(mmrs.length >= 4, '应至少有 4 个 MMR, 实际 ' + mmrs.length);
  // m.10-13 与 m.14-18 被排练号 C 切成两个 MMR
  const four = mmrs.find(b => b.count === 4 && b.start === 9);
  const five = mmrs.find(b => b.count === 5 && b.start === 13);
  assert.ok(four, 'm.10-13 应为独立 MMR(4)');
  assert.ok(five, '排练号 C 处断开, m.14-18 为 MMR(5)');
  assert.strictEqual(five.measures[0].rehearsal, 'C');
  assert.strictEqual(five.rehearsal, 'C', 'MMR 块必须携带排练号以便显示在休止上方');
  // m.47 / m.52 只有 1 小节休止, 不应被合并
  const singles = blocks.filter(b => b.type === 'single' && b.measures[0].density === 0);
  assert.ok(singles.length >= 2, '急板里的单小节休止必须保留为独立小节');
});

test('换拍号小节不会被吞进 MMR', () => {
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  blocks.forEach(b => {
    if (b.type === 'mmr') {
      const meters = new Set(b.measures.map(x => x.meter));
      assert.strictEqual(meters.size, 1, 'MMR 内拍号必须一致: ' + [...meters].join('/'));
      assert.ok(!b.measures.some(x => x.meterChange), '换拍号小节不得进入 MMR');
    }
  });
  // m.56 开始的 MMR(10) (下标 55)
  const long = blocks.find(b => b.type === 'mmr' && b.count === 10);
  assert.ok(long, '尾声前应有 MMR(10)');
  assert.strictEqual(long.start, 55);
});

test('单小节权重随密度增长', () => {
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  const dense = blocks.find(b => b.type === 'single' && b.measures[0].density === 9);
  const sparse = blocks.find(b => b.type === 'single' && b.measures[0].density === 2);
  assert.ok(dense.weight > sparse.weight, '密度 9 的小节应比密度 2 宽');
});

// 2. 行切分: 不超载、覆盖全部小节
test('系统切分覆盖全部 69 小节且无超载', () => {
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  const systems = engine.breakSystems(blocks, engine.DEFAULT_OPTIONS);
  let covered = 0;
  systems.forEach(s => {
    assert.ok(s.fill <= 1.4, '单行填充率不得严重超载: ' + s.fill.toFixed(2));
    covered += s.lastMeasure - s.firstMeasure + 1;
  });
  assert.strictEqual(covered, 69);
  // 系统首尾相接
  for (let i = 1; i < systems.length; i++) {
    assert.strictEqual(systems[i].firstMeasure, systems[i - 1].lastMeasure + 1);
  }
});

test('强制断点被遵守', () => {
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  const systems = engine.breakSystems(blocks, engine.DEFAULT_OPTIONS, { 20: true });
  const ok = systems.some(s => s.firstBlock === 20);
  assert.ok(ok, 'block 20 必须另起一行');
});

// 3. 休止时长计算
test('休止窗口时长正确(4/4 ♩=72 一小节 = 3.33s)', () => {
  const secs = engine.measureSeconds({ meter: '4/4' }, 72);
  assert.ok(Math.abs(secs - 3.333) < 0.01);
  const blocks = engine.buildBlocks(sample.measures, engine.DEFAULT_OPTIONS);
  // MMR(10) 位于 m.56-65, 4/4 ♩=66 => 每小节 3.636s, 共 36.4s
  const mmr = blocks.find(b => b.type === 'mmr' && b.count === 10);
  // boundary 是 block 下标: 在该 MMR block 之前翻页, 休止窗口在翻页点右侧
  const mmrBlockIndex = blocks.indexOf(mmr);
  const w = engine.restWindowAtBoundary(blocks, mmrBlockIndex, sample.measures, 72);
  assert.ok(w.total > 35 && w.total < 38, 'MMR(10) 应约 36.4s, 实际 ' + w.total.toFixed(1));
  assert.ok(w.after > 30, '大部分休止应在翻页点之后, after=' + w.after.toFixed(1));
});

// 4. 端到端: 所有翻页点可行(或被修复/插空白页), 提示小节存在
test('端到端排版: 每个实际翻页点都落在足够长的休止上', () => {
  const r = engine.typeset(sample);
  console.log('    页数=' + r.pages.length + ' 行数=' + r.systems.length +
    ' 翻页数=' + r.turns.length + ' 空白页=' + r.pages.filter(p => p.blank).length);
  assert.ok(r.pages.length >= 2);
  r.turns.forEach(t => {
    assert.ok(t.evaluation.feasible,
      '翻页点 m.' + (t.boundary + 1) + ' 不可行: ' + t.evaluation.reason);
    assert.ok(t.cue.length >= 1, '翻页前必须有提示小节');
    assert.ok(t.cue.every(c => c.density > 0), '提示小节应取自有音符的小节');
  });
});

test('诊断信息记录了重排/空白页决策', () => {
  const r = engine.typeset(sample);
  const texts = r.diagnostics.map(d => d.text).join(' | ');
  assert.ok(texts.length > 0, '样例包含天然坏翻页区, 应产生修复决策');
  console.log('    诊断: ' + texts);
});

test('长 MMR(>=8)带入口提示', () => {
  const r = engine.typeset(sample);
  const long = r.blocks.find(b => b.type === 'mmr' && b.count >= 8);
  assert.ok(long.entryCue && long.entryCue.length, 'MMR(10) 应有入口提示');
});

// 5. 参数敏感性: 提高翻页休止门槛会触发更多修复
test('更严格的翻页门槛产生空白页或警告', () => {
  const strict = engine.typeset(sample, { minRestSeconds: 30, minPreRestSeconds: 20 });
  const normal = engine.typeset(sample, {});
  assert.ok(strict.pages.filter(p => p.blank).length >= normal.pages.filter(p => p.blank).length);
});

// 6. 匀称度指标
test('指标结构完整且数值合理', () => {
  const r = engine.typeset(sample);
  const mt = r.metrics;
  assert.ok(mt.pageCount >= 2);
  assert.ok(mt.meanBarsPerSystem >= 2 && mt.meanBarsPerSystem <= 8);
  assert.ok(mt.lineFillStd >= 0 && mt.lineFillStd < 1);
});

// 7. 自定义数据导入路径
test('用户自定义小节序列可被排版', () => {
  const custom = {
    title: '测试曲', part: '小提琴', tempo: 120,
    measures: Array.from({ length: 12 }, (_, i) => ({
      no: i + 1, density: i % 3 === 0 ? 0 : 4, meter: '4/4',
      rest: i % 3 === 0, rehearsal: i === 6 ? 'A' : null, meterChange: false
    }))
  };
  const r = engine.typeset(custom);
  const covered = r.systems.reduce((a, s) => a + s.measureCount, 0);
  assert.strictEqual(covered, 12);
  assert.ok(r.pages.length >= 1);
});

console.log('\n' + (process.exitCode ? '存在失败用例' : passed + ' 个测试全部通过'));
