/* Vue 应用: 数据绑定、参数响应式重排、谱面渲染辅助 */
(function () {
  'use strict';
  var { createApp, reactive, computed, ref } = Vue;

  createApp({
    setup: function () {
      var engine = window.PartEngine;
      var sample = window.PartSample;

      var score = reactive(JSON.parse(JSON.stringify(sample)));
      var importText = ref(JSON.stringify(sample.measures.slice(0, 8), null, 1));
      var importError = ref('');

      var opts = reactive(Object.assign({}, engine.DEFAULT_OPTIONS));

      // 响应式重排: score 或 opts 变化即重新计算
      var result = computed(function () {
        return engine.typeset(score, opts);
      });

      var blankPageCount = computed(function () {
        return result.value.pages.filter(function (p) { return p.blank; }).length;
      });

      function loadSample() {
        var fresh = JSON.parse(JSON.stringify(sample));
        replaceScore(fresh);
        importText.value = JSON.stringify(fresh.measures, null, 1);
        importError.value = '';
      }

      // 造一段天然“难翻页”的连续急板: 几乎没有长休止, 逼引擎插空白页
      function loadDemoRest() {
        var measures = [];
        for (var i = 1; i <= 40; i++) {
          var rest = (i % 9 === 0); // 每 9 小节才 1 小节休止
          measures.push({
            no: i,
            label: 'm.' + i,
            density: rest ? 0 : (7 + (i % 3)),
            meter: '2/4',
            rest: rest,
            rehearsal: (i === 1 ? 'A' : (i === 21 ? 'B' : null)),
            meterChange: i === 1 || i === 21,
            tempo: 168
          });
        }
        var demo = {
          title: '急板练习(极端翻页测试)',
          part: '长笛 (Flute)',
          composer: '测试数据',
          tempo: 168,
          timeSignature: '2/4',
          measures: measures
        };
        replaceScore(demo);
        importText.value = JSON.stringify(measures, null, 1);
        importError.value = '';
      }

      function replaceScore(fresh) {
        // 清空再写, 保持响应式
        Object.keys(score).forEach(function (k) { delete score[k]; });
        Object.assign(score, fresh);
      }

      function importJson() {
        try {
          var data = JSON.parse(importText.value);
          var measures = Array.isArray(data) ? data : data.measures;
          if (!Array.isArray(measures) || !measures.length) {
            throw new Error('JSON 必须是小节数组, 或含 measures 字段的对象');
          }
          var normalized = measures.map(function (m, i) {
            return {
              no: m.no || i + 1,
              label: m.label || ('m.' + (m.no || i + 1)),
              density: Number(m.density) || 0,
              meter: m.meter || '4/4',
              rest: m.density === 0 || m.rest === true,
              rehearsal: m.rehearsal || null,
              meterChange: m.meterChange === true || (i > 0 && m.meter && measures[i - 1].meter && m.meter !== measures[i - 1].meter),
              tempo: m.tempo || null
            };
          });
          var base = Array.isArray(data) ? {} : data;
          replaceScore(Object.assign({}, base, { measures: normalized }));
          importError.value = '';
        } catch (err) {
          importError.value = '导入失败: ' + err.message;
        }
      }

      function exportJson() {
        importText.value = JSON.stringify(score.measures, null, 1);
      }

      // ---- 渲染辅助 ----
      function noteCount(bl) {
        var d = bl.measures[0].density;
        return Math.max(1, Math.round(d * 1.4)); // 视觉上密度->音符点数
      }
      function barWidth(bl) {
        if (bl.type === 'mmr') return Math.min(150, 60 + bl.count * 6);
        return 30 + (bl.measures[0].density || 0) * 7;
      }
      function mmrSeconds(bl) {
        return bl.measures.reduce(function (sum, m) {
          return sum + engine.measureSeconds(m, score.tempo);
        }, 0);
      }

      // 某系统是否是某实体页的最后一行(即存在翻页)
      function isTurnEnd(sys, pageIdx) {
        return result.value.turns.some(function (t) { return t.systemIndex === sys.systemIndex; });
      }
      function turnAt(sys) {
        var t = result.value.turns.find(function (x) { return x.systemIndex === sys.systemIndex; });
        return t ? t.evaluation : { feasible: false, window: { total: 0 } };
      }
      function cueFor(sys, pageIdx) {
        var t = result.value.turns.find(function (x) { return x.systemIndex === sys.systemIndex; });
        return t ? t.cue : null;
      }
      function turnMeasure(t) {
        var blk = result.value.blocks[t.boundary];
        return blk ? blk.start + 1 : '?';
      }
      // 物理页码(空白页也编号)
      function physicalNo(idx) { return idx + 1; }

      return {
        score: score, opts: opts, result: result, blankPageCount: blankPageCount,
        importText: importText, importError: importError,
        loadSample: loadSample, loadDemoRest: loadDemoRest,
        importJson: importJson, exportJson: exportJson,
        noteCount: noteCount, barWidth: barWidth, mmrSeconds: mmrSeconds,
        isTurnEnd: isTurnEnd, turnAt: turnAt, cueFor: cueFor,
        turnMeasure: turnMeasure, physicalNo: physicalNo
      };
    }
  }).mount('#app');
})();
