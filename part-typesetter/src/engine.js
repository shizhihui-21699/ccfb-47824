/*
 * 分谱排版引擎 (纯逻辑, 无 DOM 依赖, 可在 Node 下直接测试)
 *
 * 输入: 一首曲子某件乐器的逐小节数据
 * 输出: 系统(行) -> 页 的排版方案, 满足:
 *   1. 连续多小节休止合并为 MMR, 遇到排练号/换拍号强制断开
 *   2. 每行小节数与音符疏密相称(密度大的小节占更宽)
 *   3. 翻页只能落在足够长的休止上; 否则重排前面的行或插入空白页
 *   4. 翻页前附提示小节
 *   5. 总页数与版面匀称统一参与优化
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.PartEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_OPTIONS = {
    capacity: 10,          // 每行容量(密度单位)
    minSystemsPerPage: 3,  // 每页最少行数
    maxSystemsPerPage: 5,  // 每页最多行数
    preferredSystems: 4,   // 偏好行数
    minRestSeconds: 4,     // 翻页所需的最短总休止
    minPreRestSeconds: 2.5,// 其中翻页前必须占有的休止(留给手抬起来)
    mergeMinRest: 2,       // 至少连续几小节休止才合并 MMR
    pageWidthBars: 4.6     // 标称满行小节数(用于匀称度评估)
  };

  // ---------- 基础工具 ----------

  function parseMeter(meter) {
    // "4/4" -> { beats:4, unit:4 }
    if (!meter || typeof meter !== 'string') return { beats: 4, unit: 4 };
    var m = meter.match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) return { beats: 4, unit: 4 };
    return { beats: +m[1], unit: +m[2] };
  }

  // 一小节时长(秒)。tempo 为四分音符 BPM。
  function measureSeconds(measure, tempo) {
    var p = parseMeter(measure.meter);
    var quarterNotes = (4 / p.unit) * p.beats;
    var bpm = measure.tempo || tempo || 100;
    return (quarterNotes / bpm) * 60;
  }

  function isRest(m) {
    return m.density === 0 || m.rest === true;
  }

  // ---------- 阶段 1: 合并多小节休止 (MMR) ----------
  // 规则: 连续休止 mergeMinRest 小节以上合并;
  //       排练号落在组内 -> 排练号前断开(排练号不允许被吞进 MMR);
  //       组内发生换拍号 -> 在换拍处断开。
  function buildBlocks(measures, options) {
    var blocks = [];
    var i = 0;
    var n = measures.length;
    while (i < n) {
      if (isRest(measures[i])) {
        var start = i;
        var j = i;
        var breakReasons = [];
        while (j + 1 < n && isRest(measures[j + 1])) {
          // 下一小节带排练号: 排练号必须可见, 休止在它前面断开
          if (measures[j + 1].rehearsal) {
            breakReasons.push({ at: j + 1, reason: 'rehearsal' });
            break;
          }
          // 下一小节换拍号(显式标志或拍号串变化): 断开, 新拍号挂在新段落开头
          if (measures[j + 1].meterChange ||
              (measures[j + 1].meter && measures[j].meter &&
               measures[j + 1].meter !== measures[j].meter)) {
            breakReasons.push({ at: j + 1, reason: 'meter' });
            break;
          }
          j++;
        }
        var runLen = j - start + 1;
        if (runLen >= options.mergeMinRest) {
          blocks.push({
            type: 'mmr',
            start: start,
            end: j,
            measures: measures.slice(start, j + 1),
            count: runLen,
            weight: 2.2 + Math.min(runLen, 20) * 0.08,
            rest: true,
            // 排练号若落在 MMR 首小节, 必须保留并显示在休止块上方
            rehearsal: measures[start].rehearsal || null,
            meter: measures[start].meter,
            meterChange: measures[start].meterChange || false,
            tempo: measures[start].tempo
          });
        } else {
          for (var k = start; k <= j; k++) blocks.push(singleBlock(measures, k));
        }
        i = j + 1;
      } else {
        blocks.push(singleBlock(measures, i));
        i++;
      }
    }
    return blocks;
  }

  function singleBlock(measures, idx) {
    var m = measures[idx];
    var density = Math.max(0, +m.density || 0);
    // 宽度权重: 基础 1 + 密度贡献; 换拍号/排练号额外占地方
    var weight = 1 + density * 0.55;
    if (m.meterChange) weight += 0.5;
    if (m.rehearsal) weight += 0.5;
    return {
      type: 'single',
      start: idx,
      end: idx,
      measures: [m],
      count: 1,
      weight: weight,
      rest: false,
      rehearsal: m.rehearsal || null,
      meter: m.meter,
      meterChange: m.meterChange || false,
      tempo: m.tempo
    };
  }

  // ---------- 阶段 2: 系统(行)切分, 带可选强制断点 ----------
  // DP 最小化代价: 超载惩罚 + 行长短不齐 + 零碎行惩罚。
  // forced: 强制在某 block 下标之前换行的集合(下标 => true)。
  function breakSystems(blocks, options, forced, prefixSystemCount) {
    forced = forced || {};
    var n = blocks.length;
    var cap = options.capacity;
    var dp = new Array(n + 1).fill(Infinity);
    var prev = new Array(n + 1).fill(-1);
    dp[0] = 0;
    for (var i = 1; i <= n; i++) {
      var w = 0;
      // 一行最多 8 个 block, 最少 1 个
      for (var j = i; j >= 1 && i - j < 8; j--) {
        w += blocks[j - 1].weight;
        if (j < i && forced[j]) break; // j 是本行第一个 block 的下标, 它被强制另起一行
        if (w > cap * 1.35) break;
        var over = Math.max(0, w - cap);
        var fill = w / cap;
        var ragged = Math.abs(fill - 0.92) * 1.4;
        var span = i - j + 1;
        var tiny = span === 1 && n > 1 ? 0.35 : 0;
        var cost = over * 12 + ragged + tiny;
        if (dp[j - 1] + cost < dp[i]) {
          dp[i] = dp[j - 1] + cost;
          prev[i] = j - 1;
        }
      }
    }
    var systems = [];
    var t = n;
    while (t > 0) {
      var p = prev[t];
      if (p < 0) { // 兜底: 理论上不会发生
        p = t - 1;
      }
      systems.unshift(makeSystem(blocks, p, t - 1, options));
      t = p;
    }
    if (prefixSystemCount) {
      systems.forEach(function (s, idx) { s.systemIndex = prefixSystemCount + idx; });
    }
    return systems;
  }

  function makeSystem(blocks, a, b, options) {
    var sysBlocks = blocks.slice(a, b + 1);
    var weight = sysBlocks.reduce(function (s, x) { return s + x.weight; }, 0);
    var firstMeasure = blocks[a].start;
    var lastMeasure = blocks[b].end;
    var meterChanges = [];
    var rehearsals = [];
    sysBlocks.forEach(function (bl) {
      if (bl.meterChange) meterChanges.push({ measure: bl.start, meter: bl.meter });
      if (bl.rehearsal) rehearsals.push({ measure: bl.start, label: bl.rehearsal });
    });
    return {
      blocks: sysBlocks,
      firstBlock: a,
      lastBlock: b,
      firstMeasure: firstMeasure,
      lastMeasure: lastMeasure,
      measureCount: lastMeasure - firstMeasure + 1,
      weight: weight,
      fill: weight / options.capacity,
      meterChanges: meterChanges,
      rehearsals: rehearsals,
      endsRest: blocks[b].rest === true,
      systemIndex: 0
    };
  }

  // ---------- 休止时长: 以某 block 边界为翻页点 ----------
  // 返回 { total, before, after, runStartBlock, runEndBlock, mmr }
  function restWindowAtBoundary(blocks, boundary, measures, baseTempo) {
    // boundary: 翻页发生在 block[boundary-1] 之后 / block[boundary] 之前
    var zero = { total: 0, before: 0, after: 0, runStartBlock: boundary, runEndBlock: boundary - 1, mmr: null };
    if (boundary <= 0 || boundary >= blocks.length) return zero;
    var left = boundary - 1;
    var right = boundary;
    var leftRest = left >= 0 && blocks[left].rest;
    var rightRest = right < blocks.length && blocks[right].rest;
    if (!leftRest && !rightRest) return zero;

    var a = left;
    if (leftRest) while (a - 1 >= 0 && blocks[a - 1].rest) a--;
    var b = right;
    if (rightRest) while (b + 1 < blocks.length && blocks[b + 1].rest) b++;

    var total = 0, before = 0, after = 0;
    for (var bi = a; bi <= b; bi++) {
      var bl = blocks[bi];
      var secs = 0;
      if (bl.type === 'mmr') {
        bl.measures.forEach(function (m) { secs += measureSeconds(m, baseTempo); });
      } else {
        secs = measureSeconds(bl.measures[0], baseTempo);
      }
      total += secs;
      if (bi < boundary) before += secs;
      else if (bi >= boundary) after += secs;
    }
    return {
      total: total,
      before: before,
      after: after,
      runStartBlock: a,
      runEndBlock: b,
      mmr: (a === b && blocks[a].type === 'mmr') ? blocks[a] : null
    };
  }

  // ---------- 阶段 3: 分页 (可行性感知 DP) ----------
  // 在系统序列上做 DP: 每页行数 min..max, 页末若是翻页点则必须落在足够长的休止上;
  // 不可行边界重罚(促使 DP 选择别的行数), 也允许在可行边界后插入空白页。
  // forcedBlank: 允许(并计费)在这些 block 边界后插空白页(兜底用)。
  function planPages(systems, blocks, measures, baseTempo, options, forcedBlank) {
    forcedBlank = forcedBlank || {};
    var N = systems.length;
    var INF = 1e9;
    var INFEASIBLE_PENALTY = 100;
    var BLANK_COST = 6;
    var minK = options.minSystemsPerPage;
    var maxK = options.maxSystemsPerPage;
    var pref = options.preferredSystems;

    // 预计算系统末尾边界的可行性
    function turnAt(i) { // i 个系统之后的翻页点
      if (i === 0 || i === N) return null;
      var boundary = systems[i - 1].lastBlock + 1;
      return {
        boundary: boundary,
        evaluation: evaluateTurn(blocks, boundary, measures, baseTempo, options)
      };
    }

    // dpR[i]: 前 i 个系统排完, 最后一页是实体页的最小代价
    // dpB[i]: 最后一页是空白页(空白后必须跟实体页)
    var dpR = new Array(N + 1).fill(INF);
    var dpB = new Array(N + 1).fill(INF);
    var prevR = new Array(N + 1).fill(null);
    var prevB = new Array(N + 1).fill(null);
    dpR[0] = 0;

    for (var i = 1; i <= N; i++) {
      var kMax = Math.min(maxK, i);
      var kMin = (i === N) ? 1 : Math.min(minK, i); // 最后一页允许不足 minK
      for (var k = kMin; k <= kMax; k++) {
        var j = i - k;
        var base = Math.min(dpR[j], dpB[j]);
        if (base >= INF) continue;
        var harmony = Math.pow(k - pref, 2) * 1.2;
        var cost = base + harmony;
        var turn = turnAt(i);
        var feasibleHere = !turn || turn.evaluation.feasible;
        if (turn && !feasibleHere) cost += INFEASIBLE_PENALTY;
        if (cost < dpR[i]) {
          dpR[i] = cost;
          prevR[i] = { from: j, blankBefore: dpB[j] < dpR[j] };
        }
        // 空白页转移: 在系统 i 后插一张空白页。
        // 语义: 实体页->空白页 的翻页仍发生在演奏中; 空白页->下一实体页 不占演奏约束。
        // 任意系统末尾都允许(这是不可行区域的唯一兜底), 但不可行边界高罚,
        // 且若该边界连一点休止都没有, 罚得更重, 促使 DP 选区域内休止最长的位置。
        if (turn && i < N) {
          var bnd2 = turn.boundary;
          var w = turn.evaluation.window;
          var penalty;
          if (turn.evaluation.feasible) {
            penalty = BLANK_COST;
          } else if (w.total > 0) {
            // 有休止但不够长: 空白页让演奏者可提前半拍翻, 作为可接受兜底
            penalty = BLANK_COST + INFEASIBLE_PENALTY * 0.35;
          } else {
            penalty = BLANK_COST + INFEASIBLE_PENALTY * 0.7;
          }
          if (forcedBlank[bnd2]) penalty -= 2;
          var bc2 = base + harmony + penalty;
          if (bc2 < dpB[i]) {
            dpB[i] = bc2;
            prevB[i] = { from: j, blankBefore: dpB[j] < dpR[j] };
          }
        }
      }
    }
    // 回溯 (优先实体页结尾)
    var useBlankEnd = dpB[N] < dpR[N];
    var pages = [];
    var pos = N;
    var mode = useBlankEnd ? 'B' : 'R';
    while (pos > 0) {
      var rec = mode === 'B' ? prevB[pos] : prevR[pos];
      var pageSystems = systems.slice(rec.from, pos);
      if (mode === 'B') {
        pages.unshift({ systems: [], blank: true, note: '空白页: 供演奏者在长休止中从容翻页' });
      }
      pages.unshift({ systems: pageSystems, blank: false });
      pos = rec.from;
      mode = rec.blankBefore ? 'B' : 'R';
    }

    var turns = collectTurns(pages, blocks, measures, baseTempo, options);
    return {
      pages: pages,
      turns: turns,
      infeasibleTurns: turns.filter(function (t) { return !t.evaluation.feasible; })
    };
  }

  // ---------- 翻页可行性 ----------
  function evaluateTurn(blocks, boundary, measures, baseTempo, options) {
    var w = restWindowAtBoundary(blocks, boundary, measures, baseTempo);
    var feasible = w.total >= options.minRestSeconds &&
                   w.before >= options.minPreRestSeconds;
    return {
      boundary: boundary,
      feasible: feasible,
      window: w,
      reason: feasible ? '' :
        (w.total === 0 ? '翻页点两侧都不是休止'
          : '休止仅 ' + w.total.toFixed(1) + 's / 翻页前 ' + w.before.toFixed(1) + 's')
    };
  }

  // ---------- 匀称度 & 总体指标 ----------
  function scoreLayout(systems, pages, options) {
    var fills = systems.map(function (s) { return s.fill; });
    var mean = fills.reduce(function (a, b) { return a + b; }, 0) / (fills.length || 1);
    var variance = fills.reduce(function (a, f) { return a + (f - mean) * (f - mean); }, 0) / (fills.length || 1);
    var pageSysCounts = pages.filter(function (p) { return !p.blank; }).map(function (p) { return p.systems.length; });
    var pageVar = 0;
    if (pageSysCounts.length > 1) {
      var pm = pageSysCounts.reduce(function (a, b) { return a + b; }, 0) / pageSysCounts.length;
      pageVar = pageSysCounts.reduce(function (a, c) { return a + (c - pm) * (c - pm); }, 0) / pageSysCounts.length;
    }
    var lastPageFill = pages.length ? pages[pages.length - 1].systems.reduce(function (a, s) { return a + s.fill; }, 0) : 0;
    return {
      systemCount: systems.length,
      pageCount: pages.length,
      lineFillStd: Math.sqrt(variance),
      pageSysStd: Math.sqrt(pageVar),
      lastPageFill: lastPageFill,
      meanBarsPerSystem: systems.reduce(function (a, s) { return a + s.measureCount; }, 0) / (systems.length || 1)
    };
  }

  // ---------- 提示小节(cue) ----------
  // 翻页休止之后的入口小节取前若干个带内容的小节作提示
  function buildCue(blocks, boundary, measures, maxCue) {
    maxCue = maxCue || 3;
    var cue = [];
    for (var i = boundary; i < blocks.length && cue.length < maxCue; i++) {
      var bl = blocks[i];
      if (bl.type === 'single') {
        cue.push({
          measure: bl.start,
          label: measures[bl.start].label || ('第' + (bl.start + 1) + '小节'),
          density: measures[bl.start].density,
          rehearsal: bl.rehearsal,
          meter: bl.meter
        });
      }
    }
    return cue;
  }

  // 全曲所有可行翻页边界(有序), 供修复时就近选择
  function feasibleBoundaries(blocks, measures, baseTempo, options) {
    var list = [];
    for (var b = 1; b < blocks.length; b++) {
      var ev = evaluateTurn(blocks, b, measures, baseTempo, options);
      if (ev.feasible) list.push({ boundary: b, window: ev.window });
    }
    return list;
  }

  // ---------- 主入口 ----------
  function typeset(score, rawOptions) {
    var options = Object.assign({}, DEFAULT_OPTIONS, rawOptions || {});
    var measures = score.measures || [];
    var baseTempo = score.tempo || 100;
    var diagnostics = [];

    // 1. MMR 合并
    var blocks = buildBlocks(measures, options);

    // 2. 初始系统切分
    var systems = breakSystems(blocks, options);
    systems.forEach(function (s, i) { s.systemIndex = i; });

    var forcedBreak = {};   // block 下标 -> 强制另起一行
    var forcedBlank = {};   // block 下标 -> 允许在此后插空白页
    var pages, turns;

    // 3. 分页 + 修复的收敛循环:
    //    DP 分页若仍在某区域找不到可行边界, 就在该区域内最近的可行休止处重切系统,
    //    实在没有长休止(如连续急板)才允许在最长休止后插空白页。
    var guard = 0;
    var plan;
    var feasibleList = feasibleBoundaries(blocks, measures, baseTempo, options);
    while (guard < 5) {
      guard++;
      plan = planPages(systems, blocks, measures, baseTempo, options, forcedBlank);
      pages = plan.pages;
      turns = plan.turns;
      if (!plan.infeasibleTurns.length) break;

      var progressed = false;
      // 记录每个坏翻页点所在物理页覆盖的 block 区间, 在该区间邻近找可行边界
      plan.infeasibleTurns.forEach(function (t) {
        var target = t.boundary;
        // 找到该翻页点属于哪一页, 取这一页系统覆盖的 block 范围
        var pageIdx = t.afterPage - 1;
        var page = pages[pageIdx];
        var lo = 0, hi = blocks.length - 1;
        if (page && page.systems.length) {
          lo = page.systems[0].firstBlock;
          hi = page.systems[page.systems.length - 1].lastBlock;
        }
        // 在 [lo-2, hi+2] 范围内挑距离 target 最近的可行边界
        var near = null;
        feasibleList.forEach(function (f) {
          if (f.boundary < lo - 2 || f.boundary > hi + 2) return;
          var d = Math.abs(f.boundary - target);
          if (!near || d < near.distance) near = { boundary: f.boundary, distance: d, window: f.window, feasible: true };
        });
        if (near) {
          if (!forcedBreak[near.boundary]) {
            forcedBreak[near.boundary] = true;
            progressed = true;
          }
        } else {
          // 全曲没有任何够长的休止: 找最长的, 允许在它后面插空白页并告警
          var longest = findLongestRestNear(blocks, target, measures, baseTempo, options, blocks.length);
          if (longest && longest.boundary > 0 && longest.boundary < blocks.length) {
            forcedBreak[longest.boundary] = true;
            forcedBlank[longest.boundary] = true;
            progressed = true;
            diagnostics.push({
              level: 'warn',
              text: 'm.' + (blocks[longest.boundary] ? blocks[longest.boundary].start + 1 : longest.boundary + 1) +
                    ' 附近最长休止仅 ' + longest.window.total.toFixed(1) +
                    's, 已在其后插入空白页, 请人工确认'
            });
          } else {
            diagnostics.push({
              level: 'warn',
              text: 'm.' + (blocks[target] ? blocks[target].start + 1 : target + 1) +
                    ' 附近无任何休止可用于翻页, 需人工处理'
            });
          }
        }
      });

      if (!progressed) break;
      systems = breakSystems(blocks, options, forcedBreak);
      systems.forEach(function (s, i) { s.systemIndex = i; });
    }

    // 最终仍残留的不可行翻页点: 明确告警(没有休止就无法保证, 属于数据层面的硬约束)
    plan = planPages(systems, blocks, measures, baseTempo, options, forcedBlank);
    pages = plan.pages;
    turns = plan.turns;
    var residual = turns.filter(function (t) { return !t.evaluation.feasible; });
    residual.forEach(function (t) {
      var measureNo = blocks[t.boundary] ? blocks[t.boundary].start + 1 : t.boundary + 1;
      diagnostics.push({
        level: 'warn',
        text: '翻页点 m.' + measureNo + ' 无法自动满足: ' + t.evaluation.reason
      });
    });
    if (!residual.length && guard > 1) {
      diagnostics.push({
        level: 'info',
        text: '已通过调整各行小节数' + (pages.some(function (p) { return p.blank; }) ? '并插入空白页' : '') +
              ' 使全部 ' + turns.length + ' 处翻页落在足够长的休止上'
      });
    }
    var blankCount = pages.filter(function (p) { return p.blank; }).length;
    if (blankCount > 0) {
      diagnostics.push({
        level: 'warn',
        text: '检测到连续无足够休止的段落, 共插入 ' + blankCount +
              ' 张空白页(演奏者在该页处翻两次谱), 总页数增加到 ' + pages.length + ' 页'
      });
    }

    // 5. 提示小节
    turns.forEach(function (turn) {
      turn.cue = buildCue(blocks, turn.boundary, measures, 3);
      var sys = findSystemEndingAt(pages, turn.boundary);
      turn.systemIndex = sys ? sys.systemIndex : null;
    });

    // 6. 长 MMR(>=8 小节)即使不翻页也给入口提示
    blocks.forEach(function (bl, blockIdx) {
      if (bl.type === 'mmr' && bl.count >= 8) {
        // 已有翻页点落在该 MMR 的边界上(MMR 前 或 MMR 后), 就不必重复给提示
        var covered = turns.some(function (t) {
          return t.boundary === blockIdx || t.boundary === blockIdx + 1;
        });
        if (!covered) {
          // 提示 MMR 之后的入口: 下一个 block 的位置
          bl.entryCue = buildCue(blocks, blockIdx + 1, measures, 2);
        }
      }
    });

    var metrics = scoreLayout(
      systems,
      pages.filter(function (p) { return !p.blank; }),
      options
    );

    return {
      score: score,
      options: options,
      blocks: blocks,
      systems: systems,
      pages: pages,
      turns: turns,
      metrics: metrics,
      diagnostics: diagnostics
    };
  }

  function findSystemEndingAt(pages, boundary) {
    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      for (var j = 0; j < p.systems.length; j++) {
        if (p.systems[j].lastBlock === boundary - 1) return p.systems[j];
      }
    }
    return null;
  }

  function collectTurns(pages, blocks, measures, baseTempo, options) {
    var turns = [];
    var seen = {};
    for (var i = 0; i < pages.length - 1; i++) {
      var p = pages[i];
      if (p.blank || !p.systems.length) continue;
      var next = pages[i + 1];
      if (next.blank) continue; // 翻到空白页不占演奏休止约束
      var lastSys = p.systems[p.systems.length - 1];
      var boundary = lastSys.lastBlock + 1;
      if (boundary >= blocks.length || seen[boundary]) continue;
      seen[boundary] = true;
      turns.push({
        boundary: boundary,
        afterPage: i + 1,
        evaluation: evaluateTurn(blocks, boundary, measures, baseTempo, options)
      });
    }
    return turns;
  }

  function findLongestRestNear(blocks, target, measures, baseTempo, options, radius) {
    var best = null;
    for (var b = Math.max(1, target - radius); b <= Math.min(blocks.length - 1, target + radius); b++) {
      var ev = evaluateTurn(blocks, b, measures, baseTempo, options);
      if (ev.window.total > 0 && (!best || ev.window.total > best.window.total)) {
        best = { boundary: b, feasible: ev.feasible, distance: Math.abs(b - target), window: ev.window };
      }
    }
    return best;
  }

  return {
    typeset: typeset,
    buildBlocks: buildBlocks,
    breakSystems: breakSystems,
    planPages: planPages,
    restWindowAtBoundary: restWindowAtBoundary,
    evaluateTurn: evaluateTurn,
    measureSeconds: measureSeconds,
    DEFAULT_OPTIONS: DEFAULT_OPTIONS
  };
});
