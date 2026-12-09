const api = require('../../utils/api');

const META = [
  { key: 'in', name: '入库', color: 'bar-in' },
  { key: 'consume', name: '消耗', color: 'bar-consume' },
  { key: 'nearExpiryConsumed', name: '临期消耗', color: 'bar-near' },
  { key: 'discard', name: '丢弃', color: 'bar-discard' },
  { key: 'adjust', name: '盘点调整', color: 'bar-adjust' },
];
const LABEL_MAP = Object.fromEntries(META.map(m => [m.key, m.name]));
const formatUnits = b => b ? Object.entries(b.units || {}).map(([u, n]) => n + ' ' + u).join('、') || '0' : '暂无完整记录';

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    days: 7,
    report: null,
    totals: [],
    ratio: null,
    chartDays: [],
    daily: [],
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  period(e) {
    if (this.data.loading) return;
    this.setData({ days: Number(e.currentTarget.dataset.days) });
    this.refresh();
  },
  refresh() {
    return api.load(this, async () => {
      const r = await api.call('report.summary', { days: this.data.days });
      const rawCounts = META.map(m => (r.totals && r.totals[m.key] ? r.totals[m.key].count : 0));
      const maxCount = Math.max(1, ...rawCounts);
      const totals = META.map(m => {
        const bucket = r.totals ? r.totals[m.key] : null;
        const count = bucket ? bucket.count : null;
        return {
          key: m.key,
          name: m.name,
          color: m.color,
          count,
          pct: count ? Math.max(6, Math.round((count / maxCount) * 100)) : 0,
          text: formatUnits(bucket),
        };
      });

      const consumeCnt = (r.totals && r.totals.consume && r.totals.consume.count) || 0;
      const discardCnt = (r.totals && r.totals.discard && r.totals.discard.count) || 0;
      const nearCnt = (r.totals && r.totals.nearExpiryConsumed && r.totals.nearExpiryConsumed.count) || 0;
      const outcomeTotal = consumeCnt + discardCnt;
      const consumePct = outcomeTotal > 0 ? Math.round((consumeCnt / outcomeTotal) * 100) : 0;
      const periodLabel = this.data.days === 30 ? '近 30 天' : '近 7 天';
      let grade = '表现很棒';
      let tone = 'ok';
      let headline = '大部分食材都在新鲜期吃完啦，继续保持。';
      if (discardCnt === 0 && nearCnt > 0) {
        grade = '零浪费';
        tone = 'ok';
        headline = periodLabel + '零丢弃，已优先救回 ' + nearCnt + ' 份临期食材。';
      } else if (discardCnt === 0) {
        grade = '零丢弃';
        tone = 'ok';
        headline = periodLabel + '零丢弃，冰箱里的食材都被好好吃掉了。';
      } else if (consumePct >= 80) {
        grade = '利用率优秀';
        tone = 'ok';
        headline = nearCnt > 0
          ? '食材利用率很高，已优先消化 ' + nearCnt + ' 份临期食材。'
          : '绝大部分食材都在新鲜期消化，节奏很稳。';
      } else if (consumePct >= 60) {
        grade = '仍有空间';
        tone = 'warn';
        headline = '试试多用菜谱页的「优先清临期」，能进一步减少损耗。';
      } else {
        grade = '注意减损';
        tone = 'danger';
        headline = '丢弃占比偏高，建议少量勤买，优先安排快到期食材。';
      }
      const ratio = outcomeTotal > 0 ? {
        consumeCnt,
        discardCnt,
        nearCnt,
        outcomeTotal,
        consumePct,
        discardPct: 100 - consumePct,
        grade,
        tone,
        headline,
        periodLabel,
      } : null;

      const byDay = Array.isArray(r.byDay) ? r.byDay : [];
      const dayTotals = byDay.map(d => ['in', 'consume', 'discard', 'adjust'].reduce((sum, k) => sum + ((d[k] && d[k].count) || 0), 0));
      const maxDay = Math.max(1, ...dayTotals);
      const chartDays = byDay.slice(-10).map(d => {
        const inC = (d.in && d.in.count) || 0;
        const conC = (d.consume && d.consume.count) || 0;
        const disC = (d.discard && d.discard.count) || 0;
        const adjC = (d.adjust && d.adjust.count) || 0;
        const total = inC + conC + disC + adjC;
        return {
          date: d.date,
          shortDate: String(d.date || '').slice(5),
          total,
          inPct: Math.round((inC / maxDay) * 100),
          conPct: Math.round((conC / maxDay) * 100),
          disPct: Math.round((disC / maxDay) * 100),
          adjPct: Math.round((adjC / maxDay) * 100),
        };
      });

      const daily = [...byDay].reverse().map(d => ({
        date: d.date,
        text: ['in', 'consume', 'discard', 'adjust']
          .filter(k => d[k] && d[k].count)
          .map(k => LABEL_MAP[k] + ' ' + formatUnits(d[k]))
          .join('；') || '暂无记录',
      }));

      this.setData({ report: r, totals, ratio, chartDays, daily });
    });
  },
});
