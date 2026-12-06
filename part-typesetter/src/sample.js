/*
 * 样例分谱(虚构曲目): 《山组曲》第一乐章 —— 降B调单簧管
 * 58 小节, 刻意覆盖:
 *  - 多段连续长休止(含被排练号/换拍号切断的情况)
 *  - 6/8、3/4、2/4、4/4 多次换拍号
 *  - 高难度密集段(密度 7-9)与稀疏段交替
 *  - 中段一个“附近没有长休止”的天然坏翻页点, 逼引擎重排/插空白页
 *
 * density: 每小节音符事件密度 0(整小节休止) ~ 9
 * rehearsal: 排练号(字母); meterChange: 是否在此小节换拍号
 * tempo: 四分音符 BPM(6/8 段落按附点二分脉搏仍以四分 BPM 标注, 时长公式统一)
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.PartSample = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 简写: 造一小节
  function m(no, density, meter, extra) {
    return Object.assign({
      no: no,
      label: 'm.' + no,
      density: density,
      meter: meter,
      rest: density === 0,
      rehearsal: null,
      meterChange: false,
      tempo: null,
      cueHint: null
    }, extra || {});
  }

  var measures = [];
  var no = 1;
  function push(density, meter, extra) {
    var bar = m(no, density, meter, extra);
    measures.push(bar);
    no++;
  }
  function rest(k, meter, extra) {
    for (var i = 0; i < k; i++) {
      var ex = null;
      if (i === 0 && extra) ex = extra;
      push(0, meter, ex);
    }
  }

  // ---- 引子 A: 4/4, 慢板 ♩=72 ----
  push(3, '4/4', { tempo: 72, cueHint: '独奏呈示主题' });
  push(4, '4/4');
  push(5, '4/4');
  push(2, '4/4');
  rest(2, '4/4');                       // m.5-6 短休止, 不合并
  push(6, '4/4');
  push(7, '4/4');
  push(5, '4/4');

  // ---- B: 进入合奏前的 9 小节长休止, 中间被排练号 C 切断 ----
  rest(4, '4/4');                       // m.9-12 -> MMR(4)
  rest(5, '4/4', { rehearsal: 'C' });   // m.13 排练号, 必须独立可见; m.13-17 -> MMR(5)

  // ---- C 段: 6/8 舞蹈性, ♩.=104 (以四分 BPM ≈ 156 折算) ----
  push(6, '6/8', { meterChange: true, tempo: 156, rehearsal: 'D' });
  push(8, '6/8');
  push(7, '6/8');
  push(9, '6/8', { cueHint: '十六分音符经过句' });
  push(8, '6/8');
  rest(3, '6/8');                       // m.19-21 MMR(3)
  push(7, '6/8');
  push(6, '6/8');
  push(8, '6/8');
  rest(6, '6/8');                       // m.25-30 MMR(6)

  // ---- E: 转 3/4 行板 ----
  push(4, '3/4', { meterChange: true, tempo: 96, rehearsal: 'E' });
  push(3, '3/4');
  push(5, '3/4');
  rest(2, '3/4');                       // m.34-35 短休止
  push(6, '3/4');
  push(4, '3/4');

  // ---- F: 突然 2/4 急板, 密集模进, 全程几乎无长休止(制造坏翻页区) ----
  push(8, '2/4', { meterChange: true, tempo: 168, rehearsal: 'F' });
  push(9, '2/4');
  push(9, '2/4');
  push(8, '2/4');
  rest(1, '2/4');                       // m.41 仅 1 小节喘息(约 0.7s, 不够翻页)
  push(9, '2/4');
  push(8, '2/4');
  push(7, '2/4');
  push(9, '2/4', { cueHint: '高潮前齐奏' });
  rest(1, '2/4');                       // m.45 又只有 1 小节
  push(8, '2/4');
  push(6, '2/4');

  // ---- G: 回到 4/4, 广板, 大段休止给演奏者休息 ----
  push(2, '4/4', { meterChange: true, tempo: 66, rehearsal: 'G' });
  rest(10, '4/4');                      // m.48-57 MMR(10), 长休止带入口提示
  push(5, '4/4', { cueHint: '尾声主题再现' });
  push(4, '4/4');
  push(3, '4/4');
  push(2, '4/4');

  return {
    title: '山组曲 · 第一乐章「晨雾」',
    part: '降B调单簧管 (Clarinet in B♭)',
    composer: '示例作曲: 林屿 (虚构)',
    tempo: 72,
    timeSignature: '4/4',
    keySignature: '两个降号 (g 小调)',
    transposition: '记谱比实际音高高一个大二度',
    measures: measures
  };
});
