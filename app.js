/* =====================================================================
   剧情分支编辑器 · Branch Studio
   纯前端 · 无依赖 · 单页应用
   ===================================================================== */
(function () {
  'use strict';

  /* ============================ 常量 ============================ */

  const NODE_W = 66;
  const BODY_LINE_LIMIT = 15;
  const GRID = 24;
  const PAN_BAND = 56;       // 画布边缘的触发范围，单位为屏幕 CSS 像素
  const PAN_SPEED = 320;     // 到达边界时每秒平移的最大像素数，不随缩放变化
  const STORE_KEY = 'branch-studio:autosave:v1';
  function preference(key,allowed) {
    try { const v=localStorage.getItem(key); if(allowed.includes(v)) return v; } catch {}
    return allowed[0];
  }
  function rememberAppearance(key,value) {
    try { localStorage.setItem(key,value); } catch { toast('本次选择已生效，无法保存到本机'); }
  }
  const systemLight=window.matchMedia('(prefers-color-scheme: light)');
  let appearance=preference('bs.theme',['dark','light','system']);
  let imagePaper=preference('bs.paper',['dark','white']);
  function applyAppearance() {
    document.documentElement.dataset.theme=appearance==='system'?(systemLight.matches?'light':'dark'):appearance;
  }
  systemLight.addEventListener('change',applyAppearance);
  applyAppearance();

  const TYPES = {
    start:     { label: '起点', color: '#3ddc97', multi: false, hasIn: true },
    scene:     { label: '场景', color: '#6aa6ff', multi: false, hasIn: true },
    choice:    { label: '选项', color: '#ffc247', multi: true,  hasIn: true },
    condition: { label: '条件', color: '#b48cff', multi: true,  hasIn: true },
    ending:    { label: '结局', color: '#ff6b8b', multi: false, hasIn: true },
    note:      { label: '备注', color: '#8a93a3', multi: false, hasIn: false }
  };

  /* ============================ 状态 ============================ */

  const S = {
    doc: null,
    view: { x: 0, y: 0, scale: 1 },
    sel: new Set(),        // 选中的节点 id
    selEdgeId: null,       // 选中的连线 id
    spaceDown: false,
    history: [],
    future: [],
    hoverTarget: null,     // 连线时悬停的目标节点
    initialized: false
  };

  let searchState = { query: '', ids: [], index: -1, ref: null };

  const el = {};

  /* ============================ 小工具 ============================ */

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));

  const uid = (p) => p + '_' + Math.random().toString(36).slice(2, 9);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // 只用 trim 判断是否为空，不改剧本里实际输入的文字和换行。
  function textBlock(cls, value) {
    if (!value || !value.trim()) return '';
    return '<div class="' + cls + '">' + esc(value).replace(/\r\n?|\n/g, '<br>') + '</div>';
  }

  function nodeById(id) {
    return S.doc.nodes.filter((n) => n.id === id)[0] || null;
  }

  function edgeById(id) {
    return S.doc.edges.filter((e) => e.id === id)[0] || null;
  }

  function singleNode() {
    if (S.selEdgeId || S.sel.size !== 1) return null;
    return nodeById(Array.from(S.sel)[0]);
  }

  function titleOf(n) {
    if (!n) return '未命名';
    return n.title || n.speaker || (TYPES[n.type] || TYPES.scene).label;
  }

  function nodeSearchText(n) {
    const parts = [n.title, n.speaker, n.text];
    const expressions = [];
    if (isSequence(n)) {
      const plan = sequencePlan(n);
      parts.push('连续选择', '连选 ' + plan.count + ' 轮', plan.variable?.name, '+1');
    }
    for (const expression of n.conditions || []) expressions.push(expression);
    if (n.type === 'condition') parts.push(...outPorts(n).map(p => p.label));
    for (const option of n.options || []) {
      parts.push(option.text, option.title, option.label, option.speaker, option.description);
      for (const key of Object.keys(option)) {
        const value = option[key];
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') parts.push(value);
      }
      if (isSequence(n)) continue; // 普通模式的规则仅保留，不参与连选。
      expressions.push(...(option.conditions || []));
      for (const effect of option.effects || []) {
        const variable = (S.doc.variables || []).find(v => v.id === effect.varId);
        parts.push(variable && variable.name, effectText(effect));
      }
    }
    for (const effect of n.effects || []) {
      const variable = (S.doc.variables || []).find(v => v.id === effect.varId);
      parts.push(variable && variable.name, effectText(effect));
    }
    for (const key of Object.keys(n)) {
      // 避免旧版出口文案和内部开关（如 fixed: false）命中布尔值搜索。
      if (key === 'yes' || key === 'no' || key === 'fixed' || key === 'hasOut') continue;
      const value = n[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') parts.push(value);
    }
    parts.push(...expressions.map(expressionText));
    return parts.filter(v => v != null).join('\n').toLocaleLowerCase();
  }

  function findSearchMatches(query) {
    const needle = String(query || '').trim().toLocaleLowerCase();
    return needle ? S.doc.nodes.filter(n => nodeSearchText(n).includes(needle)).map(n => n.id) : [];
  }

  function focusSearchResult(index) {
    if (!searchState.ids.length) return;
    searchState.index = (index + searchState.ids.length) % searchState.ids.length;
    const id = searchState.ids[searchState.index];
    selectNode(id, false);
    const node = el.nodes.querySelector('.node[data-id="' + CSS.escape(id) + '"]');
    if (node) {
      centerOn(id);
    }
    updateSearchStatus();
  }

  function updateSearchStatus() {
    scheduleMap();
    if (!searchState.ref) return;
    const status = searchState.ref.modal.querySelector('#node-search-status');
    if (status) status.textContent = searchState.ids.length ? (searchState.index + 1) + ' / ' + searchState.ids.length + ' 个节点' : '没有匹配的节点';
    searchState.ref.modal.querySelector('#node-search-prev').disabled = !searchState.ids.length;
    searchState.ref.modal.querySelector('#node-search-next').disabled = !searchState.ids.length;
  }

  function closeNodeSearch() {
    if (!searchState.ref) return;
    searchState.ref.close();
  }

  function openNodeSearch() {
    if (searchState.ref) {
      const input = searchState.ref.modal.querySelector('#node-search-input');
      input.focus(); input.select(); return;
    }
    const dock = $('#search-dock');
    if (!dock) return;
    dock.hidden = false;
    dock.innerHTML = '<span class="search-dock-label">搜索节点</span><input id="node-search-input" type="search" autocomplete="off" placeholder="文本、条件、操作…" aria-label="搜索节点中的所有文本"><span class="node-search-status" id="node-search-status" aria-live="polite">输入内容开始搜索</span><button class="btn icon" id="node-search-prev" title="上一个结果 (↑)">↑</button><button class="btn icon" id="node-search-next" title="下一个结果 (↓)">↓</button><button class="btn icon" id="node-search-close" title="关闭搜索 (Esc)">×</button>';
    const ref = { modal: dock, close: function () { dock.hidden = true; dock.replaceChildren(); searchState.ref = null; scheduleMap(); } };
    searchState.ref = ref;
    const input = ref.modal.querySelector('#node-search-input');
    function refresh() {
      searchState.query = input.value;
      searchState.ids = findSearchMatches(searchState.query);
      searchState.index = -1;
      if (searchState.ids.length) focusSearchResult(0);
      else updateSearchStatus();
    }
    input.addEventListener('input', refresh);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); focusSearchResult(searchState.index + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); focusSearchResult(searchState.index - 1); }
    });
    ref.modal.querySelector('#node-search-prev').addEventListener('click', function () { focusSearchResult(searchState.index - 1); input.focus(); });
    ref.modal.querySelector('#node-search-next').addEventListener('click', function () { focusSearchResult(searchState.index + 1); input.focus(); });
    ref.modal.querySelector('#node-search-close').addEventListener('click', closeNodeSearch);
    updateSearchStatus();
    setTimeout(function () { input.focus(); }, 0);
  }

  // 仅格式化界面文字；布尔值、表单值和连线端口 ID 保持原格式。
  function valueText(value) {
    return typeof value === 'boolean' ? (value ? 'True' : 'False') : String(value);
  }

  function booleanOptions(selected) {
    return [true, false].map(value => '<option value="' + value + '"' +
      (value === selected ? ' selected' : '') + '>' + valueText(value) + '</option>').join('');
  }

  // 连选只保存每轮的加分项 ID，不存重复的选项列表、矩阵或预览进度。
  const MAX_ROUNDS = 32;
  function isSequence(n) {
    return n?.type === 'choice' && n.sequence?.enabled === true;
  }

  function normalizeSequence(raw, options, variables) {
    const available = new Set(options.map(o => o.id));
    const answers = raw.answers.slice(0, MAX_ROUNDS).map(id => available.delete(id) ? id : '');
    while (answers.length < 2) answers.push('');
    return {
      enabled: raw.enabled === true, expanded: raw.expanded === true,
      varId: variables.some(v => v.id === raw.varId && v.type === 'integer') ? raw.varId : '',
      answers
    };
  }

  function sequencePlan(n) {
    const {answers, varId} = n.sequence;
    const variable = S.doc.variables.find(v => v.id === varId && v.type === 'integer');
    const options = new Map(n.options.map(o => [o.id, o]));
    const winners = answers.map(id => options.get(id));
    const rounds = new Map();
    const sizes = winners.map((winner, i) => {
      const size = options.size - rounds.size;
      if (winner) rounds.set(winner.id, i);
      return size;
    });
    const missing = winners.findIndex(o => !o);
    const problem = !variable ? '请选择整数计分变量' : options.size < answers.length ? '请再添加 ' + (answers.length - options.size) + ' 个选项' :
      missing >= 0 ? '请设置第 ' + (missing + 1) + ' 轮的加分选项' : '';
    // 不论玩家选了哪一项，下一轮隐藏的都是上一轮的加分项。
    const visible = (o, i) => !rounds.has(o.id) || rounds.get(o.id) >= i;
    return { count: answers.length, variable, winners, sizes, visible, problem };
  }

  function sequenceExit(n) {
    return '选完 ' + n.sequence.answers.length + ' 轮';
  }

  /* 一个节点的所有「输出端口」 */
  function outPorts(n) {
    if (!n) return [];
    if (n.type === 'start' || n.type === 'scene') return [{ port: 'out', label: '' }];
    if (n.type === 'ending' && n.hasOut) return [{ port: 'out', label: '继续' }];
    if (n.type === 'choice') {
      if (isSequence(n)) return [{ port: 'out', label: sequenceExit(n) }];
      return (n.options || []).map((o) => ({ port: o.id, label: o.text }));
    }
    if (n.type === 'condition') {
      return [
        { port: 'yes', label: valueText(true) },
        { port: 'no', label: valueText(false) }
      ];
    }
    return [];
  }

  function hasInPort(n) {
    return !!(n && n.type !== 'note');
  }

  function canLink(from, to) {
    return !!from && hasInPort(to) && (from.id !== to.id || (from.type === 'choice' && !isSequence(from)));
  }

  function edgeFromPort(nodeId, port, doc = S.doc) {
    return doc.edges.find((e) => e.from === nodeId && e.fromPort === port) || null;
  }

  /* ============================ 文档模型 ============================ */

  function makeNode(type, x, y, patch) {
    const n = {
      id: uid('n'),
      type: type,
      x: Math.round(x),
      y: Math.round(y),
      w: NODE_W,
      title: '',
      speaker: '',
      text: '',
      fixed: false,
      options: [],
      hasOut: false,
      yes: '是',
      no: '否'
    };
    if (type === 'choice') {
      n.options = [
        { id: uid('o'), text: '选项 A', effects:[], conditions:[] },
        { id: uid('o'), text: '选项 B', effects:[], conditions:[] }
      ];
    }
    if (patch) Object.keys(patch).forEach((k) => { n[k] = patch[k]; });
    return n;
  }

  function blankDoc() {
    const n = makeNode('start', 120, 240, { title: '序章' });
    return {
      version: 1,
      variables: [],
      title: '未命名剧本',
      author: '',
      desc: '',
      nodes: [n],
      edges: []
    };
  }

  function demoDoc() {
    const s = makeNode('start', 0, 0, { title: '序章', text: '四月的风把樱花吹进教室的窗户，落在摊开的课本上。' });
    const q = makeNode('scene', 0, 0, {
      title: '天台 · 放学后',
      speaker: '我',
      text: '她背对着夕阳站着，手里还攥着一封没送出去的信。风把裙角吹得发皱。'
    });
    const c = makeNode('choice', 0, 0, {
      title: '她的问题',
      text: '「你……会一直留在这里吗？」她的声音很轻，像是怕被风吹散。'
    });
    c.options = [
      { id: uid('o'), text: '会，我会一直在。' },
      { id: uid('o'), text: '以后的事，谁知道呢。' },
      { id: uid('o'), text: '……（沉默地看着她）' }
    ];

    const a = makeNode('scene', 0, 0, {
      title: '天台 · 光',
      speaker: '她',
      text: '她愣了一下，然后笑起来。眼睛里有光，比夕阳还亮。'
    });
    const b = makeNode('scene', 0, 0, {
      title: '天台 · 折信',
      speaker: '她',
      text: '她低下头，把那封信仔细折好，放回口袋。「嗯，也是。」'
    });
    const d = makeNode('scene', 0, 0, {
      title: '天台 · 风',
      speaker: '旁白',
      text: '风从两人之间穿过。那句没出口的话，就这么被带走了。'
    });

    const ea = makeNode('ending', 0, 0, { title: 'TRUE END · 樱花色的答案', text: '那年春天之后，天台上多了一个两个人的约定。' });
    const eb = makeNode('ending', 0, 0, { title: 'NORMAL END · 折好的信', text: '信没有送出去。但你们还是并排走下了楼梯。' });
    const ed = makeNode('ending', 0, 0, { title: 'BAD END · 沉默的天台', text: '很多年后你才明白，那天她其实在等一句话。' });

    const nodes = [s, q, c, a, b, d, ea, eb, ed];
    const edges = [
      { id: uid('e'), from: s.id, fromPort: 'out', to: q.id, label: '' },
      { id: uid('e'), from: q.id, fromPort: 'out', to: c.id, label: '' },
      { id: uid('e'), from: c.id, fromPort: c.options[0].id, to: a.id, label: '' },
      { id: uid('e'), from: c.id, fromPort: c.options[1].id, to: b.id, label: '' },
      { id: uid('e'), from: c.id, fromPort: c.options[2].id, to: d.id, label: '' },
      { id: uid('e'), from: a.id, fromPort: 'out', to: ea.id, label: '' },
      { id: uid('e'), from: b.id, fromPort: 'out', to: eb.id, label: '' },
      { id: uid('e'), from: d.id, fromPort: 'out', to: ed.id, label: '' }
    ];

    const doc = {
      version: 1,
      variables: [],
      title: '樱花色的答案',
      author: '示例',
      desc: '一个三选项三结局的小样例：从起点出发，经过一个场景、一个选择、三个分支，最后收束到三个结局。',
      nodes: nodes,
      edges: edges
    };
    // 仅在创建示例时按本机字体和实际卡片尺寸排一次，首次保存前就有正确的坐标。
    const layer = document.createElement('div');
    layer.className = 'nodes';
    layer.style.cssText = 'visibility:hidden;pointer-events:none';
    layer.innerHTML = nodes.map(n => nodeHTML(n, doc)).join('');
    document.body.appendChild(layer);
    try {
      const sizes = Object.create(null);
      for (const card of layer.children) sizes[card.dataset.id] = { w:card.offsetWidth, h:card.offsetHeight };
      const { positions } = computeLayoutPositions(nodes, edges, sizes, 'tree', NODE_W, 4);
      for (const n of nodes) Object.assign(n, positions[n.id]);
    } finally { layer.remove(); }
    return doc;
  }

  /* ============================ 文档规范化 ============================ */

  // 分组只组织变量，不改变变量 ID、求值顺序或作用域。无组的旧文档不补写字段。
  function normalizeVariableGroups(raw) {
    const seen = new Set();
    const groups = [];
    for (const g of Array.isArray(raw) ? raw : []) {
      if (typeof g?.id !== 'string' || !g.id || seen.has(g.id) || typeof g.name !== 'string' || !g.name.trim()) continue;
      seen.add(g.id);
      groups.push({id:g.id, name:g.name.trim()});
    }
    return groups;
  }

  function normalizeVariables(raw, groups = []) {
    const validGroups = new Set(groups.map(g => g.id));
    const seen = new Set();
    return (Array.isArray(raw) ? raw : []).filter(v => v && typeof v === 'object').map(v => {
      const id = typeof v.id === 'string' && v.id ? v.id : uid('v');
      if (seen.has(id)) return null;
      seen.add(id);
      const type = v.type === 'boolean' ? 'boolean' : 'integer';
      return {id, name:typeof v.name === 'string' ? v.name : '变量', type,
        initial:type === 'boolean' ? v.initial === true : (Number.isFinite(Number(v.initial)) ? Math.trunc(Number(v.initial)) : 0),
        ...(validGroups.has(v.groupId) ? {groupId:v.groupId} : {}),
        ...(typeof v.note === 'string' && v.note.trim() ? {note:v.note} : {})};
    }).filter(Boolean);
  }

  function normalizeExpression(raw, variables) {
    if (!raw || typeof raw !== 'object' || !variables.some(v=>v.id===raw.varId)) return null;
    const v = variables.find(x=>x.id===raw.varId), ops = v.type==='boolean' ? ['==','!='] : ['==','!=','>','>=','<','<='];
    if (!ops.includes(raw.op)) return null;
    if (v.type==='boolean' && raw.value!==true && raw.value!==false) return null;
    return {varId:v.id,op:raw.op,value:v.type==='boolean' ? raw.value===true : (Number.isFinite(Number(raw.value)) ? Math.trunc(Number(raw.value)) : 0)};
  }

  // 条件节点保留一维条件数组；join:'or' 表示当前条件开启一个新的 OR 组，
  // 未标记的相邻条件默认为 AND。这样可以自然表达 (A && B) || C，且旧项目
  // 只有条件数组时仍然保持原来的“全部满足”语义。
  function normalizeConditionList(raw, variables) {
    const out = [];
    let pendingOr = false;
    (Array.isArray(raw) ? raw : []).forEach(item => {
      const startsOr = out.length > 0 && item && item.join === 'or';
      const expr = normalizeExpression(item, variables);
      if (!expr) {
        if (startsOr) pendingOr = true;
        return;
      }
      if (out.length && (startsOr || pendingOr)) expr.join = 'or';
      out.push(expr);
      pendingOr = false;
    });
    return out;
  }

  // 选项条件始终是同一组 AND；边界处剥离异常的 join 标记。
  function normalizeOptionConditions(raw, variables) {
    return (Array.isArray(raw) ? raw : []).map(x => normalizeExpression(x, variables)).filter(Boolean);
  }

  function filterConditionList(raw, keep) {
    const out = [];
    let pendingOr = false;
    (Array.isArray(raw) ? raw : []).forEach((expr, index) => {
      if (!expr) return;
      const startsOr = index > 0 && expr.join === 'or';
      if (!keep(expr, index)) {
        if (startsOr) pendingOr = true;
        return;
      }
      const next = {...expr};
      if (out.length && (startsOr || pendingOr)) next.join = 'or';
      else delete next.join;
      out.push(next);
      pendingOr = false;
    });
    return out;
  }

  function normalizeEffects(raw, variables) {
    return (Array.isArray(raw) ? raw : []).filter(x=>x && typeof x==='object').map(x=>{
      const v=variables.find(y=>y.id===x.varId); if(!v) return null;
      if(v.type==='boolean') return x.op==='toggle' ? {varId:v.id,op:'toggle'} : x.op==='set' && typeof x.value==='boolean' ? {varId:v.id,op:'set',value:x.value} : null;
      if(!['add','set'].includes(x.op) || !Number.isFinite(Number(x.value))) return null;
      return {varId:v.id,op:x.op,value:Math.trunc(Number(x.value))};
    }).filter(Boolean);
  }

  function testExpression(expr, values) {
    if (!expr) return true;
    const a=values[expr.varId], b=expr.value;
    return expr.op==='==' ? a===b : expr.op==='!=' ? a!==b : expr.op==='>' ? a>b :
      expr.op==='>=' ? a>=b : expr.op==='<' ? a<b : expr.op==='<=' ? a<=b : false;
  }

  function applyEffects(effects, values) {
    (effects || []).forEach(effect=>{
      if (effect.op==='toggle') values[effect.varId]=!values[effect.varId];
      else if(effect.op==='add') values[effect.varId]=Math.trunc((Number(values[effect.varId])||0)+effect.value);
      else if(effect.op==='set') values[effect.varId]=effect.value;
    });
  }

  function normalizeDoc(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('不是有效的剧本文件');
    if (!Array.isArray(raw.nodes)) throw new Error('缺少 nodes 数组');
    const variableGroups = normalizeVariableGroups(raw.variableGroups);
    const doc = {
      version: 1,
      gapRight: validSpacing(raw.gapRight), gapDown: validSpacing(raw.gapDown),
      vertical: raw.vertical === true, elbow: raw.elbow === true,
      layoutMode: raw.layoutMode === 'tree' ? 'tree' : 'smart',
      title: typeof raw.title === 'string' ? raw.title : '未命名剧本',
      author: typeof raw.author === 'string' ? raw.author : '',
      desc: typeof raw.desc === 'string' ? raw.desc : '',
      variableGroups,
      variables: normalizeVariables(raw.variables, variableGroups),
      nodes: [],
      edges: []
    };
    const ids = new Set();
    raw.nodes.forEach((n0, i) => {
      if (!n0 || typeof n0 !== 'object') return;
      const type = TYPES[n0.type] ? n0.type : 'scene';
      const id = typeof n0.id === 'string' && n0.id && !ids.has(n0.id) ? n0.id : uid('n');
      ids.add(id);
      const n = makeNode(type, n0.x===0 ? 0 : Number(n0.x) || 80 + i * 40, n0.y===0 ? 0 : Number(n0.y) || 80 + i * 30);
      n.id = id;
      n.w = NODE_W;
      n.title = typeof n0.title === 'string' ? n0.title : '';
      n.speaker = typeof n0.speaker === 'string' ? n0.speaker : '';
      n.text = typeof n0.text === 'string' ? n0.text : '';
      n.fixed = n0.fixed === true;
      n.hasOut = type === 'ending' && n0.hasOut === true;
      if (type === 'ending') n.effects = normalizeEffects(n0.effects, doc.variables);
      if (type === 'condition') {
        const source = Array.isArray(n0.conditions) ? n0.conditions : (n0.condition ? [n0.condition] : []);
        n.conditions = normalizeConditionList(source, doc.variables);
      }
      if (type === 'choice') {
        const opts = Array.isArray(n0.options) ? n0.options : [];
        n.options = opts.filter((o) => o && typeof o === 'object').map((o) => ({
          id: typeof o.id === 'string' && o.id ? o.id : uid('o'),
          text: typeof o.text === 'string' ? o.text : '',
          effects: normalizeEffects(o.effects, doc.variables),
          conditions: normalizeOptionConditions(o.conditions, doc.variables)
        }));
        if (n.options.length < 1) {
          n.options = [{ id: uid('o'), text: '选项 A', effects:[], conditions:[] }, { id: uid('o'), text: '选项 B', effects:[], conditions:[] }];
        }
        if (Array.isArray(n0.sequence?.answers)) {
          n.sequence = normalizeSequence(n0.sequence, n.options, doc.variables);
        }
      }
      doc.nodes.push(n);
    });
    if (!doc.nodes.length) doc.nodes.push(makeNode('start', 120, 240, { title: '序章' }));

    const sequenceOutputs = new Set();
    const byId = {};
    doc.nodes.forEach((n) => { byId[n.id] = n; });
    (Array.isArray(raw.edges) ? raw.edges : []).forEach((e0) => {
      if (!e0 || typeof e0 !== 'object') return;
      const from = byId[e0.from];
      const to = byId[e0.to];
      if (!from || !to) return;
      if (!outPorts(from).some((p) => p.port === e0.fromPort)) return;
      if (!canLink(from, to)) return;
      if (isSequence(from)) {
        if (sequenceOutputs.has(from.id)) return;
        sequenceOutputs.add(from.id);
      }
      doc.edges.push({
        id: typeof e0.id === 'string' && e0.id ? e0.id : uid('e'),
        from: from.id,
        fromPort: e0.fromPort,
        to: to.id,
        ...(typeof e0.color==='string' && /^#[a-f\d]{6}$/i.test(e0.color) ? {color:e0.color} : {}),
        ...(e0.highlight===true ? {highlight:true} : {}),
        label: typeof e0.label === 'string' ? e0.label : ''
      });
    });
    const chapters = cleanChapters(raw.chapters, doc.nodes);
    if (chapters.length) doc.chapters = chapters;
    return doc;
  }

  /* 清掉指向已消失端口 / 节点的连线 */
  function pruneEdges() {
    const before = S.doc.edges.length;
    S.doc.edges = S.doc.edges.filter((e) => {
      const from = nodeById(e.from);
      const to = nodeById(e.to);
      if (!from || !to) return false;
      if (!outPorts(from).some((p) => p.port === e.fromPort)) return false;
      if (!canLink(from, to)) return false;
      return true;
    });
    return before !== S.doc.edges.length;
  }

  /* ============================ 历史记录 ============================ */

  let commitTimer = null;

  function snapshot() {
    return JSON.stringify(S.doc);
  }

  function initHistory() {
    S.history = [snapshot()];
    S.future = [];
    updateUndoButtons();
  }

  /* 立即记录一次（结构性操作后调用） */
  function commitNow() {
    if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
    const s = snapshot();
    if (S.history[S.history.length - 1] === s) return;
    S.history.push(s);
    if (S.history.length > 90) S.history.shift();
    S.future = [];
    updateUndoButtons();
    autosave();
  }

  /* 输入类操作延迟记录，避免每次按键都进历史 */
  function commitSoon() {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = setTimeout(() => {
      commitTimer = null;
      commitNow();
    }, 550);
  }

  function updateUndoButtons() {
    if (!el.btnUndo) return;
    el.btnUndo.disabled = S.history.length < 2;
    el.btnRedo.disabled = S.future.length === 0;
  }

  function applySnapshot(str) {
    if (activeDrag) activeDrag.cancel();
    S.doc = normalizeDoc(JSON.parse(str));
    S.sel = new Set();
    S.selEdgeId = null;
    render();
    applyView();
  }

  function undo() {
    if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; commitNow(); }
    if (S.history.length < 2) return;
    S.future.push(S.history.pop());
    applySnapshot(S.history[S.history.length - 1]);
    updateUndoButtons();
    autosave();
  }

  function redo() {
    if (!S.future.length) return;
    const s = S.future.pop();
    S.history.push(s);
    applySnapshot(s);
    updateUndoButtons();
    autosave();
  }

  /* ============================ 存储后端 ============================ */
  /* 三种后端：
     host  —— 独立版 exe 里，走 WebView2 宿主桥，文件直接落进「文档\Branch Studio」
     fs    —— 浏览器里用 File System Access API 连到同一批文件（Chrome / Edge 支持）
     local —— 兜底：浏览器本地存储（老版本就是这套） */

  const DOC_PREFIX = 'bs:doc:';
  const IDX_KEY = 'bs:index:v2';

  /* 跟独立版 exe 里的宿主通信：window.chrome.webview 有时候是页面脚本跑起来
     之后才注入的，所以这里不缓存，用的时候再取，必要时等一下。 */
  const HOST = (function () {
    const pending = new Map();
    let seq = 0;
    let bound = false;

    function api() {
      const wv = (window.chrome && window.chrome.webview) ? window.chrome.webview : null;
      if (wv && !bound) {
        bound = true;
        wv.addEventListener('message', onMessage);
      }
      return wv;
    }

    function onMessage(ev) {
      let msg = ev.data;
      if (typeof msg === 'string') {
        try { msg = JSON.parse(msg); } catch (e) { return; }
      }
      if (msg?.davClosing) { Cloud.exit(); return; }
      if (msg?.setupSave) {
        saveForSetup(msg.setupSave);
        return;
      }
      if (msg?.updatePhase === 'install' && updateBusy) {
        const p = $('#update-progress'); if (p) { p.dataset.install='1'; p.textContent='正在安装，请确认 Windows 授权。完成后将自动重启。'; }
        return;
      }
      if (!msg || !msg.id) return;
      const p = pending.get(msg.id) || pending.get(Number(msg.id)) || pending.get(String(msg.id));
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.res(msg.data);
      else p.rej(new Error(msg.error || '宿主返回错误'));
    }

    return {
      available: function () { return !!api(); },

      /* 等宿主对象出现（最多 ms 毫秒） */
      wait: async function (ms) {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          if (api()) return true;
          await new Promise(function (r) { setTimeout(r, 50); });
        }
        return !!api();
      },

      call: function (cmd, args, timeoutMs) {
        return new Promise(function (res, rej) {
          const wv = api();
          if (!wv) { rej(new Error('没有宿主')); return; }
          /* id 一律用字符串：宿主那边是按字符串回传的 */
          const id = String(++seq);
          const timer = setTimeout(function () {
            pending.delete(id);
            rej(new Error('宿主没响应'));
          }, timeoutMs || 20000);
          pending.set(id, { res: res, rej: rej, timer: timer });
          try {
            wv.postMessage(JSON.stringify({ id: id, cmd: cmd, args: args || {} }));
          } catch (e) {
            clearTimeout(timer);
            pending.delete(id);
            rej(e);
          }
        });
      }
    };
  })();

  /* 浏览器里记住「上次连过的文件夹」，IndexedDB 能存句柄，localStorage 只能存字符串 */
  const IDB = (function () {
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        if (!window.indexedDB) { rej(new Error('浏览器不支持 IndexedDB')); return; }
        const req = indexedDB.open('branchstudio', 1);
        req.onupgradeneeded = function () { try { req.result.createObjectStore('kv'); } catch (e) { /* 已存在 */ } };
        req.onsuccess = function () { res(req.result); };
        req.onerror = function () { rej(req.error || new Error('IndexedDB 打不开')); };
      });
      return dbp;
    }
    function run(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          const r = fn(db.transaction('kv', mode).objectStore('kv'));
          r.onsuccess = function () { res(r.result); };
          r.onerror = function () { rej(r.error || new Error('IndexedDB 操作失败')); };
        });
      });
    }
    return {
      get: function (k) { return run('readonly', function (st) { return st.get(k); }); },
      set: function (k, v) { return run('readwrite', function (st) { return st.put(v, k); }); }
    };
  })();

  const FSAPI = {
    get supported() { return typeof window.showDirectoryPicker === 'function'; },
    dir: null,
    exportDir: null,

    async restore() {
      if (!this.supported) return null;
      try {
        const h = await IDB.get('dirHandle');
        if (!h) return null;
        let q = await h.queryPermission({ mode: 'readwrite' });
        if (q === 'prompt') q = await h.requestPermission({ mode: 'readwrite' });
        if (q === 'granted') { this.dir = h; return h; }
      } catch (e) { /* 用户没连过 */ }
      return null;
    },

    async pick(which) {
      const h = await window.showDirectoryPicker({ id: 'branchstudio-' + which, mode: 'readwrite', startIn: 'documents' });
      if (which === 'export') {
        this.exportDir = h;
      } else {
        this.dir = h;
        try { await IDB.set('dirHandle', h); } catch (e) { /* 存不进就每次重连 */ }
      }
      return h;
    },

    async need() {
      if (this.dir) return this.dir;
      const h = await this.restore();
      if (h) return h;
      throw new Error('还没连接文件夹');
    },

    async sub(name, create) {
      const d = await this.need();
      return d.getDirectoryHandle(name, { create: !!create });
    },

    async readText(file) {
      const d=await this.sub('projects',false), parts=file.split('/');
      const parent=parts.length===1?d:await d.getDirectoryHandle(parts[0]);
      return (await (await parent.getFileHandle(parts.at(-1))).getFile()).text();
    },

    async writeText(file, text) {
      const d = await this.sub('projects', true);
      const parts=file.split('/'); let parent=d;
      for(const part of parts.slice(0,-1)) parent=await parent.getDirectoryHandle(part,{create:true});
      const fh = await parent.getFileHandle(parts[parts.length-1], { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
    },

    async locate(id) {
      return (await this.listFiles()).find(f=>f.split('/').pop()===id+'.json');
    },
    async child(root,name) {
      try { return await root.getDirectoryHandle(name); }
      catch(e) { if(e.name==='NotFoundError') return null; if(e.name==='TypeMismatchError') return false; throw e; }
    },
    async marker(dir,key) {
      try { return await (await (await dir.getFileHandle(key)).getFile()).text(); }
      catch(e) { if(e.name==='NotFoundError') return null; throw e; }
    },
    async put(dir,name,data) {
      const w=await (await dir.getFileHandle(name,{create:true})).createWritable();
      await w.write(data); await w.close();
    },
    async relocate(root,src,name) {
      if(src.name===name) return src;
      const existing=await this.child(root,name);
      if(existing && await existing.isSameEntry(src)) return src;
      if(existing!==null) throw Error('目标目录已存在');
      // Local directory handles generally lack move(). Copy first; never recursively delete the source.
      const dest=await root.getDirectoryHandle(name,{create:true}), cleanup=[];
      const copy=async (from,to)=>{
        for await(const [key,h] of from.entries()) {
          if(h.kind==='directory') {
            await copy(h,await to.getDirectoryHandle(key,{create:true}));
            cleanup.push(()=>from.removeEntry(key));
          } else {
            const file=await h.getFile();
            await this.put(to,key,file);
            if((await (await to.getFileHandle(key)).getFile()).size!==file.size) throw Error('复制不完整：'+key);
            cleanup.push(async()=>{
              const now=await h.getFile();
              if(now.size!==file.size||now.lastModified!==file.lastModified) throw Error('文件已更改，保留原件：'+key);
              await from.removeEntry(key);
            });
          }
        }
      };
      await copy(src,dest);
      for(const remove of cleanup) await remove();
      await root.removeEntry(src.name);
      return dest;
    },
    async exportFolder(id,base,prev) {
      const root=this.exportDir || (prev?await this.child(await this.need(),'exports'):await this.sub('exports',true));
      if(!root) return;
      const marker='.branch-export-owner'; let src=null;
      for await(const h of root.values()) if(h.kind==='directory' && await this.marker(h,marker)===id) {src=h; break;}
      if(!src) {
        const old=prev||base,h=await this.child(root,old);
        if(h && await this.marker(h,marker)===null && await this.marker(h,'.branch-owner')===null) {
          const json=await this.marker(h,old+'.json');
          if(json!==null ? JSON.parse(json).id===id : (await h.getFileHandle(old+'.png').catch(()=>null)||await h.getFileHandle(old+'.svg').catch(()=>null))) src=h;
        }
      }
      if(!src && prev) return;
      let name=base;
      for(let i=2;;i++) {
        const found=await this.child(root,name);
        if(found===null||found && src && await found.isSameEntry(src)) break;
        name=base+' ('+i+')';
      }
      const dir=src?await this.relocate(root,src,name):await root.getDirectoryHandle(name,{create:true});
      if(await this.marker(dir,marker)===null) await this.put(dir,marker,id);
      return dir;
    },
    async writeProject(file) {
      if (await Store.folderDeleted(file.id)) throw Error('项目已在回收站');
      const root=await this.sub('projects',true), old=await this.locate(file.id);
      const base=folderName(file.title); let dir=base;
      const prev=old?.includes('/')?old.split('/')[0]:null;
      const src=prev && await root.getDirectoryHandle(prev);
      const owned=src && await this.marker(src,'.branch-owner')===file.id;
      if(owned && prev.startsWith(base) && /^ \(\d+\)$/.test(prev.slice(base.length))) dir=prev;
      for(let i=2;;i++) {
        if(old===dir+'/'+file.id+'.json') break;
        const found=await this.child(root,dir);
        if(found===null) break;
        if(found && src && await found.isSameEntry(src)) {dir=prev;break;}
        dir=base+' ('+i+')';
      }
      if(owned && prev!==dir) await this.relocate(root,src,dir);
      file._folder=dir;
      const path=dir+'/'+file.id+'.json';
      if(old!==path) await this.writeText(dir+'/.branch-owner',file.id);
      await this.writeText(path,JSON.stringify(file,null,2));
      if(old && old!==path && !owned) await this.removeProject(old,file.id,false);
      if(prev && prev!==dir) await this.exportFolder(file.id,dir,prev);
    },
    async removeProject(path,id,recursive=true) {
      if(!path) return;
      const root=await this.sub('projects',false);
      if(!path.includes('/')) return root.removeEntry(path);
      const [dir,name]=path.split('/');
      const h=await root.getDirectoryHandle(dir);
      const owned=await this.readText(dir+'/.branch-owner').catch(()=>null)===id;
      if(recursive && !owned) { await h.removeEntry(name); return; }
      if(owned && recursive) return root.removeEntry(dir,{recursive:true});
      await h.removeEntry(name);
      if(owned) await h.removeEntry('.branch-owner');
      await root.removeEntry(dir).catch(()=>{});
    },

    async listFiles() {
      const d = await this.sub('projects', false);
      const out = [];
      for await (const pair of d.entries()) {
        if (pair[1] && pair[1].kind === 'file' && /\.json$/i.test(pair[0])) out.push(pair[0]);
        if (pair[1] && pair[1].kind === 'directory') for await (const child of pair[1].entries()) if (child[1].kind==='file' && /\.json$/i.test(child[0])) {
          if(child[0].endsWith('.json')) out.unshift(pair[0]+'/'+child[0]);
        }
      }
      return out;
    },

    async writeExport(name, payload) {
      const d = this.exportDir || await this.sub('exports', true);
      const fh = await d.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      try {
        await w.write(payload.blob || payload.text || '');
        await w.close();
      } catch (err) {
        try { await w.abort(); } catch (_) { /* 可能已经关闭 */ }
        throw err;
      }
    }
  };

  function projectMeta(id, raw) {
    return {
      id: id,
      title: (raw && typeof raw.title === 'string' && raw.title) ? raw.title : '未命名剧本',
      updatedAt: Number(raw && raw.updatedAt) || 0,
      nodes: (raw && Array.isArray(raw.nodes)) ? raw.nodes.length : 0,
      edges: (raw && Array.isArray(raw.edges)) ? raw.edges.length : 0,
      folder: raw && raw._folder ? String(raw._folder) : id
    };
  }

  function byUpdated(a, b) {
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  }

  function folderName(title) {
    const s=safeFileName(title).replace(/[\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'')||'未命名剧本';
    return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)?'_'+s:s;
  }

  function validSpacing(v) {
    return Number.isFinite(v) && v<=1000 ? Math.max(3,v) : null;
  }
  function projectFile(doc, id) {
    return {
      version: 2,
      id: id,
      _folder: folderName(doc.title),
      title: doc.title || '未命名剧本',
      author: doc.author || '',
      desc: doc.desc || '',
      gapRight: validSpacing(doc.gapRight), gapDown: validSpacing(doc.gapDown),
      vertical: !!doc.vertical, elbow: !!doc.elbow,
      // 默认居中不写字段，避免旧项目仅因升级而改变同步摘要。
      ...(doc.layoutMode === 'tree' ? {layoutMode:'tree'} : {}),
      ...(doc.variableGroups?.length ? {variableGroups:doc.variableGroups} : {}),
      ...(doc.chapters?.length ? {chapters:doc.chapters} : {}),
      variables: doc.variables || [],
      nodes: doc.nodes,
      edges: doc.edges,
      updatedAt: Date.now()
    };
  }

  function newProjectId() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function timeNow() {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }

  const DAY=86400000, DAYS_KEY='bs:trash-days';
  function validDays(n) { return Number.isInteger(n) && n>=1 && n<=36500; }
  function trashDays() {
    try { const n=Number(localStorage.getItem(DAYS_KEY)); return validDays(n)?n:30; } catch { return 30; }
  }
  function expires(p) { return Number(p.deletedAt)+(validDays(p.days)?p.days:30)*DAY; }
  function retentionDialog() {
    const days=trashDays();
    const ref=openModal({title:'回收站保留时间',body:`<select class="layout-mode" id="keep-days" aria-label="保留时间" style="width:120px"><option value="1">1 天</option><option value="7">7 天</option><option value="30">30 天</option><option value="custom">自定义</option></select>
      <label id="custom-days"><input type="number" min="1" max="36500" value="${days}" required style="width:100px"> 天</label>
      <p class="proj-hint">仅影响之后移入回收站的项目。每个项目从移入时起单独计时。</p>`,footer:'<button class="btn" data-close>取消</button><button class="btn accent" id="save-days">保存</button>'});
    const select=$('#keep-days'), input=$('#custom-days input');
    select.value=[1,7,30].includes(days)?String(days):'custom';
    select.onchange=()=>{$('#custom-days').hidden=select.value!=='custom';}; select.onchange();
    $('#save-days').onclick=()=>{
      const n=select.value==='custom'?input.valueAsNumber:Number(select.value);
      if(!validDays(n)) return toast('请输入 1 至 36500 的整数天数');
      try { localStorage.setItem(DAYS_KEY,String(n)); ref.close(); toast('回收站保留时间：'+n+' 天'); }
      catch { toast('无法保存设置'); }
    };
  }
  const HISTORY_KEY = 'branch-studio:has-deletions';
  const Store = {
    backend: 'local',
    info: { name: '', dataDir: '', projectsDir: '', exportsDir: '' },

    /* 当前是不是真的在用文件夹（浏览器版要先手动连） */
    useFolder() {
      return this.backend === 'fs' && !!FSAPI.dir;
    },

    async init() {
      /* 刚打开那一下，页面还没加载完，宿主的消息通道可能还没通，
         所以先等 load，再带重试地问一次。 */
      if (document.readyState !== 'complete') {
        await new Promise(function (r) {
          window.addEventListener('load', function () { r(); });
          setTimeout(r, 3000);
        });
      }
      if (await HOST.wait(1500)) {
        for (let i = 0; i < 5; i++) {
          try {
            const info = await HOST.call('info', {}, 1500);
            if (info) this.info = info;
            this.backend = 'host';
            this.hostError = null;
            return this.backend;
          } catch (e) {
            this.hostError = String((e && e.message) || e);
            await new Promise(function (r) { setTimeout(r, 400); });
          }
        }
      }
      /* 浏览器里默认用本地存储；之前连过文件夹就继续用文件夹 */
      this.backend = 'local';
      try {
        const h = await FSAPI.restore();
        if (h) this.backend = 'fs';
      } catch (e) { /* 没连过 */ }
      return this.backend;
    },

    listLocal() {
      let idx = [];
      try { idx = JSON.parse(localStorage.getItem(IDX_KEY) || '[]'); } catch (e) { idx = []; }
      return (Array.isArray(idx) ? idx : [])
        .filter(function (p) { return p && p.id; })
        .sort(byUpdated);
    },

    async list() {
      if (this.backend === 'host') {
        const arr = await HOST.call('list');
        return (Array.isArray(arr) ? arr : []).slice().sort(byUpdated);
      }
    if (this.useFolder()) {
        try {
          const files = await FSAPI.listFiles();
          const out = [];
          for (let i = 0; i < files.length; i++) {
            const f = files[i];
            if (!/\.json$/i.test(f)) continue;
            try {
              const raw = JSON.parse(await FSAPI.readText(f));
              const meta=projectMeta(String((raw && raw.id) || f.replace(/\.json$/i, '')), raw);
              meta.folder=f.includes('/')?f.split('/')[0]:'';
              if(f.split('/').pop()===meta.id+'.json' && !out.some(p=>p.id===meta.id)) {
                meta.deletedAt=await this.folderDeleted(meta.id,meta);
                out.push(meta);
              }
            } catch (e) { /* 坏文件跳过 */ }
          }
          return out.sort(byUpdated);
        } catch (e) {
          if(e.name==='NotFoundError') return [];
          throw e;
        }
      }
      return this.listLocal();
    },

    readLocal(id) {
      const raw = localStorage.getItem(DOC_PREFIX + id);
      if (!raw) throw new Error('找不到项目');
      return normalizeDoc(JSON.parse(raw));
    },

    async read(id) {
      if (!id) throw new Error('没有项目 id');
      if (this.backend === 'host') return normalizeDoc(await HOST.call('read', { id: id }));
      if (this.useFolder()) {
        try {
          const path=await FSAPI.locate(id);
          return normalizeDoc(JSON.parse(await FSAPI.readText(path)));
        } catch (e) { /* 文件夹里没有这份，看本地 */ }
      }
      return this.readLocal(id);
    },

    async write(id, doc) {
      if (!id) return;
      const file = projectFile(doc, id);
      if (this.backend === 'host') {
        await Cloud.write(id,file);
        return;
      }
      const prior=this.backend==='local' && FSAPI.exportDir && this.listLocal().find(p=>p.id===id);
      if (this.useFolder()) {
        const job=(this.queue||Promise.resolve()).catch(()=>{}).then(()=>FSAPI.writeProject(file));
        this.queue=job; await job; return;
      }
      if(this.listLocal().some(p=>p.id===id && p.deletedAt)) throw Error('项目已在回收站');
      localStorage.setItem(DOC_PREFIX + id, JSON.stringify(file));
      this.touchIndex(id, file);
      if(prior && folderName(prior.title)!==file._folder) {
        this.queue=(this.queue||Promise.resolve()).catch(()=>{}).then(()=>FSAPI.exportFolder(id,file._folder,folderName(prior.title)));
        await this.queue;
      }
    },

    touchIndex(id, file) {
      let idx = [];
      try { idx = JSON.parse(localStorage.getItem(IDX_KEY) || '[]'); } catch (e) { idx = []; }
      if (!Array.isArray(idx)) idx = [];
      const meta = projectMeta(id, file);
      let at = -1;
      for (let i = 0; i < idx.length; i++) if (idx[i] && idx[i].id === id) { at = i; break; }
      if (at >= 0) idx[at] = meta; else idx.unshift(meta);
      localStorage.setItem(IDX_KEY, JSON.stringify(idx));
    },

    async folderDeleted(id,meta) {
      const bin=await FSAPI.child(await FSAPI.need(),'.branch-trash');
      const [stamp,days]=String(bin && await FSAPI.marker(bin,id+'.time')).split(':');
      if(meta && validDays(+days)) meta.days=+days;
      return Number.isSafeInteger(+stamp) && +stamp>0 ? +stamp : 0;
    },

    async hasHistory() {
      if(this.backend==='host') return HOST.call('hasHistory');
      if(this.useFolder()) return !!await FSAPI.child(await FSAPI.need(),'.branch-trash');
      return !!localStorage.getItem(HISTORY_KEY);
    },

    async erase(id) {
      if(this.backend==='host') return HOST.call('erase',{id});
      await this.queue?.catch(()=>{});
      if(!(await this.list()).some(p=>p.id===id&&!p.deletedAt)) throw Error('项目状态已变化');
      if(this.useFolder()) {
        const path=await FSAPI.locate(id);
        const raw=JSON.parse(await FSAPI.readText(path));
        if((raw.id && raw.id!==id)||!Array.isArray(raw.nodes)) throw Error('项目不匹配');
        await FSAPI.sub('.branch-trash',true);
        return FSAPI.removeProject(path,id,false);
      }
      localStorage.setItem(HISTORY_KEY,'1');
      localStorage.setItem(IDX_KEY,JSON.stringify(this.listLocal().filter(p=>p.id!==id)));
      localStorage.removeItem(DOC_PREFIX+id);
    },

    async recycle(id,restore=false,days=trashDays()) {
      if(this.backend==='host') return HOST.call(restore?'restore':'trash',{id,days});
      await this.queue?.catch(()=>{});
      const all=await this.list(), item=all.find(p=>p.id===id);
      if(!item || !!item.deletedAt!==restore) throw Error('项目状态已变化');
      if(restore && Date.now()>=expires(item)) throw Error('已超过保留期限');
      if(this.useFolder()) {
        const bin=await FSAPI.sub('.branch-trash',true);
        if(restore) await bin.removeEntry(id+'.time');
        else await FSAPI.put(bin,id+'.time',Date.now()+':'+days);
      } else {
        localStorage.setItem(HISTORY_KEY,'1');
        if(restore) { delete item.deletedAt; delete item.days; } else { item.deletedAt=Date.now(); item.days=days; }
        localStorage.setItem(IDX_KEY,JSON.stringify(all));
      }
    },

    async purge() {
      if(this.backend==='host') return HOST.call('purge');
      const folder=this.useFolder();
      if(!await this.hasHistory()) return;
      for(const p of await this.list()) {
        if(!p.deletedAt || Date.now()<expires(p) || folder!==this.useFolder()) continue;
        if(folder) {
          const path=await FSAPI.locate(p.id);
          if(!path || await this.folderDeleted(p.id)!==p.deletedAt) continue;
          const raw=JSON.parse(await FSAPI.readText(path));
          if((raw.id && raw.id!==p.id) || !Array.isArray(raw.nodes)) continue;
          await FSAPI.removeProject(path,p.id,false);
          await (await FSAPI.sub('.branch-trash',false)).removeEntry(p.id+'.time');
        } else {
          const idx=this.listLocal();
          if(!idx.some(x=>x.id===p.id && x.deletedAt===p.deletedAt)) continue;
          localStorage.removeItem(DOC_PREFIX+p.id);
          localStorage.setItem(IDX_KEY,JSON.stringify(idx.filter(x=>x.id!==p.id)));
        }
      }
    },

    /* 只在桌面桥接时编码二进制；大图走 WebView2 的下载事件，仍存到用户的导出目录。 */
    async saveFile(name, payload) {
      if(this.backend==='host'||this.useFolder()||FSAPI.exportDir) await this.write(PROJ.id,S.doc);
      if (this.backend === 'host') {
        if (payload.blob && payload.blob.size > 8 * 1024 * 1024) return null;
        return await HOST.call('save', {
          name: name,
          projectId: PROJ.id,
          projectFolder: folderName(S.doc.title),
          text: payload.text || '',
          base64: payload.blob ? await blobToBase64(payload.blob) : ''
        });
      }
      if (FSAPI.exportDir || this.useFolder()) {
        const source=this.useFolder()?await FSAPI.locate(PROJ.id):null;
        const folder=await FSAPI.exportFolder(PROJ.id,source?.includes('/')?source.split('/')[0]:folderName(S.doc.title));
        const fh=await folder.getFileHandle(name,{create:true}); const w=await fh.createWritable(); await w.write(payload.blob||payload.text||''); await w.close();
        name=folder.name+'/'+name;
        return { path: name };
      }
      return null;
    },

    async chooseExportDir() {
      if (this.backend === 'host') {
        const r = await HOST.call('chooseExportDir');
        if (r && r.exportsDir) this.info.exportsDir = r.exportsDir;
        return this.info.exportsDir || '';
      }
      if (FSAPI.supported) {
        const h = await FSAPI.pick('export');
        return h ? h.name : '';
      }
      return '';
    },

    async connectFolder() {
      if (!FSAPI.supported) return false;
      const h = await FSAPI.pick('data');
      if (!h) return false;
      const prev = this.backend;
      this.backend = 'fs';
      try {
        const local = this.listLocal().filter(p=>!p.deletedAt);
        for (let i = 0; i < local.length; i++) {
          let doc = null;
          try { doc = this.readLocal(local[i].id); } catch (e) { continue; }
          await FSAPI.writeProject(projectFile(doc,local[i].id));
        }
        toast('已连上「' + h.name + '」，' + local.length + ' 个项目已迁进去');
      } catch (e) {
        this.backend = prev;
        toast('连接失败：' + (e && e.message ? e.message : '未知'));
        return false;
      }
      return true;
    },

    async openDir(which) {
      if (this.backend !== 'host') return false;
      await HOST.call('openDir', { which: which || 'data' });
      return true;
    },

    label() {
      if (this.backend === 'host') return this.info.dataDir || '文档\\Branch Studio';
      if (this.useFolder()) return '已连接文件夹：' + FSAPI.dir.name;
      return '浏览器本地存储';
    },

    exportLabel() {
      if (this.backend === 'host') return this.info.exportsDir || '数据文件夹下的 exports';
      if (FSAPI.exportDir) return '已连接文件夹：' + FSAPI.exportDir.name;
      if (this.useFolder()) return '数据文件夹下的 exports';
      return '浏览器默认下载目录';
    }
  };

  /* ============================ 项目（多剧本） ============================ */

  const PROJ = { id: '', list: [], trash: [], ready: false, busy:false };

  function updateProjectLabel() {
    const name = PROJ.id ? S.doc.title || '未命名剧本' : '无项目';
    if (el.projName) el.projName.textContent = name;
    if (el.btnProjects) el.btnProjects.setAttribute('title', '当前项目：' + name + '（点这里切换）');
    document.title = name + ' · 剧情分支编辑器';
  }

  async function refreshProjects() {
    const all=await Store.list();
    PROJ.list=all.filter(p=>!p.deletedAt);
    PROJ.trash=all.filter(p=>p.deletedAt).sort((a,b)=>b.deletedAt-a.deletedAt);
    PROJ.ready = true;
    return PROJ.list;
  }

  async function saveBeforeInstall() {
    if (!S.initialized || PROJ.busy || Store.backend !== 'host' || activeDrag)
      throw Error('请等待项目打开并完成当前操作，再重试安装');
    if (!PROJ.id) return;
    document.activeElement?.blur();
    commitNow();
    clearTimeout(saveTimer); saveTimer = null;
    const id = PROJ.id, before = snapshot();
    await Store.write(id, S.doc);
    await rememberProject();
    if (id !== PROJ.id || before !== snapshot()) throw Error('项目内容已改变，请重试安装');
  }

  async function saveForSetup(token) {
    let result = 'failed';
    try {
      if (updateBusy || $('.modal-backdrop')) throw Error('请先完成当前操作或关闭弹窗，再重试安装');
      await saveBeforeInstall();
      result = 'saved';
      if (el.statSave) el.statSave.textContent = '已保存 ' + timeNow();
    } catch (e) {
      if (el.statSave) el.statSave.textContent = '安装已暂停：' + e.message;
    }
    window.chrome.webview.postMessage(JSON.stringify({cmd:'setupSaved',args:{token,result}}));
  }

  async function flushSave(quiet) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!PROJ.id) return;
    try {
      await Store.write(PROJ.id, S.doc);
      if (el.statSave && !quiet) el.statSave.textContent = '已保存 ' + timeNow();
    } catch (e) {
      if (el.statSave) el.statSave.textContent = '保存失败：' + (e && e.message ? e.message : '未知');
    }
  }

  async function rememberProject() {
    try { await IDB.set('lastProject', PROJ.id); } catch (e) { /* 记不住就按最近修改排序 */ }
  }

  async function switchProject(id) {
    if (!id) return false;
    if (id === PROJ.id) return true;
    await flushSave(true);
    let doc = null;
    try {
      doc = await Store.read(id);
    } catch (e) {
      toast('打不开这个项目：' + (e && e.message ? e.message : '未知错误'));
      return false;
    }
    PROJ.id = id;
    setDoc(doc, { keepProject: true });
    await rememberProject();
    if (el.statSave) el.statSave.textContent = '已切到「' + (doc.title || '未命名剧本') + '」';
    toast('已切到「' + (doc.title || '未命名剧本') + '」');
    return true;
  }

  async function createProject(doc, notice) {
    await flushSave(true);
    const id = newProjectId();
    doc = doc || blankDoc();
    PROJ.id = id;
    setDoc(doc, { keepProject: true });
    try {
      await Store.write(id, S.doc);
      await rememberProject();
    } catch (e) {
      toast('新建失败：' + (e && e.message ? e.message : '未知'));
    }
    await refreshProjects();
    updateProjectLabel();
    if (el.statSave) el.statSave.textContent = '新项目已就绪';
    if (notice) toast(notice);
  }

  /* ============================ 自动保存 ============================ */

  let saveTimer = null;

  function autosave() {
    if (!PROJ.id || PROJ.busy) return;
    updateProjectLabel();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { flushSave(); }, 700);
  }

  /* 老版本的自动保存里那份稿子，第一次启动新版时接过来 */
  function takeLegacyDoc() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return normalizeDoc(JSON.parse(raw));
    } catch (e) { /* 老数据坏了就不管它 */ }
    return demoDoc();
  }

  /* ============================ 项目弹窗 ============================ */

  function projectRowsHTML() {
    return PROJ.list.map(function (p) {
      const cur = p.id === PROJ.id;
      const when = p.updatedAt ? new Date(p.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '';
      return '<div class="proj-row' + (cur ? ' cur' : '') + '">' +
        '<div class="proj-main">' +
          '<div class="proj-title">' + esc(p.title) + (cur ? '<span class="proj-flag">当前</span>' : '') + '</div>' +
          '<div class="proj-meta">' + (p.nodes || 0) + ' 节点 · ' + (p.edges || 0) + ' 连线' + (when ? ' · ' + when : '') + '</div>' +
        '</div>' +
        '<div class="proj-acts">' +
          (cur
            ? '<button class="mini" disabled>在用</button>'
            : '<button class="mini" data-pv-open="' + esc(p.id) + '">打开</button>') +
          '<button class="mini" data-pv-rename="' + esc(p.id) + '">改名</button>' +
          '<button class="mini danger" data-pv-del="' + esc(p.id) + '">删除</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function emptyProject() {
    PROJ.id='';
    clearTimeout(saveTimer); clearTimeout(commitTimer); saveTimer=commitTimer=null;
    closeNodeSearch(); closeContextMenu();
    S.doc={...blankDoc(),nodes:[]}; S.sel=new Set(); S.selEdgeId=null;
    $('#empty-project').hidden=false;
    el.nodes.replaceChildren(); el.edgeLayer.replaceChildren(); el.inspector.replaceChildren();
    renderChapters(); scheduleMap();
    initHistory(); updateProjectLabel(); updateStatus();
    el.statSave.textContent=''; el.statHint.textContent='请新建项目'; el.statHint.classList.remove('warn');
    el.zoomLabel.textContent='—';
    for(const s of $$('.layout-mode')) s.selectedIndex=0;
  }

  async function changeTrash(id,restore,ref,erase=false,days=trashDays()) {
    if(PROJ.busy) return;
    PROJ.busy=true;
    const current=id===PROJ.id;
    try {
      if(current) {
        commitNow(); clearTimeout(saveTimer); saveTimer=null;
        await Store.write(id,S.doc);
      }
      if(!restore && Cloud.tracked(id)) await Cloud.skipLocal(id);
      if(erase) await Store.erase(id); else await Store.recycle(id,restore,days);
      if(current) {
        emptyProject(); await rememberProject();
        try { localStorage.removeItem(STORE_KEY); } catch {}
      }
      await refreshProjects();
      if(!PROJ.id) {
        for(const p of restore ? [{id}] : PROJ.list) if(await switchProject(p.id)) break;
      }
      ref.close(); toast(erase?'已彻底删除项目':restore?'已还原项目':`已移入回收站，${days} 天内可还原`);
    } catch(err) { toast('操作失败：'+err.message); }
    finally { PROJ.busy=false; }
  }

  let cleaning=null;
  function cleanExpired() {
    if(!cleaning) cleaning=Store.purge().catch(err=>{console.warn('清理回收站失败',err);}).finally(()=>{cleaning=null;});
    return cleaning;
  }
  async function openProjects(bin=false) {
    try { await cleanExpired(); await refreshProjects(); }
    catch(err) { toast('读取项目失败：'+err.message); return; }
    const hasTs = PROJ.list.length;
    const body = bin ? `<div class="proj-box"><div class="proj-tools"><button class="btn" data-pv="back">← 返回项目</button></div>
      <div class="proj-hint">新移入的项目保留 ${trashDays()} 天。已有项目按各自期限清理，已导出文件不受影响。</div>
      <div class="proj-list">${PROJ.trash.map(p=>`<div class="proj-row"><div class="proj-main"><div class="proj-title">${esc(p.title)}</div>
      <div class="proj-meta">删除于 ${new Date(p.deletedAt).toLocaleString('zh-CN')} · ${new Date(expires(p)).toLocaleString('zh-CN')} 到期 · 剩余 ${Math.max(0,Math.ceil((expires(p)-Date.now())/DAY))} 天</div></div>
      <button class="mini" data-restore="${esc(p.id)}">还原</button></div>`).join('') || '<div class="proj-empty">回收站为空</div>'}</div></div>` :
      '<div class="proj-box">' +
        '<div class="proj-where">' +
          '<div><span class="proj-k">数据文件夹</span><span class="proj-v">' + esc(Store.label()) + '</span></div>' +
          '<div><span class="proj-k">文件导出到</span><span class="proj-v">' + esc(Store.exportLabel()) + '</span></div>' +
        '</div>' +
        '<div class="proj-tools">' +
          '<button class="btn" data-pv="new">新建项目</button>' +
          '<button class="btn" data-pv="demo" title="新建一个示例项目，不覆盖当前剧本">载入示例</button>' +
          '<button class="btn" data-pv="import">导入 JSON</button>' +
          '<button class="btn" data-pv="trash">回收站（'+PROJ.trash.length+'）</button>' +
          (Store.backend === 'host' ? '<button class="btn" data-pv="opendir">打开数据文件夹</button>' : '') +
          (Store.backend === 'host' ? '<button class="btn" data-pv="openexp">打开导出文件夹</button>' : '') +
          (Store.backend === 'local' && FSAPI.supported ? '<button class="btn" data-pv="connect">连接文件夹…</button>' : '') +
          '<button class="btn" data-pv="exportdir">换导出位置…</button>' +
        '</div>' +
        (Store.backend === 'local'
          ? '<div class="proj-hint">浏览器版默认把项目存在浏览器里；想直接读写文件，点「连接文件夹…」选一个目录（独立版不用这一步）。</div>'
          : '') +
        '<div class="proj-list">' +
          (hasTs ? projectRowsHTML() : '<div class="proj-empty">还没有项目，点「新建项目」开始。</div>') +
        '</div>' +
      '</div>';

    const ref = openModal({
      title: bin?'回收站':'项目',
      wide: true,
      body: body,
      footer: '<span class="modal-note">'+(bin?'还原后可在项目列表中找到。':'切换项目前会自动保存。')+'</span>' +
        '<div class="grow"></div><button class="btn" data-close>关闭</button>',
      onMount: function (modal) {
        modal.querySelector('.modal-body').addEventListener('click', async function (e) {
          const b = e.target.closest('button');
          if (!b || b.disabled) return;
          const openId = b.getAttribute('data-pv-open');
          const rnId = b.getAttribute('data-pv-rename');
          const delId = b.getAttribute('data-pv-del');
          const act = b.getAttribute('data-pv');
          if(PROJ.busy) return;
          if(act==='trash'||act==='back') {ref.close(); return openProjects(act==='trash');}
          if(b.dataset.restore) return changeTrash(b.dataset.restore,true,ref);

          if (openId) {
            const ok = await switchProject(openId);
            if (ok) ref.close();
            return;
          }
          if (rnId) {
            const p = PROJ.list.filter(function (x) { return x.id === rnId; })[0];
            renameProject(rnId, p ? p.title : '');
            return;
          }
          if (delId) {
            const p = PROJ.list.filter(function (x) { return x.id === delId; })[0];
            const days=trashDays();
            if(Cloud.tracked(delId)) {
              Cloud.deleteDialog(p,ref,()=>changeTrash(delId,false,ref,false,days));
              return;
            }
            const choice=openModal({title:'删除项目',body:`如何删除「${esc(p.title)}」？移入回收站后 ${days} 天内可还原。附件和导出文件保留。`,footer:'<button class="btn" data-close>取消</button><button class="btn" style="color:#ff8fa3" id="erase-project">彻底删除</button><button class="btn accent" id="cf-ok">移入回收站</button>'});
            $('#cf-ok').onclick=()=>{choice.close();changeTrash(delId,false,ref,false,days);};
            $('#erase-project').onclick=()=>{choice.close();showConfirm('彻底删除「'+p.title+'」？此操作无法撤销，项目不会进入回收站。','确认彻底删除',()=>changeTrash(delId,false,ref,true));};
            return;
          }
          if (act === 'new') {
            ref.close();
            await createProject(blankDoc(), '已新建空白剧本');
            return;
          }
          if (act === 'demo') { ref.close(); loadDemo(); return; }
          if (act === 'import') {
            ref.close();
            el.fileInput.click();
            return;
          }
          if (act === 'opendir') {
            try { await Store.openDir('data'); } catch (err) { toast('打不开：' + err.message); }
            return;
          }
          if (act === 'openexp') {
            try { await Store.openDir('exports'); } catch (err) { toast('打不开：' + err.message); }
            return;
          }
          if (act === 'connect') {
            try {
              const ok = await Store.connectFolder();
              if (ok) { await refreshProjects(); ref.close(); openProjects(); }
            } catch (err) {
              toast('没连上：' + (err && err.message ? err.message : '已取消'));
            }
            return;
          }
          if (act === 'exportdir') {
            try {
              const p = await Store.chooseExportDir();
              toast(p ? '导出位置：' + p : '已取消');
              ref.close();
              openProjects();
            } catch (err) {
              toast('没换成功：' + (err && err.message ? err.message : '已取消'));
            }
          }
        });
      }
    });
  }

  function renameProject(id, oldTitle) {
    const ref = openModal({
      title: '项目改名',
      body: '<div class="field"><label>剧本名</label>' +
        '<input id="rn-input" type="text" maxlength="60" value="' + esc(oldTitle || '') + '" /></div>',
      footer: '<div class="grow"></div><button class="btn" data-close>取消</button>' +
        '<button class="btn primary" id="rn-ok">保存</button>',
      onMount: function (modal) {
        const input = modal.querySelector('#rn-input');
        setTimeout(function () { input.focus(); input.select(); }, 30);
        const done = async function () {
          const v = String(input.value || '').trim() || '未命名剧本';
          ref.close();
          try {
            if (id === PROJ.id) {
              S.doc.title = v;
              commitNow();
              await flushSave();
            } else {
              const d = await Store.read(id);
              d.title = v;
              await Store.write(id, d);
            }
            await refreshProjects();
            updateProjectLabel();
            toast('已改名为「' + v + '」');
          } catch (e) {
            toast('改名失败：' + (e && e.message ? e.message : '未知'));
          }
        };
        modal.querySelector('#rn-ok').addEventListener('click', done);
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); done(); }
        });
      }
    });
  }

  /* ============================ 渲染 · 节点 ============================ */

  const ROUND_COLUMN = 68;

  function sequenceHTML(n) {
    const plan = sequencePlan(n), expanded = n.sequence.expanded;
    // 所有文字都用独立的 span，图片导出沿用相同的换行和单元格位置。
    const ink = (value, cls = '') => `<span class="seq-ink ${cls}">${esc(value)}</span>`;
    const points = ink('+1', 'seq-badge seq-points');
    const roundName = i => '第 ' + (i + 1) + ' 轮';
    const name = o => o.text.trim() || '（未命名）';
    let table, legend;
    if (!expanded) {
      const rows = plan.winners.map((o, i) =>
        `<tr><th scope="row">${ink(roundName(i))}</th>` +
        `<td>${o ? ink(name(o)) : ink('待设置', 'seq-warn')}</td><td>${o ? points : ''}</td></tr>`
      ).join('');
      table = `<table class="seq-summary" aria-label="加分顺序">
        <colgroup><col style="width:60px"><col><col style="width:40px"></colgroup>
        <thead><tr><th>${ink('轮次')}</th><th colspan="2">${ink('加分选项', 'seq-green')}</th></tr></thead>
        <tbody>${rows}</tbody></table>`;
      legend = ink('共 ' + plan.count + ' 轮，最多 +' + plan.count);
    } else {
      const heads = plan.sizes.map((size, i) =>
        `<th scope="col" data-round="${i}">${i ? ink('→', 'seq-arrow') : ''}${ink(roundName(i))}` +
        `${ink(size + ' 选 1', 'seq-hint')}</th>`).join('');
      const rows = n.options.map((o, k) => {
        const cells = plan.winners.map((winner, i) => {
          const cell = winner === o ? points : plan.visible(o, i) ? ink('可选') : ink('—', 'seq-absent');
          return `<td data-round="${i}">${cell}</td>`;
        }).join('');
        return `<tr><th scope="row"><div class="seq-option">${ink(k + 1, 'seq-index')}${ink(name(o))}</div></th>${cells}</tr>`;
      }).join('');
      table = `<table class="seq-matrix" aria-label="各轮选项与计分">
        <colgroup><col><col span="${plan.count}" style="width:${ROUND_COLUMN}px"></colgroup>
        <thead><tr><th>${ink('选项')}${ink('每轮选 1 项', 'seq-hint')}</th>${heads}</tr></thead>
        <tbody>${rows}</tbody></table>`;
      legend = ink('可选：不加分') + ink('—  本轮不显示');
    }
    const variable = plan.variable ? ink(plan.variable.name || '未命名', 'seq-badge seq-green') : ink('未设置', 'seq-warn');
    return `<div class="seq-body">${table}<div class="seq-foot"><div>${ink('计分变量')}${variable}</div>${legend}</div></div>`;
  }

  function highlightRound(table, index) {
    if (table.dataset.highlight === index) return;
    for (const item of table.querySelectorAll('.seq-focus')) item.classList.remove('seq-focus');
    if (index == null) {
      delete table.dataset.highlight;
      return;
    }
    table.dataset.highlight = index;
    for (const row of table.rows) row.cells[Number(index) + 1].classList.add('seq-focus');
  }

  // 软换行只用于画布（含图片导出），不写入正文、搜索、预览或同步数据。
  const bodySegments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity:'grapheme' }) : null;
  const wrappedBodies = new WeakMap();
  function cardBody(n) {
    const value = n.text || '';
    if (value.length <= BODY_LINE_LIMIT) return value;
    const cached = wrappedBodies.get(n);
    if (cached?.value === value) return cached.wrapped;
    const wrapped = value.split(/\r\n?|\n/).map(line => {
      if (line.length <= BODY_LINE_LIMIT) return line;
      let out = '', count = 0;
      for (const part of bodySegments ? bodySegments.segment(line) : line) {
        if (count === BODY_LINE_LIMIT) { out += '\n'; count = 0; }
        out += bodySegments ? part.segment : part;
        count++;
      }
      return out;
    }).join('\n');
    wrappedBodies.set(n, {value, wrapped});
    return wrapped;
  }

  function nodeHTML(n, doc = S.doc) {
    const t = TYPES[n.type] || TYPES.scene;
    const cls = ['node', 'type-' + n.type];
    const sequence = isSequence(n);
    if (sequence) cls.push('is-sequence');
    if (S.sel.has(n.id)) cls.push('is-sel');
    if (n.fixed) cls.push('is-fixed');
    if (S.hoverTarget === n.id) cls.push('hover-target');

    const shownTitle = String(n.title || '').trim();
    const toggleLabel = sequence && n.sequence.expanded ? '收起轮次矩阵' : '展开轮次矩阵';
    const head = '<div class="node-head">' +
      '<span class="glyph">' + esc(t.label.charAt(0)) + '</span>' +
      (shownTitle ? '<span class="node-title">' + esc(shownTitle) + '</span>' : '') +
      (n.fixed ? '<span class="fixed-mark" title="已固定，自动整理不会移动此节点">◆</span>' : '') +
      '<span class="node-tag">' + (sequence ? '连选 ' + n.sequence.answers.length + ' 轮' : esc(t.label)) + '</span>' +
      (sequence ? `<button class="seq-toggle" aria-expanded="${n.sequence.expanded}" aria-label="${toggleLabel}" title="${toggleLabel}"></button>` : '') +
      '</div>';

    const inPort = hasInPort(n) ? '<span class="port in" data-port="in"></span>' : '';
    const dialogue = n.type === 'start' || n.type === 'scene';
    const speaker = dialogue ? textBlock('speaker', n.speaker) : '';
    const copy = cardBody(n);
    const text = textBlock('node-text', copy);
    let body = speaker || text ? '<div class="node-body">' + speaker + text + '</div>' : '';
    if(n.type==='ending'&&doc.vertical) body+=effectStack(n);
    let extra = '';
    let outPort = '';

    if (dialogue) {
      outPort = '<span class="port out" data-port="out" title="从这里拖出连线"></span>';
    } else if (n.type === 'ending' && n.hasOut) {
      outPort = '<span class="port out" data-port="out" title="从这里拖出连线（继续）"></span>';
    } else if (sequence) {
      extra = sequenceHTML(n);
      outPort = '<span class="port out" data-port="out" title="' + sequenceExit(n) + '后继续，拖动连接后续节点"></span>';
    } else if (t.multi) {
        const ports = outPorts(n);
        extra = (n.type==='condition'&&conditionExpressions(n).length?'<div class="node-conditions">'+conditionBadgesHTML(conditionExpressions(n))+'</div>':'')+'<ul class="opts">' + ports.map((p, i) => {
          const linked = !!edgeFromPort(n.id, p.port, doc);
          const option=n.type==='choice'?(n.options||[]).find(o=>o.id===p.port):null;

          return '<li class="opt' + (linked ? '' : ' unlinked') + (n.type==='condition'?' condition-'+p.port:'') + '">' +
            '<span class="opt-idx">' + (i + 1) + '</span>' +
            (option?'<span class="opt-text">'+choiceLabel(option,p.label||'（未命名）')+'</span>':'<span class="opt-text"><span class="condition-outcome">'+esc(p.label)+'</span></span>')+
            '<span class="port out" data-port="' + esc(p.port) + '" title="从这里拖出连线' + (option ? '，拖回本节点可让玩家重新选择' : '') + '"></span>' +
            '</li>';
      }).join('') + '</ul>';
    }

    return '<div class="' + cls.join(' ') + '" data-id="' + esc(n.id) + '" data-type="' + esc(n.type) + '" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + adaptiveWidth(n, doc, copy) + 'px">' +
      inPort + head + body + extra + (n.type==='ending'&&!doc.vertical?effectStack(n):'') + outPort + '</div>';
  }

  // 章节只保存成员关系；折叠、侧栏和地图偏好不参与云端内容比较。
  const chapterColors=['#7797ff','#32c5a2','#ed9570','#b690f7','#dc759e','#e5b343'];
  const chapterById=id=>S.doc.chapters?.find(c=>c.id===id);
  const folded=new Set();
  let visibleGraph={nodes:[],edges:[]};
  // 紧凑坐标是本机视图，绝不把折叠后的重叠坐标保存到真实剧本。
  const compactPositions=new Map();
  let compactDirty=true;
  function invalidateCompact(){compactDirty=true;compactPositions.clear();}
  function cleanChapters(raw,nodes) {
    const free=new Set(nodes.map(n=>n.id)), used=new Set(), result=[];
    for(const c of Array.isArray(raw)?raw:[]) {
      if(!Array.isArray(c?.nodeIds)) continue;
      const nodeIds=c.nodeIds.filter(id=>free.delete(id));
      if(!nodeIds.length) continue;
      const id=typeof c.id==='string' && c.id && !used.has(c.id)?c.id:uid('ch');
      used.add(id);
      const name=typeof c.name==='string' && c.name.trim() || `第 ${result.length+1} 章`;
      const color=typeof c.color==='string' && /^#[a-f\d]{6}$/i.test(c.color)?c.color:chapterColors[result.length%chapterColors.length];
      result.push({id,name,color,nodeIds});
    }
    return result;
  }
  function loadChapterView(){
    invalidateCompact();
    folded.clear();
    try { for(const id of JSON.parse(localStorage.getItem('bs.fold.'+PROJ.id)||'[]')) folded.add(id); } catch {}
    try {
      const saved=JSON.parse(localStorage.getItem('bs.compact.'+PROJ.id));
      if(saved?.fold===JSON.stringify([...folded]))for(const [id,p] of saved.positions)
        if(Number.isFinite(p.x)&&Number.isFinite(p.y))compactPositions.set(id,p);
    } catch {}
  }
  function saveCompact(){
    rememberAppearance('bs.compact.'+PROJ.id,JSON.stringify({fold:JSON.stringify([...folded]),positions:[...compactPositions]}));
  }
  function saveFolds(){invalidateCompact();rememberAppearance('bs.fold.'+PROJ.id,JSON.stringify([...folded]));saveCompact();}
  function revealChapter(id){
    const c=S.doc.chapters?.find(c=>folded.has(c.id)&&c.nodeIds.includes(id));
    if(!c) return false;
    folded.delete(c.id);saveFolds();return true;
  }
  function chapterGraph(c){
    const ids=new Set(c.nodeIds);
    return {nodes:S.doc.nodes.filter(n=>ids.has(n.id)),edges:S.doc.edges.filter(e=>ids.has(e.from)&&ids.has(e.to))};
  }
  function locateChapter(id){
    const c=chapterById(id); if(!c)return;
    const proxy=visibleGraph.nodes.find(n=>n.proxyBox && n.chapter===id);
    if(proxy) return fitArea(proxy.proxyBox);
    const ids=new Set(c.nodeIds),nodes=visibleGraph.nodes.filter(n=>ids.has(n.id));
    fitArea(boundsOf(nodes,edgeRoutes(nodes,visibleGraph.edges.filter(e=>ids.has(e.from)&&ids.has(e.to)))));
  }
  function toggleChapter(id){
    const c=chapterById(id);if(!c)return;
    const opening=folded.delete(id);
    if(!opening){
      folded.add(id);c.nodeIds.forEach(n=>S.sel.delete(n));S.selEdgeId=null;
    }
    saveFolds();render();
    if(opening && visibleGraph===S.doc)autoLayout();
  }
  function projectChapters(){
    visibleGraph=S.doc;
    if(!S.doc.chapters?.length)return;
    const cards=new Map(Array.from(el.nodes.children,k=>[k.dataset.id,k]));
    const hidden=new Map(), proxies=[];
    for(const c of S.doc.chapters){
      for(const id of c.nodeIds){
        const card=cards.get(id);
        card.style.setProperty('--chapter-color',c.color);card.classList.add('chapter-member');
        card.title=c.name;
        if(folded.has(c.id)){card.classList.add('chapter-hidden');card.inert=true;hidden.set(id,c);}
      }
    }
    if(!hidden.size)return;
    const nodes=S.doc.nodes.filter(n=>!hidden.has(n.id)).map(n=>({...n}));
    const alias=new Map();
    for(const c of S.doc.chapters){
      if(!folded.has(c.id))continue;
      const anchor=cards.get(c.nodeIds[0]);
      const b={x:anchor.offsetLeft,y:anchor.offsetTop,w:176,h:76};
      let id='chapter:'+c.id;while(cards.has(id))id=':'+id;
      alias.set(c,id);
      nodes.push({id,chapter:c.id,type:c.nodeIds.some(k=>cards.get(k).dataset.type==='start')?'start':'scene',x:b.x,y:b.y,proxyBox:b});
      proxies.push(`<div class="chapter-proxy" data-chapter="${esc(c.id)}" data-id="${esc(id)}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px;--chapter-color:${c.color}" title="${esc(c.name)} · 拖动移动，双击展开"><span class="port in"></span><b>${esc(c.name)}</b><small>${c.nodeIds.length} 节点 · 拖动 / 双击展开</small><span class="port out" data-port="out"></span></div>`);
    }
    el.nodes.insertAdjacentHTML('beforeend',proxies.join(''));
    const edges=[];
    for(const e of S.doc.edges){
      const from=alias.get(hidden.get(e.from)),to=alias.get(hidden.get(e.to));
      if(from && from===to)continue;
      edges.push(from||to?{...e,from:from||e.from,to:to||e.to,fromPort:from?'out':e.fromPort}:e);
    }
    const order=new Map();
    S.doc.nodes.forEach((n,i)=>{const id=alias.get(hidden.get(n.id))||n.id;if(!order.has(id))order.set(id,i);});
    nodes.sort((a,b)=>order.get(a.id)-order.get(b.id));
    for(const k of el.nodes.querySelectorAll('.chapter-proxy'))cards.set(k.dataset.id,k);
    visibleGraph={nodes,edges,byId:new Map(nodes.map(n=>[n.id,n]))};
    if(compactDirty){
      const positions=layoutGraph(nodes,edges,S.doc.layoutMode||'smart').positions;
      for(const n of nodes)if(!compactPositions.has(n.id))compactPositions.set(n.id,positions[n.id]);
      compactDirty=false;
    }
    for(const n of nodes){
      const p=n.fixed?n:compactPositions.get(n.id)||n;
      putVisible(n,cards.get(n.id),p);
    }
  }
  function putVisible(n,card,p){
    n.x=p.x;n.y=p.y;
    if(n.proxyBox)Object.assign(n.proxyBox,{x:n.x,y:n.y});
    card.style.left=n.x+'px';card.style.top=n.y+'px';
    compactPositions.set(n.id,{x:n.x,y:n.y});
  }
  function dragChapter(card,e){
    const n=visibleGraph.byId.get(card.dataset.id),start=screenToWorld(e.clientX,e.clientY),base={x:n.x,y:n.y};
    e.preventDefault();
    beginDrag(e,(ev,r)=>{
      const pt=screenToWorld(ev.clientX,ev.clientY,r),step=S.snap!==false&&!ev.altKey?GRID:1;
      const snap=v=>Math.round(v/step)*step;
      putVisible(n,card,{x:snap(base.x+pt.x-start.x),y:snap(base.y+pt.y-start.y)});
      card.classList.add('dragging');scheduleEdges();
    },(cancelled,moved)=>{
      card.classList.remove('dragging');if(!moved)return;
      if(cancelled)putVisible(n,card,base);else saveCompact();
      renderEdges();
    },{autoPan:true});
  }

  function changeChapter(fn){
    commitNow();fn();render();commitNow();
  }
  function moveMembers(target,ids){
    const selected=new Set(ids);
    for(const c of S.doc.chapters||[])c.nodeIds=c.nodeIds.filter(id=>!selected.has(id));
    if(target){target.nodeIds.push(...ids);if(folded.delete(target.id))saveFolds();}
  }
  function editChapter(c){
    const doc=S.doc, ids=selectedNodes().map(n=>n.id),i=doc.chapters?.length||0;
    if(!c && !ids.length)return toast('先按住 Ctrl 或 Shift 框选节点');
    const ref=openModal({title:c?'编辑章节':'创建章节',body:`<form id="ch-form"><label>章节名称<input id="ch-name" required maxlength="80" value="${esc(c?.name||`第 ${i+1} 章`)}"></label><label>章节颜色<input type="color" id="ch-color" value="${c?.color||chapterColors[i%chapterColors.length]}"></label><p>${c?'解散只移除分组，保留所有节点和连线。':`选中 ${ids.length} 个节点。已有分组的节点将移入新章，空章节自动移除。`}</p></form>`,footer:`${c?'<button class="btn" id="ch-remove">解散章节</button>':''}<div class="grow"></div><button class="btn" data-close>取消</button><button class="btn accent" form="ch-form">${c?'保存':'创建'}</button>`});
    const input=$('#ch-name');input.select();
    $('#ch-form').onsubmit=e=>{
      e.preventDefault();const name=input.value.trim(),color=$('#ch-color').value;
      if(!name){input.focus();return toast('请填写章节名称');}
      if(doc!==S.doc)return ref.close();
      ref.close();setShelf(true);
      changeChapter(()=>{
        if(c)Object.assign(c,{name,color});
        else {const target={id:uid('ch'),name,color,nodeIds:[]};(doc.chapters??=[]).push(target);moveMembers(target,ids);}
      });
    };
    if(c)$('#ch-remove').onclick=()=>{ref.close();showConfirm(`解散「${c.name}」？节点和连线都会保留。`,'解散',()=>{
      if(S.doc===doc)changeChapter(()=>{doc.chapters=doc.chapters.filter(k=>k.id!==c.id);folded.delete(c.id);saveFolds();});
    });};
  }
  function assignChapter(){
    const doc=S.doc,ids=selectedNodes().map(n=>n.id);
    const ref=openModal({title:`移动 ${ids.length} 个节点`,body:`<label class="palette-row">目标章节<select id="ch-dest">${doc.chapters.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}<option value="">移出章节</option></select></label><p>移动后没有节点的章节将自动移除。</p>`,footer:'<button class="btn" data-close>取消</button><button class="btn accent" id="ch-move">移动</button>'});
    $('#ch-move').onclick=()=>{const id=$('#ch-dest').value;ref.close();if(S.doc===doc)changeChapter(()=>moveMembers(chapterById(id),ids));};
  }
  function setShelf(open){
    const width=el.canvas.clientWidth;
    $('#chapter-shelf').classList.toggle('compact',!open);
    $('#ch-toggle').textContent=open?'‹ 收起':'章节 ›';
    $('#ch-toggle').title=open?'收起章节目录':'打开章节目录';
    $('#ch-toggle').setAttribute('aria-expanded',String(open));
    rememberAppearance('bs.shelf',open?'open':'closed');
    S.view.x+=(el.canvas.clientWidth-width)/2;applyView();
  }
  function bindChapters(){
    el.canvas.insertAdjacentHTML('beforebegin','<aside id="chapter-shelf" aria-label="章节目录"><header><strong>章节目录</strong><button id="ch-toggle" title="收起或打开目录"></button></header><div id="ch-list"></div><button id="ch-new">＋ 创建章节</button></aside>');
    const shelf=$('#chapter-shelf');
    setShelf(preference('bs.shelf',innerWidth<1180?['closed','open']:['open','closed'])==='open');
    $('#ch-toggle').onclick=()=>setShelf(shelf.classList.contains('compact'));
    $('#ch-new').onclick=()=>editChapter();
    shelf.onclick=e=>{
      const b=e.target.closest('[data-ch]');if(!b)return;
      const id=b.closest('section').dataset.id;
      if(b.dataset.ch==='fold')toggleChapter(id);
      if(b.dataset.ch==='edit')editChapter(chapterById(id));
      if(b.dataset.ch==='arrange')autoLayout(null,chapterById(id));
      if(b.dataset.ch==='export')openImageExport(chapterById(id));
      if(b.dataset.ch==='go' && (!e.detail||e.detail===2))locateChapter(id);
    };
  }
  function renderChapters(){
    const list=$('#ch-list');if(!list)return;
    const chapters=S.doc.chapters||[], byId=new Map(S.doc.nodes.map(n=>[n.id,n]));
    list.innerHTML=chapters.map(c=>{
      let count=0;
      for(const id of c.nodeIds){
        const n=byId.get(id);
        for(const text of [n.text,...(n.type==='choice'?n.options.map(o=>o.text):[])])count+=Array.from((text||'').replace(/\s/g,'')).length;
      }
      const closed=folded.has(c.id);
      return `<section data-id="${esc(c.id)}" style="--chapter-color:${c.color}" class="${c.nodeIds.some(id=>S.sel.has(id))?'current':''}"><div><button data-ch="go" title="双击定位 · ${esc(c.name)}"><b>${esc(c.name)}</b><small title="正文与选项，不含空白">${count} 字 · ${c.nodeIds.length} 节点</small></button><button data-ch="fold" aria-expanded="${!closed}" title="${closed?'展开':'折叠'}章节">${closed?'＋ 展开':'− 折叠'}</button></div><footer><button data-ch="edit">编辑</button><button data-ch="arrange">整理</button><button data-ch="export">导出图</button></footer></section>`;
    }).join('')||'<p>按住 Ctrl 或 Shift 框选节点，右键创建章节。</p>';
    $('#ch-new').textContent=S.sel.size?`＋ 创建章节 (${S.sel.size})`:'＋ 创建章节';
  }

  let mapFrame=0, mapView=null, mapRoutes=[];
  function scheduleMap(){
    if(!mapFrame)mapFrame=requestAnimationFrame(drawMap);
  }
  function bindMap(){
    el.canvas.insertAdjacentHTML('beforeend','<aside id="mini-map"><button id="map-switch"></button><canvas width="400" height="244" title="点击跳转 · 黄色标记为搜索结果"></canvas></aside>');
    const panel=$('#mini-map'), map=$('canvas',panel),button=$('#map-switch');
    for(const type of ['pointerdown','dblclick','contextmenu','wheel'])panel.addEventListener(type,e=>e.stopPropagation());
    function show(open){map.hidden=!open;button.textContent=open?'小地图  −':'小地图  ＋';button.setAttribute('aria-expanded',String(open));scheduleMap();}
    show(preference('bs.map',['on','off'])==='on');
    button.onclick=()=>{show(map.hidden);rememberAppearance('bs.map',map.hidden?'off':'on');};
    map.onclick=e=>{
      if(!mapView)return;
      const {k,x,y}=mapView,r=map.getBoundingClientRect();
      S.view.x=el.canvas.clientWidth/2-((e.clientX-r.left)*400/r.width-x)*S.view.scale/k;
      S.view.y=el.canvas.clientHeight/2-((e.clientY-r.top)*244/r.height-y)*S.view.scale/k;
      applyView();
    };
    new ResizeObserver(scheduleMap).observe(el.canvas);
  }
  function drawMap(){
    mapFrame=0;
    const m=$('#mini-map canvas');if(!m||m.hidden||!PROJ.id)return;
    const ctx=m.getContext('2d'),v=S.view;
    ctx.clearRect(0,0,400,244);
    const vx=-v.x/v.scale,vy=-v.y/v.scale,vw=el.canvas.clientWidth/v.scale,vh=el.canvas.clientHeight/v.scale;
    let l=vx,t=vy,r=l+vw,b=t+vh;
    const marks=new Set(searchState.ref?searchState.ids:[]),points=[];
    for(const card of el.nodes.children){
      if(card.classList.contains('chapter-hidden'))continue;
      const x=card.offsetLeft,y=card.offsetTop,w=card.offsetWidth,h=card.offsetHeight;
      l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x+w);b=Math.max(b,y+h);
      const match=card.dataset.chapter?chapterById(card.dataset.chapter)?.nodeIds.some(id=>marks.has(id)):marks.has(card.dataset.id);
      points.push({x,y,w,h,match,color:card.style.getPropertyValue('--chapter-color')||'#8394ae'});
    }
    for(const route of mapRoutes)for(const p of route.points){l=Math.min(l,p.x);r=Math.max(r,p.x);t=Math.min(t,p.y);b=Math.max(b,p.y);}
    const k=Math.min(376/Math.max(1,r-l),220/Math.max(1,b-t)),x=200-(r+l)*k/2,y=122-(b+t)*k/2;
    mapView={k,x,y};ctx.save();ctx.translate(x,y);ctx.scale(k,k);
    ctx.strokeStyle='#869abd99';ctx.lineWidth=1.6/k;
    for(const route of mapRoutes)ctx.stroke(new Path2D(route.d));
    for(const p of points){ctx.fillStyle=p.color;ctx.fillRect(p.x,p.y,Math.max(4/k,p.w),Math.max(4/k,p.h));}
    ctx.fillStyle='#649cff1a';ctx.fillRect(vx,vy,vw,vh);ctx.strokeStyle='#669fff';ctx.lineWidth=3/k;ctx.strokeRect(vx,vy,vw,vh);
    for(const p of points)if(p.match){ctx.beginPath();ctx.arc(p.x+p.w/2,p.y+p.h/2,7/k,0,Math.PI*2);ctx.fillStyle='#ffdb49';ctx.fill();ctx.strokeStyle='#624715';ctx.lineWidth=2/k;ctx.stroke();}
    ctx.restore();
  }

  function renderNodes() {
    el.nodes.classList.toggle('vertical', !!S.doc.vertical);
    $('#direction').value = S.doc.vertical ? 'down' : 'right';
    $('#connector').value = S.doc.elbow ? 'elbow' : 'curve';
    el.layoutMode.value = S.doc.layoutMode || 'smart';
    el.nodes.innerHTML = S.doc.nodes.map(n => nodeHTML(n)).join('');
    projectChapters();
    renderChapters();
    syncVariableView();
    if (vm.tracking || !$('#vm-legend').hidden) updateVariableMarks();
  }

  function adaptiveWidth(n, doc = S.doc, copy = cardBody(n)) {
    const t = TYPES[n.type] || TYPES.scene;
    const family=getComputedStyle(document.body).fontFamily;
    let probe = adaptiveWidth.probe;
    if (!probe || !probe.isConnected) {
      probe = document.createElement('div');
      probe.id = 'node-measurer';
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;width:auto;height:auto;';
      const sample = document.createElement('span');
      sample.style.cssText = 'display:inline-block;width:max-content;position:static;';
      probe.appendChild(sample);
      document.body.appendChild(probe);
      adaptiveWidth.probe = probe;
      adaptiveWidth.cache = new Map();
    }
    const cache = adaptiveWidth.cache;
    const width=(text, size, weight, spacing, body = false) => {
      const italic = body && n.type === 'note';
      const key = [family,size,weight,spacing,body,italic,text].join('|');
      if (cache.has(key)) return cache.get(key);
      // 用真实 DOM 的字体和字形宽度测量，而不是容易选错中文字形的 canvas。
      const sample = probe.firstElementChild;
      // pre-line + max-content 保留分行，一次测出最长行；标题和徽标仍按单行测量。
      sample.style.whiteSpace = body ? 'pre-line' : 'nowrap';
      sample.style.fontStyle = italic ? 'italic' : 'normal';
      sample.style.fontWeight = String(weight);
      sample.style.fontSize = size + 'px';
      sample.style.fontFamily = family;
      sample.style.lineHeight = 'normal';
      sample.style.letterSpacing = spacing + 'px';
      sample.textContent = text;
      const measured = sample.getBoundingClientRect().width;
      if (cache.size >= 4096) cache.clear();
      cache.set(key, measured);
      return measured;
    };
    // 这里测量的是最终会显示的文字：空标题不出现在卡片上，也不为它预留宽度。
    const rawTitle = String(n.title || '').trim();
    const titleW = rawTitle ? Math.min(300, Math.ceil(width(rawTitle, 12.5, 600, 0)) + 2) : 0;
    const sequence = isSequence(n);
    const tagW = sequence ? 94 : Math.ceil(width(t.label, 9.5, 400, 0)) + 14;
    // 外框 2px；标题栏左右内边距 26px（固定节点为 22px）；图标之间间隔 7px。
    const headItems = [17];
    if (titleW) headItems.push(titleW);
    if (n.fixed) headItems.push(14); // “◆”及它的 2px 左外边距
    headItems.push(tagW);
    const head = 2 + (n.fixed ? 22 : 26) + headItems.reduce((a, b) => a + b, 0) + 7 * (headItems.length - 1);
    // 520px 是单项上限，不能拿它限制所有并排选项的总宽。极长文本在各自的列内换行。
    const optionNeeds = t.multi && !sequence ? outPorts(n).map(o => {
      const option=n.type==='choice'?(n.options||[]).find(x=>x.id===o.port):null;
      const effects=option?(option.effects||[]).map(effectText):[];
      const condition=option?conditionExpressions(option).map(expressionText):[];
      const adornments=effects.concat(condition);
      const main=o.label || '（未命名）';
      if(option) {
        const widest=list=>Math.max(0,...list.map(s=>Math.ceil(width(s,9.5,600,0))+20));
        return Math.min(518,Math.max(72,58+widest(effects)+Math.max(width(main,12,400,0),widest(condition))));
      }
      if(n.type==='condition')return Math.max(86,Math.ceil(width(main,12,400,0))+74);
      const badgeW=adornments.reduce((sum,s)=>sum+Math.ceil(width(s,9.5,500,0))+16,0)+Math.max(0,adornments.length-1)*4;
      return Math.min(518,Math.max(72,Math.ceil(width(main,12,400,0))+58,badgeW+(condition.length?82:50)));
    }) : [];
    const options = !optionNeeds.length ? 0 : doc.vertical
      ? optionNeeds.reduce((a, b) => a + b, 0) + 2 + (optionNeeds.length - 1)
      : Math.max(...optionNeeds) + 2;
    // 正文按卡片上的实际分行测宽，左右内边距 26px、外框 2px，另留 2px 取整余量。
    const text = copy.trim();
    const bodyText = text ? Math.min(320, Math.ceil(width(text, n.type==='note'?11.5:12, 400, 0, true))) + 30 : 0;
    const speaker = String(n.speaker || '').trim();
    const bodySpeaker = speaker ? Math.ceil(width(speaker, 10.5, 600, 0.3)) + 14 + 30 : 0;
    const base=Math.ceil(Math.max(options, Math.min(520, Math.max(84, head, bodyText, bodySpeaker))));
    if (n.type === 'condition') {
      // 条件独占整行，与 True/False 出口分开测量；取最长的一条，不受正文宽度限制。
      let widest = 0;
      for (const expr of conditionExpressions(n)) {
        widest = Math.max(widest, width(expressionText(expr), 9.5, 600, 0));
      }
      // 节点外框 2px，条件区左右内边距 26px，标签内边距及边框 14px。
      return Math.max(base, Math.ceil(widest) + 2 + 26 + 14);
    }
    if (sequence) {
      const { expanded, answers } = n.sequence;
      const labels = expanded ? n.options : sequencePlan(n).winners.filter(Boolean);
      let longest = 0;
      for (const o of labels) longest = Math.max(longest, Math.ceil(width(o.text, 12, 400, 0)));
      const columns = expanded ? 62 + ROUND_COLUMN * answers.length : 138;
      return Math.max(base, expanded ? 305 : 254, columns + Math.min(288, Math.max(100, longest)));
    }
    if(n.type!=='ending'||!n.effects?.length)return base;
    const chip=Math.max(...n.effects.map(f=>Math.ceil(width(effectText(f),9.5,600,0))))+16;
    return doc.vertical?Math.max(base,chip+28):base+chip+14;
  }

  function nodeEl(id) {
    return el.nodes.querySelector('.node[data-id="' + id.replace(/"/g, '\\"') + '"]');
  }

  /* ============================ 渲染 · 连线 ============================ */

  function portCenter(n, card, pe) {
    let x = n.x + pe.offsetWidth / 2, y = n.y + pe.offsetHeight / 2;
    for (let item = pe; item && item !== card; item = item.offsetParent) {
      const parent = item.offsetParent;
      x += item.offsetLeft + (parent ? parent.clientLeft : 0);
      y += item.offsetTop + (parent ? parent.clientTop : 0);
    }
    return {x, y};
  }

  function portPos(nodeId, port) {
    const n = visibleGraph.byId?.get(nodeId)||nodeById(nodeId), card = nodeEl(nodeId);
    if (!n || !card) return null;
    const pe = Array.from(card.querySelectorAll('.port.out')).find(p => p.dataset.port === port);
    return pe ? portCenter(n, card, pe) : null;
  }

  function bendDistance(a, b) {
    const dx = b.x - a.x;
    return dx > 0 ? dx * 0.45 : 44;
  }

  function curveControls(a, b) {
    const dx = bendDistance(a, b);
    return [a, { x: a.x + dx, y: a.y }, { x: b.x - dx, y: b.y }, b];
  }

  function curve(a, b) {
    const controls = curveControls(a, b);
    return 'M ' + a.x + ' ' + a.y +
      ' C ' + controls[1].x + ' ' + controls[1].y + ', ' + controls[2].x + ' ' + controls[2].y +
      ', ' + b.x + ' ' + b.y;
  }

  function curveMid(a, b, t) {
    t = t == null ? 0.5 : t;
    const controls = curveControls(a, b), p1 = controls[1], p2 = controls[2];
    const u = 1 - t;
    return {
      x: u * u * u * a.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * b.x,
      y: u * u * u * a.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * b.y
    };
  }

  // 所有转角都保留一段直线，保证拖线命中区域和导出箭头沿同一方向进入端口。
  function roundedPath(points) {
    const point = p => p.x + ' ' + p.y;
    let d = 'M ' + point(points[0]);
    for (let i = 1; i + 1 < points.length; i++) {
      const p = points[i], prev = points[i - 1], next = points[i + 1];
      const r = Math.min(9, Math.hypot(prev.x - p.x, prev.y - p.y) / 2,
        Math.hypot(next.x - p.x, next.y - p.y) / 2);
      const toward = q => point({ x: p.x + Math.sign(q.x - p.x) * r, y: p.y + Math.sign(q.y - p.y) * r });
      d += ' L ' + toward(prev) + ' Q ' + point(p) + ' ' + toward(next);
    }
    return d + ' L ' + point(points[points.length - 1]);
  }

  // 在世界坐标（横版 x 向右，竖版交换坐标轴使 x 向下）中布线。
  // 端口朝向固定。普通连线优先直达；绕行按障碍选择走廊，共同目标的绕线优先同侧。
  // 路线只是显示结果，不写入剧本；缩放只改变父层 transform，不重算这些坐标。
  function planEdgeRoutes(boxes, links) {
    const byId = new Map(boxes.map(box => [box.id, box]));
    const routes = [], pending = [], verticalRails = [];
    const RAIL_STEP = 5, RAIL_CLEAR = 4, BUNDLE_CLEAR = 24, OUTER = 48;
    const overlap = (lo, hi, a, b) => lo < b && hi > a;
    // 只有同一个节点的多个出口通向同一目标时才共轨；跨层汇入仍保持各自的通道。
    const pairKey = e => JSON.stringify([e.from, e.to]);
    const siblings = new Map(), directBends = new Map(), sourcesByTarget = new Map();
    if (S.doc.elbow) for (const link of links) {
      if (!sourcesByTarget.has(link.e.to)) sourcesByTarget.set(link.e.to,new Set());
      sourcesByTarget.get(link.e.to).add(link.e.from);
      const key = pairKey(link.e);
      if (!siblings.has(key)) siblings.set(key, []);
      siblings.get(key).push(link);
    }
    function insideBoxes(p, q, boxesToCheck, clearance = 2) {
      const x1 = Math.min(p.x, q.x) - clearance, x2 = Math.max(p.x, q.x) + clearance;
      const y1 = Math.min(p.y, q.y) - clearance, y2 = Math.max(p.y, q.y) + clearance;
      return boxesToCheck.some(r => overlap(x1, x2, r.x, r.x + r.w) && overlap(y1, y2, r.y, r.y + r.h));
    }
    function orthoClear(points, e, clearance = 2) {
      const obstacles = boxes.filter(r => r.id !== e.from && r.id !== e.to);
      for (let i = 1; i < points.length; i++) {
        const p = points[i - 1], q = points[i];
        // 只允许水平或竖直段；共线后意外斜线属于布线错误。
        if (Math.abs(p.x - q.x) > 0.01 && Math.abs(p.y - q.y) > 0.01) return false;
        if (insideBoxes(p, q, obstacles, clearance)) return false;
      }
      return true;
    }
    const blocksRail = (v, x, lo, hi) => Math.abs(v.x - x) < RAIL_STEP - 0.01 && lo < v.y2 + 1 && hi > v.y1 - 1;
    function railFree(x, lo, hi) {
      return !verticalRails.some(v => blocksRail(v, x, lo, hi));
    }
    // 正交路径只计算真正穿过的交点和重合段；端点相接不算交叉。
    const between = (v,a,b) => v > Math.min(a,b) && v < Math.max(a,b);
    function conflicts(p,q) {
      let hits=0;
      for(let i=1;i<p.length;i++) for(let j=1;j<q.length;j++) {
        const a=p[i-1], b=p[i], c=q[j-1], d=q[j];
        const pv=Math.abs(a.x-b.x)<.01, qv=Math.abs(c.x-d.x)<.01;
        if(pv===qv) {
          const fixed=pv?'x':'y', along=pv?'y':'x';
          if(Math.abs(a[fixed]-c[fixed])<.01 && overlap(Math.min(a[along],b[along]), Math.max(a[along],b[along]),
            Math.min(c[along],d[along]), Math.max(c[along],d[along]))) hits++;
        } else if(pv ? between(a.x,c.x,d.x) && between(c.y,a.y,b.y)
                     : between(c.x,a.x,b.x) && between(a.y,c.y,d.y)) hits++;
      }
      return hits;
    }
    const directPoints = ({a,b}, x) => [a, {x,y:a.y}, {x,y:b.y}, b];
    const directRail = ({a,b}, x) => ({x, y1:Math.min(a.y,b.y), y2:Math.max(a.y,b.y)});
    function directBend(bundle, x, rails, skipOccupied = false) {
      // 不同高度的卡片没有共同的步进原点。紧贴挡路轨道的可用边界，别跳过窄缝。
      for (;;) {
        if (bundle.some(r => x <= r.a.x+10 || x >= r.b.x-10)) return null;
        const blocker = rails.find(v => bundle.some(({a,b}) => blocksRail(v, x, Math.min(a.y,b.y), Math.max(a.y,b.y))));
        if (!blocker) return bundle.every(r => orthoClear(directPoints(r,x), r.e, BUNDLE_CLEAR)) ? x : null;
        if (!skipOccupied) return null;
        x = blocker.x + RAIL_STEP;
      }
    }
    function cubicClear(a, b, e) {
      const c = curveControls(a, b);
      const obstacles = boxes.filter(r => r.id !== e.from && r.id !== e.to);
      let prev = a;
      for (let k = 1; k <= 28; k++) {
        const t = k / 28, u = 1 - t;
        const p = {
          x: u*u*u*a.x + 3*u*u*t*c[1].x + 3*u*t*t*c[2].x + t*t*t*b.x,
          y: u*u*u*a.y + 3*u*u*t*c[1].y + 3*u*t*t*c[2].y + t*t*t*b.y
        };
        if (insideBoxes(prev, p, obstacles)) return false;
        prev = p;
      }
      return true;
    }
    for (const link of links) {
      const { e, a, b } = link;
      const target = byId.get(e.to);
      const back = b.x <= a.x;
      const route = {
        e, a, b, back, inputSide: 'left', kind: 'cubic',
        label: (e.label || '').trim(),
        points: curveControls(a, b), mid: curveMid(a, b, 0.5)
      };
      routes.push(route);
      if (back || target.type === 'start' || (!S.doc.elbow && !cubicClear(a, b, e))) {
        // 先排直连，再让需要绕行的线避开已占用的轨道。
        pending.push(route);
        continue;
      }
      route.d = curve(a, b);
      if (S.doc.elbow) {
        // 先为同源同目标的各出口一起找折点，检查每个出口到共同轨道的路都没有被卡片挡住。
        const key = pairKey(e), group = siblings.get(key);
        if (!directBends.has(key)) {
          const base = (Math.max(...group.map(l => l.a.x)) + b.x) / 2;
          let x = [0,5,-5,10,-10,15,-15,20,-20,25,-25,30,-30,35,-35]
            .map(delta => base + delta).find(x => directBend(group, x, verticalRails) != null);
          // Keep long multi-source joins together for the shared detour planner.
          if (x == null && sourcesByTarget.get(e.to).size < 3) {
            // A wide card in the source column can push the free strip far from the midpoint.
            const candidates = new Set();
            for (const box of boxes) {
              candidates.add(box.x - BUNDLE_CLEAR);
              candidates.add(box.x + box.w + BUNDLE_CLEAR);
            }
            for (const rail of verticalRails) {
              candidates.add(rail.x - RAIL_STEP);
              candidates.add(rail.x + RAIL_STEP);
            }
            x = [...candidates].sort((p,q) => Math.abs(p-base)-Math.abs(q-base))
              .find(pos => directBend(group,pos,verticalRails) != null);
          }
          directBends.set(key, x);
          // 边的保存顺序可以交错，一次占完同组每个出口的区间。
          if (x != null) for (const l of group) verticalRails.push(directRail(l, x));
        }
        const x = directBends.get(key);
        if (x != null) {
          route.kind = 'orthogonal';
          route.points = directPoints(link, x);
          route.mid = { x, y: (a.y + b.y) / 2 };
        } else {
          delete route.d;
          pending.push(route);
        }
      }
    }
    // 不同目标的同源出口独立错开；正序和反序都试算，选短且少交叉的一侧。
    const direct = routes.filter(r => r.kind === 'orthogonal');
    function staggerBranches(returns = []) {
      const returnRails = verticalRails.slice(direct.length);
      const bySource=new Map();
      for(const r of direct){
        if(!bySource.has(r.e.from))bySource.set(r.e.from,[]);
        bySource.get(r.e.from).push(r);
      }
      for(const group of bySource.values()){
        if (returns.length) {
          // 回线贴着卡片已无处可退时，让穿过去又穿回来的普通折线主动让路。
          if (!group.some(r => returns.some(s => conflicts(r.points, s.points) > 1))) continue;
        } else if (group.length < 2) continue;
        // 一个目标只占一个折轨，但该束的每个端口都参与碰撞检查。
        const bundles=new Map();
        for(const r of group.sort((p,q)=>p.a.y-q.a.y||p.b.y-q.b.y)){
          if(!bundles.has(r.e.to))bundles.set(r.e.to,[]);
          bundles.get(r.e.to).push(r);
        }
        const ordered=[...bundles.values()];
        if(ordered.length<2 && !returns.length)continue;
        const occupied=direct.filter(r=>r.e.from!==group[0].e.from);
        // 只释放本组的旧折轨。其他来源按最新位置避让，不能为减少交叉而叠线。
        const occupiedRails=occupied.map(r=>directRail(r,r.points[1].x)).concat(returnRails);
        const obstacles=occupied.concat(returns);
        function score(items){
          let count=0,length=0,inversions=0;
          for(let i=0;i<items.length;i++){
            const {r,x}=items[i];
            const points=directPoints(r,x);
            length+=Math.abs(x-r.a.x)+Math.abs(r.b.x-x);
            for(let j=0;j<i;j++){
              const {r:s,x:z}=items[j];
              if(s.e.to!==r.e.to){
                count+=conflicts(points,directPoints(s,z));
                if((r.b.y-s.b.y)*(x-z)<-0.01)inversions++;
              }
            }
            for(const s of obstacles){
              count+=conflicts(points,s.points);
            }
          }
          return count*100000000+inversions*100000+length;
        }
        const left=Math.max(...group.map(r=>r.a.x)),right=Math.min(...group.map(r=>r.b.x));
        const span=(ordered.length-1)*RAIL_STEP;
        const base=(left+right-span)/2;
        let best=null, lowest=score(group.map(r=>({r,x:r.points[1].x}))), bestSpan=returns.length?0:Infinity;
        const orders=[ordered,ordered.slice().reverse()];
        // 同时向两侧展开时，从两端向中间收拢也可能比单向排列少交叉。
        const up=ordered.filter(bundle=>bundle[0].b.y<bundle[0].a.y);
        if(up.length&&up.length<ordered.length)orders.push(up.concat(ordered.filter(b=>!up.includes(b)).reverse()));
        const shifts=new Set([0,5,-5,10,-10,15,-15,20,-20,25,-25,30,-30,35,-35]);
        // A return can turn outside the midpoint search window. Try either side of its fold.
        for(const s of returns) if(group.some(r=>conflicts(r.points,s.points)>1)) {
          for(const x of [s.points[1].x,s.points.at(-2).x]) {
            shifts.add(x+RAIL_STEP-base);
            shifts.add(x-RAIL_STEP-span-base);
          }
        }
        for(const shift of shifts){
          for(const sequence of orders){
            // 若中间一轨被别的来源占用，整束跳过该轨，不打乱其余出口的先后。
            const items=[];
            let x=base+shift;
            for(const bundle of sequence){
              x=directBend(bundle,x,occupiedRails,true);
              if(x==null)break;
              for(const r of bundle)items.push({r,x});
              x+=RAIL_STEP;
            }
            if(items.length!==group.length)continue;
            const cost=score(items);
            const width=items[items.length-1].x-items[0].x;
            if(Number.isFinite(cost)&&(cost<lowest||(cost===lowest&&width<bestSpan))){best=items;lowest=cost;bestSpan=width;}
          }
        }
        if(best)for(const {r,x} of best){
          r.points=directPoints(r,x);r.mid={x,y:(r.a.y+r.b.y)/2};
        }
      }
      // 绕行线必须避开最终折轨，而不是试排前的占位。
      verticalRails.length=0;
      for(const r of direct)verticalRails.push(directRail(r,r.points[1].x));
      for(const rail of returnRails)verticalRails.push(rail);
    }
    if (S.doc.elbow) staggerBranches();
    if (!pending.length) return routes;

    const horizontalRails = [];
    const minY = Math.min(...boxes.map(box => box.y));
    const maxY = Math.max(...boxes.map(box => box.y + box.h));
    const horizontalFree = (y, x1, x2) => !horizontalRails.some(v =>
      Math.abs(v.y - y) < RAIL_STEP - 0.01 && overlap(x1, x2, v.x1 - 1, v.x2 + 1));
    const distance = r => Math.abs(r.b.x - r.a.x) + Math.abs(r.b.y - r.a.y);
    const groups = new Map(), unlocks = [];
    for (const r of pending.sort((p, q) => distance(p) - distance(q))) {
      if (byId.get(r.e.to).type === 'start') {
        unlocks.push(r);
      }
      else {
        if (!groups.has(r.e.to)) groups.set(r.e.to, []);
        groups.get(r.e.to).push(r);
      }
    }

    // 走廊在统一坐标中是横线。计算两端能到达它的折点；不能为绕开竖轨而让端口的第一段穿卡。
    function routeToLane(r, y, reserve, mates = [], bundled = false, limits = {}) {
      const { a, b, e } = r;
      const span = p => [Math.min(p.y, y), Math.max(p.y, y)];
      function findRail(p, dir, end, own, reject) {
        const [lo, hi] = span(p);
        const margin = bundled && mates.length ? BUNDLE_CLEAR : 2;
        const crossing = boxes.filter(box => overlap(lo - margin, hi + margin, box.y, box.y + box.h));
        const clearance=bundled?BUNDLE_CLEAR:RAIL_CLEAR;
        const card=byId.get(own);
        let x = bundled ? (dir>0?card.x+card.w+clearance:card.x-clearance) : p.x + dir * 12;
        if (dir > 0 && limits.exit != null) x = Math.max(x, limits.exit);
        if (dir < 0 && limits.entry != null) x = Math.min(x, limits.entry);
        for (let step = 0; step <= crossing.length + 2 * verticalRails.length + 8; step++) {
          const hit = crossing.find(box => x > box.x - clearance && x < box.x + box.w + clearance);
          if (hit) {
            x = dir > 0 ? hit.x + hit.w + clearance : hit.x - clearance;
            continue;
          }
          if (insideBoxes(p, {x, y:p.y}, crossing.filter(box => box.id !== own))) return null;
          const blocker = reserve && verticalRails.find(v => blocksRail(v, x, lo, hi));
          if (!blocker && !reject(x)) return x;
          x = (blocker ? blocker.x : x) + dir * RAIL_STEP;
          // 相邻轨道尽量维持在当地，遇到卡片时仍可跨至下一个空隙。
          if (!bundled && Math.abs(x - p.x) > Math.abs(end.x - p.x) + OUTER + 2 * RAIL_STEP && step > crossing.length) break;
        }
        return null;
      }
      const xA = findRail(a, 1, b, e.from, x => mates.some(m => {
        const [lo,hi] = span(m.a);
        const p = {x,y:m.a.y}, q = {x,y};
        return x <= m.a.x+10 || insideBoxes(p,q,boxes.filter(box=>box.id!==m.e.from&&box.id!==m.e.to)) ||
          !orthoClear([m.a,p,q],m.e) || (bundled && insideBoxes(p,q,boxes,BUNDLE_CLEAR)) || (reserve && !railFree(x,lo,hi));
      }));
      if (xA == null) return null;
      const [aLo,aHi] = span(a), [bLo,bHi] = span(b);
      const xB = findRail(b, -1, a, e.to, x => Math.abs(x - xA) < RAIL_STEP &&
        [a,...mates.map(m=>m.a)].some(p => {
          const [lo,hi] = span(p);
          return overlap(lo-1,hi+1,bLo,bHi);
        }));
      if (xB == null || xA <= a.x+10 || xB >= b.x-10) return null;
      const x1 = Math.min(xA, xB), x2 = Math.max(xA, xB);
      if (reserve && !horizontalFree(y, x1, x2)) return null;
      const points = [a, {x:xA,y:a.y}, {x:xA,y}, {x:xB,y}, {x:xB,y:b.y}, b];
      if (!orthoClear(points, e) || insideBoxes(points[2], points[3], boxes, limits.sideClear ?? (bundled && mates.length ? BUNDLE_CLEAR : 2))) return null;
      const cost = (xA-a.x) + (b.x-xB) + x2-x1 + (aHi-aLo) + (bHi-bLo);
      return { points, cost, y, x1, x2, rails: [{x:xA,y1:aLo,y2:aHi}, {x:xB,y1:bLo,y2:bHi}] };
    }
    function lanesFor(r, side) {
      const {a, b} = r;
      const low = Math.min(a.y,b.y), high = Math.max(a.y,b.y);
      const edge = side < 0 ? low : high;
      const x1 = Math.min(a.x,b.x) - 16, x2 = Math.max(a.x,b.x) + 16;
      const axes = [edge + side*14];
      for (const box of boxes) {
        if (!overlap(x1,x2,box.x,box.x+box.w)) continue;
        const y = (side < 0 ? box.y : box.y+box.h) + side*10;
        if (side*(y-edge) >= 10) axes.push(y);
      }
      // 在相邻已用通道的外侧续排，不让每条回线都绕出画布。
      for (const v of horizontalRails) {
        const y = v.y + side*RAIL_STEP;
        if (side*(y-edge) >= 10 && overlap(x1,x2,v.x1,v.x2)) axes.push(y);
      }
      axes.push((side < 0 ? minY : maxY) + side*OUTER);
      return [...new Set(axes)].sort((p,q) => side*(p-q));
    }
    function pick(r, lanes, reserve = true, mates = []) {
      let best = null;
      for (const y of lanes) {
        const minCost = Math.abs(r.b.x-r.a.x) + Math.abs(r.a.y-y) + Math.abs(r.b.y-y);
        if (best && minCost >= best.cost) continue;
        const layout = routeToLane(r, y, reserve, mates);
        if (layout && (!best || layout.cost < best.cost)) best = layout;
      }
      return best;
    }
    function place(r, route) {
      r.points = route.points;
      r.kind = 'orthogonal';
      r.d = roundedPath(r.points);
      r.mid = {x:(route.x1+route.x2)/2, y:route.y};
      verticalRails.push(...route.rails);
      horizontalRails.push({y:route.y,x1:route.x1,x2:route.x2});
    }

    // 与整理使用相同的周目边界：断开所有指向起点的连线，找出两侧各自的节点块。
    const neighbors = new Map(boxes.map(box => [box.id, []]));
    if (unlocks.length) for (const {e} of links) {
      if (byId.get(e.to).type === 'start') continue;
      neighbors.get(e.from).push(e.to);
      neighbors.get(e.to).push(e.from);
    }
    const blocks = new Map();
    function blockFor(id) {
      if (blocks.has(id)) return blocks.get(id);
      const block = {lo:Infinity,hi:-Infinity};
      const ids = new Set([id]);
      for (const key of ids) {
        const box = byId.get(key);
        block.lo = Math.min(block.lo, box.y);
        block.hi = Math.max(block.hi, box.y+box.h);
        blocks.set(key, block);
        for (const next of neighbors.get(key)) ids.add(next);
      }
      return block;
    }
    function finish(r, preferred) {
      if (preferred) { place(r, preferred); return; }
      const near = lanesFor(r,-1), far = lanesFor(r,1);
      const path = pick(r, near.concat(far)) || pick(r, near.concat(far), false);
      if (path) { place(r, path); return; }
      // 手摆重叠有时会封住端口；仍保留可选中的直角线以及正确的端口朝向。
      const {a,b} = r;
      const y = a.y+b.y < minY+maxY ? minY-OUTER : maxY+OUTER;
      place(r, {y, x1:Math.min(a.x+12,b.x-12), x2:Math.max(a.x+12,b.x-12), rails:[],
        points:[a,{x:a.x+12,y:a.y},{x:a.x+12,y},{x:b.x-12,y},{x:b.x-12,y:b.y},b]});
    }
    function routeGroups(list, byTarget = false) {
      const pairs = new Map();
      for (const r of list) {
        // 曲线模式下自连也要共用回路，其他曲线仍独立布线。
        const key = !S.doc.elbow && r.e.from !== r.e.to ? r : byTarget ? r.e.to : pairKey(r.e);
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(r);
      }
      return pairs.values();
    }
    function gridReturn(r, mates) {
      // 横竖布局已统一坐标。只在返回跨度内找边框，远处的节点不应拉长回路。
      const left=byId.get(r.e.to).x-BUNDLE_CLEAR, right=byId.get(r.e.from).x+byId.get(r.e.from).w+BUNDLE_CLEAR;
      const ys=new Set();
      for(const box of boxes) if(overlap(left-BUNDLE_CLEAR,right+BUNDLE_CLEAR,box.x,box.x+box.w)) {
        ys.add(box.y-BUNDLE_CLEAR); ys.add(box.y+box.h+BUNDLE_CLEAR);
      }
      const exits=[r,...mates].map(m=>m.a.y);
      const candidates=[...ys].sort((a,b)=>Math.abs(a-r.b.y)-Math.abs(b-r.b.y));
      let best=null, score=Infinity;
      for(const y of candidates){
        const extra= Math.max(0,...exits.map(v=>Math.abs(v-y)))-Math.abs(r.a.y-y);
        if(Math.abs(r.a.y-y)+Math.abs(r.b.y-y)+Math.abs(r.a.x-r.b.x)+extra>=score)continue;
        const path=routeToLane(r,y,true,mates,true);
        if(path && path.cost+extra<score){best=path;score=path.cost+extra;}
      }
      // 合并自连若要大幅绕远，允许侧边走相邻卡片的缝中央。两端折点仍留一格。
      if (r.e.from === r.e.to) {
        const card=byId.get(r.e.from);
        for (const side of [-1,1]) {
          const edge=side<0 ? card.y : card.y+card.h;
          let gap=2*BUNDLE_CLEAR;
          for (const box of boxes) {
            if (box===card || !overlap(left,right,box.x,box.x+box.w)) continue;
            const space=side<0 ? edge-box.y-box.h : box.y-edge;
            if (space>=0) gap=Math.min(gap,space);
          }
          if (gap<BUNDLE_CLEAR || gap>=2*BUNDLE_CLEAR) continue;
          const y=edge+side*gap/2;
          const path=routeToLane(r,y,true,mates,true,{sideClear:gap/2});
          if (!path) continue;
          const cost=path.cost+Math.max(...exits.map(v=>Math.abs(v-y)))-Math.abs(r.a.y-y);
          if (cost+2*BUNDLE_CLEAR<score) {best=path;score=cost;}
        }
      }
      return best;
    }
    function finishGroup([r,...mates], lanes) {
      const mergedBack = r.back && mates.length && mates.every(m=>m.e.from===r.e.from);
      let shared = (mergedBack && gridReturn(r,mates)) || pick(r, lanes, true, mates);
      if (!shared && mates.length) {
        const other = lanesFor(r,-1).concat(lanesFor(r,1));
        shared = pick(r, lanes, false, mates) || pick(r, other, true, mates) || pick(r, other, false, mates);
      }
      finish(r, shared || pick(r,lanes,false));
      for (const m of mates) {
        if (!shared) { finish(m, pick(m,lanes) || pick(m,lanes,false)); continue; }
        const x = shared.points[1].x, y = shared.y;
        const points = [m.a,{x,y:m.a.y},...shared.points.slice(2)];
        place(m,{...shared,points,rails:[{x,y1:Math.min(m.a.y,y),y2:Math.max(m.a.y,y)}]});
      }
      // 同轨回线有多条备注时，分别靠近各自出口，避免文字叠在同一处。
      if (shared && mates.length) {
        const noted = [r,...mates].filter(m=>m.label);
        if (noted.length > 1) for (const m of noted) m.mid = {...m.points[1]};
      }
    }
    const returnGroups = new Map();
    for(const r of unlocks){
      const source=byId.get(r.e.from),target=byId.get(r.e.to);
      if(source?.type!=='ending'||target?.type!=='start')continue;
      if(!returnGroups.has(r.e.to))returnGroups.set(r.e.to,[]);
      returnGroups.get(r.e.to).push(r);
    }
    for (const [targetId, returns] of returnGroups) {
      // 同一周目从第一条结局回线起就留一格；跨周目仍优先使用两块之间的走廊。
      const list = returns.length >= 3 ? returns : returns.filter(r => blockFor(r.e.from) === blockFor(targetId));
      if (!list.length) continue;
      const {b} = list[0];
      const left = Math.min(...boxes.map(box => box.x)) - BUNDLE_CLEAR;
      // 起点前还有别的卡片时，入口从起点附近找，不强行穿过整张图。
      const entry = insideBoxes({x:left,y:b.y}, b, boxes.filter(c => c.id !== targetId)) ? undefined : left;
      const existing = routes.filter(r => r.kind === 'orthogonal');
      function bundle(side) {
        // 一格是下限。外侧有别组回线时继续向外找，所有支线一起试排，选好后才占轨。
        let y = (side < 0 ? minY : maxY) + side * BUNDLE_CLEAR;
        while (!horizontalFree(y, -Infinity, Infinity)) y += side * RAIL_STEP;
        const plans = [], folds = new Set();
        let cost = 0;
        // 长支线先选折点，短支线可在同一位置汇入，不能贴着它再画一条。
        const ordered = list.slice().sort((p,q) => side*(p.a.y-q.a.y) || p.a.x-q.a.x);
        for (const r of ordered) {
          const pathAt = exit => routeToLane(r, y, true, [], true, {entry, exit});
          const first = pathAt();
          if (!first) return null;
          const lo = Math.min(r.a.y, y), hi = Math.max(r.a.y, y);
          const start = first.points[1].x, candidates = new Set([start]);
          for (const x of folds) {
            if (x >= start) candidates.add(x);
            if (x + RAIL_STEP > start) candidates.add(x + RAIL_STEP);
          }
          // 越过普通线的折点才可能减少交叉，直接试它的空闲边界，不逐像素搜索。
          for (const v of verticalRails) {
            if (v.x > start && overlap(lo, hi, v.y1, v.y2)) candidates.add(v.x + RAIL_STEP);
          }
          let best = null, lowest = Infinity;
          for (const x of [...candidates].sort((a,b) => a-b)) {
            if (first.cost + 2*Math.max(0,x-first.x2) >= lowest) break;
            const route = x === start ? first : pathAt(x);
            if (!route) continue;
            const fold = route.points[1].x;
            if ([...folds].some(f => f !== fold && Math.abs(f-fold) < RAIL_STEP-.01)) continue;
            const hits = existing.reduce((sum,s) => sum + conflicts(route.points, s.points), 0);
            const score = route.cost + 4*BUNDLE_CLEAR*hits;
            if (score < lowest) { best = route; lowest = score; }
          }
          if (!best) return null;
          folds.add(best.points[1].x);
          plans.push({r, route:best});
          cost += lowest;
        }
        return {cost,plans};
      }
      const best = [bundle(-1), bundle(1)].filter(Boolean).sort((a,b) => a.cost-b.cost)[0];
      if (!best) { for (const r of list) finish(r); continue; }
      for(const {r,route} of best.plans){
        place(r,route);
        r.mid={x:route.points[1].x,y:(r.a.y+route.y)/2};
      }
    }
    const mergedReturns = unlocks.filter(r => r.kind === 'orthogonal');
    if (S.doc.elbow && mergedReturns.length) staggerBranches(mergedReturns);
    for (const pair of routeGroups(unlocks.filter(r=>!r.d),true)) {

      const [r]=pair, from=blockFor(r.e.from), to=blockFor(r.e.to);
      const lo=Math.min(from.hi,to.hi)+10, hi=Math.max(from.lo,to.lo)-10, lanes=[];
      if(lo<=hi){
        const mid=(lo+hi)/2;lanes.push(mid,(lo+mid)/2,(hi+mid)/2,lo,hi);
        for(const box of boxes)for(const y of [box.y-10,box.y+box.h+10])if(y>=lo&&y<=hi)lanes.push(y);
        for(const v of horizontalRails)for(const y of [v.y-RAIL_STEP,v.y+RAIL_STEP])if(y>=lo&&y<=hi)lanes.push(y);
      }
      finishGroup(pair,lanes);
    }
    for (const group of groups.values()) {
      // 汇线一起选侧：先比较可走的线数，再比较两侧总长度。
      // 两条路同样长时，走靠近目标的一侧，避免连接线在结局换边后仍留在原侧。
      const ranks = [-1,1].map(side => {
        const paths = group.map(r => pick(r, lanesFor(r,side), false)).filter(Boolean);
        return {side, count:paths.length, cost:paths.reduce((total,p) => total+p.cost,0),
          approach:group.reduce((sum,r) => sum + side*(r.b.y-r.a.y),0)};
      }).sort((a,b) => b.count-a.count || a.cost-b.cost || b.approach-a.approach);
      const side = ranks[0].side;
      // 不同来源的前向绕线共享长段和入口；短直连不必绕远。
      const forward=group.filter(r=>!r.back);
      if(new Set(forward.map(r=>r.e.from)).size>=3){
        // 支线和公共段都按节点边框留一格，横竖布局共用同一规则。
        const lanes=new Set(boxes.map(c=>side<0?c.y-BUNDLE_CLEAR:c.y+c.h+BUNDLE_CLEAR));
        const limit=Math.max(...forward.map(r=>side*r.a.y),side*forward[0].b.y)+BUNDLE_CLEAR;
        for(const y of [...lanes].filter(y=>side*y>=limit).sort((a,b)=>side*(a-b))){
          const paths=forward.map(r=>routeToLane(r,y,true,[],true));
          if(paths.some(p=>!p||p.points[1].x>=p.points[3].x||p.points[3].x!==paths[0].points[3].x))continue;
          const start=Math.min(...paths.map(p=>p.x1));
          if(boxes.some(c=>overlap(start,paths[0].x2,c.x,c.x+c.w)&&y>c.y-BUNDLE_CLEAR&&y<c.y+c.h+BUNDLE_CLEAR))continue;
          forward.forEach((r,i)=>{
            place(r,paths[i]);
            r.mid={...r.points[1]};
          });
          break;
        }
      }
      for (const pair of routeGroups(group.filter(r=>!r.d))) finishGroup(pair, [...new Set(pair.flatMap(r=>lanesFor(r,side)))]);
    }
    return routes;
  }

  function edgeRoutes(graphNodes = visibleGraph.nodes, graphEdges = visibleGraph.edges) {
    const nodes = new Map(graphNodes.map(n => [n.id, n]));
    const boxes = [], ports = new Map(), links = [];
    for (const card of el.nodes.children) {
      const n = nodes.get(card.dataset.id);
      if (!n) continue;
      boxes.push({ id: n.id, type:n.type, x: n.x, y: n.y, w: card.offsetWidth, h: card.offsetHeight });
      const ends = { out: new Map() };
      for (const pe of card.querySelectorAll('.port')) {
        const center = portCenter(n, card, pe);
        if (pe.classList.contains('in')) ends.input = center;
        else ends.out.set(pe.dataset.port, center);
      }
      ports.set(n.id, ends);
    }
    for (const e of graphEdges) {
      const from = ports.get(e.from), to = ports.get(e.to);
      const a = from && from.out.get(e.fromPort), b = to && to.input;
      if (a && b) links.push({ e, a, b });
    }
    if (S.doc.vertical) {
      boxes.forEach(r => { [r.x,r.y,r.w,r.h] = [r.y,r.x,r.h,r.w]; });
      links.forEach(l => { l.a = swapXY(l.a); l.b = swapXY(l.b); });
    }
    const routes = planEdgeRoutes(boxes, links);
    for (const r of routes) {
      const source = nodes.get(r.e.from);
      if (!r.label && isSequence(source)) r.label = sequenceExit(source);
    }
    if (S.doc.vertical || S.doc.elbow) for (const r of routes) {
      if (S.doc.vertical) {
        r.points = r.points.map(swapXY);
        r.a = swapXY(r.a); r.b = swapXY(r.b); r.mid = swapXY(r.mid);
      }
      r.d = S.doc.elbow ? poly(r.points) : r.kind === 'cubic' ? cubic(r.points) : roundedPath(r.points);
    }
    return routes;
  }

  function swapXY(p) { return {x:p.y,y:p.x}; }
  function corners(a,b,offset) {
    const x = (a.x+b.x)/2 + (offset || 0);
    return [a,{x,y:a.y},{x,y:b.y},b];
  }
  function poly(points) { return 'M '+points.map(p=>p.x+' '+p.y).join(' L '); }
  function cubic(points) { return poly(points).replace(' L ',' C ').replaceAll(' L ',' '); }
  function previewPath(a,b) {
    if (S.doc.vertical) { a=swapXY(a); b=swapXY(b); }
    let ps = S.doc.elbow ? corners(a,b) : curveControls(a,b);
    if (S.doc.vertical) ps=ps.map(swapXY);
    return S.doc.elbow ? poly(ps) : cubic(ps);
  }

  // 分开追踪祖先、后代，不能从祖先拐入兄弟支线。回到起点时不跨周目展开。
  function focusedEdges() {
    if (!S.sel.size) return null;
    const active=new Set(), starts=new Set(S.doc.nodes.filter(n=>n.type==='start').map(n=>n.id));
    for (const [src,dst] of [['from','to'],['to','from']]) {
      const adj=new Map();
      for (const e of S.doc.edges) {
        if (!adj.has(e[src])) adj.set(e[src],[]);
        adj.get(e[src]).push(e);
      }
      const seen=new Set(S.sel);
      for (const id of seen) for (const e of adj.get(id)||[]) {
        if (starts.has(e.to)) {
          if (src==='from' || S.sel.has(e.to)) active.add(e.id);
          continue;
        }
        active.add(e.id);
        seen.add(e[dst]);
      }
    }
    return active;
  }

  function renderEdges() {
    if (!el.edgeLayer) return;
    const parts = [];
    const routeList = edgeRoutes();
    mapRoutes=routeList;
    const focus=focusedEdges(), markers=new Map();
    const priority=({e})=>S.selEdgeId===e.id?4:focus&&!focus.has(e.id)?0:e.highlight?3:e.color?2:1;
    for (const { e, d, mid: m, back, label } of routeList.slice().sort((a,b)=>priority(a)-priority(b))) {
      const routedD = d;
      const isSel = S.selEdgeId === e.id;
      const related=focus?.has(e.id);
      const state=related?' route-focus':'';
      const ink=e.color || (e.highlight?'#f59e0b':related||isSel?'#528bff':'');
      let marker=back?'arrow-back':'arrow';
      if(ink){
        marker='wire-'+ink.slice(1);
        if (!markers.has(ink)) markers.set(ink,`<marker id="${marker}" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="${ink}"/></marker>`);
      }
      const cls='edge'+(back?' return-edge':'')+(isSel?' sel':'')+(e.highlight?' highlighted':'')+state;
      parts.push(`<path class="${cls}" style="${ink?'stroke:'+ink+';color:'+ink:''}" d="${routedD}" marker-end="url(#${marker})"></path>`);
      if (label) {
        parts.push('<text class="edge-label' + state + (back ? ' return-label' : '') + '" x="' + m.x.toFixed(1) + '" y="' + (m.y - 7).toFixed(1) + '" text-anchor="middle">' + esc(label) + '</text>');
      }
      parts.push('<path class="edge-hit" data-edge="' + esc(e.id) + '" d="' + routedD + '"></path>');
    }
    el.edgeLayer.innerHTML = (markers.size?'<defs>'+[...markers.values()].join('')+'</defs>':'')+parts.join('');
    scheduleMap();
  }

  let edgeRaf = 0;
  function scheduleEdges() {
    if (!S.doc) return;
    if (edgeRaf) return;
    edgeRaf = requestAnimationFrame(function () {
      edgeRaf = 0;
      renderEdges();
    });
  }

  /* ============================ 渲染 · 检查器 ============================ */

  function field(label, inner) {
    return '<div class="field"><label>' + label + '</label>' + inner + '</div>';
  }

  function inputHTML(prop, value, placeholder) {
    return '<input type="text" data-prop="' + prop + '" value="' + esc(value || '') + '" placeholder="' + esc(placeholder || '') + '">';
  }

  function textareaHTML(prop, value, placeholder, rows) {
    return '<textarea data-prop="' + prop + '" rows="' + (rows || 3) + '" placeholder="' + esc(placeholder || '') + '">' + esc(value || '') + '</textarea>';
  }

  function renderInspector() {
    if (!el.inspector) return;
    const box = el.inspector;
    const node = singleNode();
    const edge = S.selEdgeId ? edgeById(S.selEdgeId) : null;

    if (S.sel.size > 1) {
      box.innerHTML = inspectorMulti();
      const toggle = box.querySelector('[data-act="toggle-fixed"]');
      toggle.indeterminate = !toggle.checked && !!box.querySelector('.fixed-chip-mark');
    } else if (node) {
      const opened=new Set(Array.from(box.querySelectorAll('.opt-rules[open]'),d=>d.dataset.rule));
      box.innerHTML = inspectorNode(node);
      box.querySelectorAll('.opt-rules').forEach(d=>{d.open=opened.has(d.dataset.rule);});
    } else if (edge) {
      box.innerHTML = inspectorEdge(edge);
    } else {
      box.innerHTML = inspectorDoc();
    }
    renderVariableManager();
    box.querySelectorAll('[data-effect-var]').forEach(target=>onInspectorChange({target}));
  }

  function expressionHTML(expr) {
    const vars=S.doc.variables || [];
    if(!vars.length) return '<div class="tip">先在下方「变量管理器」新建分组和变量，再设置条件。</div>';
    const selected=vars.find(v=>v.id===(expr&&expr.varId)) || vars[0];
    const value=expr || {varId:selected.id,op:'==',value:selected.type==='boolean'?true:0};
    const ops=selected.type==='boolean' ? [['==','等于'],['!=','不等于']] : [['==','等于'],['!=','不等于'],['>','大于'],['>=','大于等于'],['<','小于'],['<=','小于等于']];
    return '<div class="expr-row"><select data-expr="varId">'+variableOptions(value.varId)+'</select>'+
      '<select data-expr="op">'+ops.map(o=>'<option value="'+o[0]+'"'+(o[0]===value.op?' selected':'')+'>'+o[1]+'</option>').join('')+'</select>'+ 
      (selected.type==='boolean' ? '<select data-expr="value">'+booleanOptions(value.value)+'</select>' : '<input type="number" step="1" data-expr="value" value="'+Number(value.value||0)+'">')+'</div>';
  }

  function expressionText(expr) {
    const v=(S.doc.variables||[]).find(x=>x.id===expr.varId);
    const op=({ '==':'=','!=':'≠','>':'>','>=':'≥','<':'<','<=':'≤' })[expr.op] || expr.op;
    return (v?v.name:'?')+' '+op+' '+valueText(expr.value);
  }

  function conditionExpressions(n) {
    return Array.isArray(n.conditions) ? n.conditions : [];
  }

  function conditionGroups(conditions) {
    const groups = [];
    (Array.isArray(conditions) ? conditions : []).forEach((condition, index) => {
      if (index === 0 || condition.join === 'or' || !groups.length) groups.push([]);
      groups[groups.length - 1].push(condition);
    });
    return groups;
  }

  function conditionText(conditions) {
    const groups=conditionGroups(conditions), hasOr=groups.length>1;
    return groups.map(group => {
      const text = group.map(expressionText).join(' ');
      return hasOr && group.length > 1 ? '（' + text + '）' : text;
    }).join(' 或者 ');
  }

  function conditionBadgesHTML(conditions) {
    return (Array.isArray(conditions) ? conditions : []).map((condition, index) =>
      (index && condition.join === 'or' ? '<span class="condition-join condition-or">或者</span>' : '')+
      '<span class="choice-predicate">'+esc(expressionText(condition))+'</span>'
    ).join('');
  }

  function conditionEditor(holder, index) {
    const list=Array.isArray(holder.conditions)?holder.conditions:[];
    return '<div class="choice-condition-list">'+list.map((c,j)=>'<div class="choice-condition-row">'+expressionHTML(c).replace(/data-expr="([^"]+)"/g,'data-choice-cond="'+index+'" data-cond-expr="'+j+'" data-expr="$1"')+'<button class="del" data-act="del-choice-condition" data-idx="'+index+'" data-condition="'+j+'" title="删除条件">✕</button></div>').join('')+'</div><button class="btn" data-act="add-choice-condition" data-idx="'+index+'"'+(S.doc.variables.length?'':' disabled')+'>＋ 添加应满足条件</button>';
  }

  function conditionNodeEditor(n) {
    const list=conditionExpressions(n);
    let h='<div class="condition-list">';
    list.forEach((condition, index) => {
      const joinValue = condition.join === 'or' ? 'or' : 'and';
      const join = index ? '<select class="condition-join-select" data-condition-join="'+index+'" aria-label="条件之间的关系" title="默认与上一条同组；需要新分组时选择“或者”"><option value="and"'+(joinValue==='and'?' selected':'')+'>并且</option><option value="or"'+(joinValue==='or'?' selected':'')+'>或者</option></select>' : '<span class="condition-and">满足</span>';
      h+='<div class="condition-rule">'+join+expressionHTML(condition).replace(/data-expr="([^"]+)"/g,'data-cond-expr="'+index+'" data-expr="$1"')+'<button class="del" data-act="del-condition" data-idx="'+index+'" title="删除条件">✕</button></div>';
    });
    h+='</div>';
    const addLabel='＋ 添加条件';
    h+='<div class="condition-add-row"><button class="btn" data-act="add-condition"'+(S.doc.variables.length?'':' disabled')+'>'+addLabel+'</button><button class="btn" data-act="add-condition-group"'+(S.doc.variables.length&&list.length?'':' disabled')+'>＋ 添加或者分组</button></div>';
    h+='<div class="tip condition-help">同一组内为“并且”，组与组之间为“或者”；节点上不显示默认的“并且”。'+(!S.doc.variables.length?' 请先在下方「变量管理器」新建分组和变量。':'')+'</div>';
    return h;
  }

  function effectText(f){
    const name=S.doc.variables.find(v=>v.id===f.varId)?.name||'?';
    return name+' '+(f.op==='toggle'?'反转':f.op==='add'?(f.value>=0?'+':'')+f.value:'= '+valueText(f.value));
  }
  function effectStack(o){
    return o.effects?.length?'<span class="effect-stack">'+o.effects.map(f=>'<span class="opt-effect">'+esc(effectText(f))+'</span>').join('')+'</span>':'';
  }
  function choiceLabel(o,label){
    const conditions=conditionExpressions(o);
    return '<span class="choice-content"><span class="choice-copy"><span class="choice-title">'+esc(label)+'</span>'+conditions.map(c=>'<span class="choice-predicate">'+esc(expressionText(c))+'</span>').join('')+'</span>'+effectStack(o)+'</span>';
  }
  function effectEditor(holder, index) {
    const effects=(holder.type==='ending'?holder:holder.options[index]).effects||[];
    return `<div class="effect-editor"><select data-effect-var="${index}">${variableOptions(null, 'effect')}</select>
      <select data-effect-op="${index}"><option value="add">增加</option><option value="set">设为</option><option value="toggle">反转</option></select>
      <span class="effect-value-wrap"><input type="number" step="1" data-effect-value="${index}" value="1"><select data-effect-bool-value="${index}">${booleanOptions(true)}</select></span>
      <button class="btn" data-act="add-effect" data-idx="${index}"${S.doc.variables.length?'':' disabled'}>添加效果</button></div>
      <div class="effect-list">${effects.map((fx,j)=>`<div class="effect-chip">${esc(effectText(fx))} <button class="del" data-act="del-effect" data-idx="${index}" data-effect="${j}">✕</button></div>`).join('')}</div>`;
  }

  function conditionsPass(conditions, values) {
    return (Array.isArray(conditions) ? conditions : []).every(c=>testExpression(c, values));
  }

  function conditionNodePass(conditions, values) {
    const groups = conditionGroups(conditions);
    return !groups.length || groups.some(group => group.every(c=>testExpression(c, values)));
  }

  /* ============================ 变量管理器 ============================ */

  // 折叠是本机视图偏好，不进入剧本、撤销栈或云端摘要；追踪只在当前编辑会话有效。
  const vm = {project:null, folded:false, closed:new Set(), tracking:'', hiddenKinds:new Set(),
    query:'', filterClosed:new Set()};
  function setVariableQuery(value) {
    vm.query = value;
    vm.filterClosed.clear();
  }
  function syncVariableView() {
    if (vm.project !== PROJ.id) {
      vm.project = PROJ.id;
      setVariableQuery('');
      vm.tracking = '';
      vm.hiddenKinds.clear();
      let prefs;
      try { prefs = JSON.parse(localStorage.getItem('bs.varPanel.' + PROJ.id)); } catch {}
      vm.folded = prefs?.folded === true;
      vm.closed = new Set(Array.isArray(prefs?.closed) ? prefs.closed : []);
    }
    if (vm.tracking && !S.doc.variables.some(v => v.id === vm.tracking)) vm.tracking = '';
  }
  function rememberVariableView() {
    try { localStorage.setItem('bs.varPanel.' + PROJ.id, JSON.stringify({folded:vm.folded, closed:[...vm.closed]})); } catch {}
  }
  function variableBuckets() {
    const groups = (S.doc.variableGroups || []).map(g => ({...g, items:[]}));
    const byId = new Map(groups.map(g => [g.id, g]));
    const loose = {id:'', name:'未分组', items:[]};
    for (const v of S.doc.variables) (byId.get(v.groupId) || loose).items.push(v);
    if (loose.items.length) groups.push(loose);
    return groups;
  }
  function variableType(v) { return v.type === 'boolean' ? '布尔' : '整数'; }
  function variableOptions(selected, mode) {
    return variableBuckets().map(g => {
      const html = g.items.filter(v => mode !== 'score' || v.type === 'integer').map(v =>
        `<option value="${esc(v.id)}"${v.id === selected ? ' selected' : ''}>${esc(v.name || '未命名')}${mode === 'effect' ? ' · ' + variableType(v) : ''}</option>`
      ).join('');
      return html && S.doc.variableGroups?.length ? `<optgroup label="${esc(g.name)}">${html}</optgroup>` : html;
    }).join('');
  }

  // 变量名汇总整个剧本中已启用的引用；画布仍逐节点区分两种判断。
  const usageLabels = {none:'未使用', write:'仅修改值', check:'仅用于判断', both:'修改值和判断'};
  function variableUsage(rows) {
    const write = rows.some(r => r.kind === 'write');
    const check = rows.some(r => r.kind === 'option' || r.kind === 'condition');
    return write ? (check ? 'both' : 'write') : (check ? 'check' : 'none');
  }

  function variableRow(v, rows = []) {
    const id = esc(v.id), bool = v.type === 'boolean';
    const count = rows.length, usage = variableUsage(rows);
    const grip = '拖动排序或移到其他分组；方向键 ↑↓ 排序，←→ 换组';
    return `<div class="var-item${vm.tracking === v.id ? ' is-tracked' : ''}" data-var-usage="${usage}" data-vid="${id}">
      <button type="button" class="vm-grip" title="${grip}" aria-label="移动${esc(v.name)}，${grip}"></button>
      <div class="var-body">
      <div class="var-row">
        <input data-var="name" data-vid="${id}" value="${esc(v.name)}" aria-label="变量名称" placeholder="变量名" title="${usageLabels[usage]} · ${count} 处引用">
        <select data-var="type" data-vid="${id}" aria-label="变量类型"><option value="integer"${bool?'':' selected'}>整数</option><option value="boolean"${bool?' selected':''}>布尔</option></select>
        ${bool ? `<select data-var="initial" data-vid="${id}" aria-label="初始值">${booleanOptions(v.initial)}</select>` : `<input type="number" step="1" data-var="initial" data-vid="${id}" value="${Number(v.initial || 0)}" aria-label="初始值">`}
      </div>
      <div class="var-actions">
        <button class="vm-link subtle" data-act="add-note" data-vid="${id}"${v.note ? ' hidden' : ''}>添加备注</button>
        <button class="vm-link" data-act="track-var" data-vid="${id}" aria-pressed="${v.id === vm.tracking}" title="查看引用并高亮画布上的相关节点">${v.id === vm.tracking ? '结束追踪' : '追踪引用'} · ${count}</button>
        <button class="vm-link vm-danger" data-act="delvar" data-vid="${id}" title="删除变量">删除</button>
      </div>
      ${v.note ? variableNote(v) : ''}</div></div>`;
  }
  function variableNote(v) {
    return `<textarea class="vm-note" rows="2" data-var="note" data-vid="${esc(v.id)}" aria-label="变量备注" placeholder="写下变量的用途…">\n${esc(v.note)}</textarea>`;
  }

  function variableSection(refs) {
    const header = `<div class="vm-line"><button class="vm-fold" data-act="fold-vars" aria-expanded="${!vm.folded}">变量管理器 <small>${S.doc.variables.length}</small></button>
      ${vm.folded ? '' : '<button class="vm-link" data-act="add-group">＋ 新建分组</button>'}</div>`;
    const body = vm.folded ? '' : `<div class="vm-search"><input type="search" id="vm-search" placeholder="搜索变量名、备注或分组" aria-label="搜索变量名、备注或分组" autocomplete="off" value="${esc(vm.query)}"></div>
      <div class="vm-groups">${variableGroupsHTML(refs)}</div>`;
    return `<section class="insp-section vars-section">${header}${body}</section>`;
  }
  function variableGroupsHTML(refs) {
    const query = vm.query.trim().toLowerCase();
    const matches = text => (text || '').toLowerCase().includes(query);
    const hidden = [];
    const body = variableBuckets().map(g => {
      const id = esc(g.id), closed = (query ? vm.filterClosed : vm.closed).has(g.id);
      const items = !query || matches(g.name) ? g.items : g.items.filter(v => matches(v.name) || matches(v.note));
      if (query && !items.length && !matches(g.name)) {
        // 拖动搜索结果时仍能移入未匹配的分组，不改变已有结果的位置。
        hidden.push(`<div class="vm-drop-group" data-group="${id}">移到「${esc(g.name)}」</div>`);
        return '';
      }
      return `<section class="vm-group" data-group="${id}">
        <div class="vm-line"><button class="vm-fold" data-act="fold-group" aria-expanded="${!closed}" title="${esc(g.name)}"><span>${esc(g.name)}</span><small>${items.length === g.items.length ? items.length : items.length + '/' + g.items.length}</small></button>
          ${g.id ? '<button class="vm-link subtle" data-act="rename-group">改名</button><button class="vm-link subtle" data-act="remove-group" title="解散分组，保留所有变量">解散</button>' : ''}</div>
        ${closed ? '' : `<div class="var-list">${items.length ? '<div class="var-row var-labels"><span>变量名</span><span>类型</span><span>初始值</span></div>' : ''}
          ${items.map(v => variableRow(v, refs.get(v.id))).join('')}
          <button class="vm-add" data-act="addvar">＋ 新建变量</button></div>`}
      </section>`;
    }).join('');
    return body ? body + hidden.join('') : `<p class="vm-empty" role="status">${query ? '没有匹配的变量或分组' : '先新建分组，再在组内添加变量。'}</p>`;
  }
  function filterVariables(value) {
    setVariableQuery(value);
    // 只更新列表，避免打断中文输入法、光标和搜索框焦点。
    $('.vm-groups', el.inspector).innerHTML = variableGroupsHTML(variableReferences());
  }

  function revealVariable(v, editName) {
    vm.folded = false;
    setVariableQuery('');
    vm.closed.delete(v.groupId || '');
    rememberVariableView();
    renderInspector();
    const input = $$('[data-var="name"]', el.inspector).find(t => t.dataset.vid === v.id);
    input?.closest('.var-item').scrollIntoView({block:'nearest'});
    if (editName && input) { input.focus(); input.select(); }
  }

  function editGroup(group) {
    const doc = S.doc;
    const ref = openModal({
      title:group ? '重命名分组' : '新建分组',
      body:`<div class="field vm-form"><label for="vm-group-name">分组名称</label><input id="vm-group-name" placeholder="例如：角色好感度" value="${esc(group?.name)}"><div class="vm-error" role="alert"></div></div>`,
      footer:`<div class="grow"></div><button class="btn" data-close>取消</button><button class="btn accent" id="vm-save-group">${group ? '保存' : '创建分组'}</button>`
    });
    const input = $('#vm-group-name', ref.modal);
    function save() {
      if (doc !== S.doc || !ref.modal.isConnected) { ref.close(); return; }
      const name = input.value.trim(), groups = doc.variableGroups || [];
      if (!name || name === '未分组' || groups.some(g => g !== group && g.name === name)) {
        $('.vm-error', ref.modal).textContent = !name ? '请输入分组名称' : '该名称已使用，请换个名字';
        input.focus(); return;
      }
      commitNow();
      const id = group?.id || uid('vg');
      if (group) group.name = name;
      else (doc.variableGroups ||= []).push({id, name});
      setVariableQuery('');
      ref.close();
      renderInspector(); commitNow();
      $$('.vm-group', el.inspector).find(t => t.dataset.group === id)?.scrollIntoView({block:'nearest'});
    }
    $('#vm-save-group', ref.modal).onclick = save;
    input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } };
    input.focus(); input.select();
  }

  function handleVariableAction(btn, act) {
    const gid = btn.closest('.vm-group')?.dataset.group;
    const groups = S.doc.variableGroups || [], group = groups.find(g => g.id === gid);
    const v = btn.dataset.vid && S.doc.variables.find(x => x.id === btn.dataset.vid);
    if (act === 'fold-vars' || act === 'fold-group') {
      const closed = vm.query.trim() ? vm.filterClosed : vm.closed;
      if (act === 'fold-vars') vm.folded = !vm.folded;
      else if (closed.has(gid)) closed.delete(gid); else closed.add(gid);
      rememberVariableView(); renderVariableManager();
    } else if (act === 'add-note' && v) {
      const body = btn.closest('.var-body');
      btn.hidden = true;
      body.insertAdjacentHTML('beforeend', variableNote(v));
      $('.vm-note', body).focus();
    } else if (act === 'add-group') editGroup();
    else if (act === 'rename-group' && group) editGroup(group);
    else if (act === 'remove-group' && group) {
      const count = S.doc.variables.filter(x => x.groupId === gid).length;
      showConfirm(`解散「${group.name}」？${count ? `组内 ${count} 个变量将移到「未分组」，节点引用全部保留。` : '这是一个空分组。'}`, '解散分组', () => {
        if (!S.doc.variableGroups?.includes(group)) return;
        commitNow();
        for (const x of S.doc.variables) if (x.groupId === gid) delete x.groupId;
        S.doc.variableGroups = groups.filter(g => g !== group);
        setVariableQuery('');
        vm.closed.delete(gid); vm.closed.delete(''); rememberVariableView();
        renderInspector(); commitNow();
      });
    } else if (act === 'addvar' && (group || gid === '')) {
      commitNow();
      let i = 1;
      const names = new Set(S.doc.variables.map(x => x.name));
      while (names.has('新变量' + i)) i++;
      const added = {id:uid('v'), name:'新变量' + i, type:'integer', initial:0, ...(gid ? {groupId:gid} : {})};
      S.doc.variables.push(added);
      revealVariable(added, true); commitNow();
    } else if (act === 'delvar' && v) confirmVariableChange(v);
    else if (act === 'track-var' && v) trackVariable(v.id === vm.tracking ? '' : v.id);
    else if (act === 'stop-tracking') trackVariable('');
    else if (act === 'ref-jump') jumpToReference(btn);
    else if (act === 'fold-refs') {
      const key = btn.dataset.kind;
      if (vm.hiddenKinds.has(key)) vm.hiddenKinds.delete(key); else vm.hiddenKinds.add(key);
      btn.setAttribute('aria-expanded', String(!vm.hiddenKinds.has(key)));
      btn.nextElementSibling.hidden = vm.hiddenKinds.has(key);
    }
  }

  // 变量顺序由原数组保存。以目标卡片 ID 而非列表下标定位，过滤时不重排其他变量。
  function moveVariable(v, gid, anchorId, after, keyboard = false) {
    const vars = S.doc.variables, from = vars.indexOf(v);
    if (from < 0 || anchorId === v.id || (gid && !S.doc.variableGroups?.some(g => g.id === gid))) return;
    const rest = vars.slice();
    rest.splice(from, 1);
    let to = rest.length;
    if (anchorId) {
      to = rest.findIndex(x => x.id === anchorId && (x.groupId || '') === gid);
      if (to < 0) return;
      if (after) to++;
    } else {
      for (let i = rest.length - 1; i >= 0; i--) {
        if ((rest[i].groupId || '') === gid) { to = i + 1; break; }
      }
    }
    if (from === to && (v.groupId || '') === gid) return;
    commitNow();
    if (gid) v.groupId = gid; else delete v.groupId;
    rest.splice(to, 0, v);
    S.doc.variables = rest;
    commitNow();
    vm.closed.delete(gid); vm.filterClosed.delete(gid); rememberVariableView();
    const q = vm.query.trim().toLowerCase();
    if (q && ![v.name, v.note, S.doc.variableGroups?.find(g => g.id === gid)?.name || '未分组'].some(s => s?.toLowerCase().includes(q))) setVariableQuery('');
    // 保留检查器里尚未点「添加效果」的选择，不重建节点表单。
    for (const menu of $$('[data-effect-var], [data-expr="varId"], [data-seq-var]', el.inspector)) {
      const mode = menu.hasAttribute('data-seq-var') ? 'score' : menu.hasAttribute('data-effect-var') ? 'effect' : '';
      menu.innerHTML = (mode === 'score' ? '<option value="">请选择</option>' : '') + variableOptions(menu.value, mode);
    }
    renderVariableManager();
    const item = $$('.var-item', el.inspector).find(t => t.dataset.vid === v.id);
    if (!item) return;
    if (keyboard) $('.vm-grip', item).focus({preventScroll:true});
    item.scrollIntoView({block:'nearest'});
  }

  function moveVariableByKey(e) {
    if (!e.target.matches('.vm-grip') || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key) || activeDrag) return;
    e.preventDefault(); e.stopPropagation();
    const item = e.target.closest('.var-item'), group = item.closest('.vm-group');
    const v = S.doc.variables.find(x => x.id === item.dataset.vid);
    if (!v) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const groups = variableBuckets();
      const target = groups[groups.findIndex(g => g.id === group.dataset.group) + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (target) moveVariable(v, target.id, null, true, true);
    } else {
      const after = e.key === 'ArrowDown';
      const sibling = after ? item.nextElementSibling : item.previousElementSibling;
      if (sibling?.matches('.var-item')) moveVariable(v, group.dataset.group, sibling.dataset.vid, after, true);
    }
  }

  function dragVariable(e) {
    if (activeDrag || e.button !== 0 || !e.isPrimary || e.target.closest('input,textarea,select,button:not(.vm-grip)')) return;
    const item = e.target.closest('.var-item');
    if (!item) return;
    const v = S.doc.variables.find(x => x.id === item.dataset.vid);
    if (!v) return;
    const panel = el.inspector, list = item.closest('.vm-groups');
    let marker, badge, point, frame, lastTime;
    function aim(ev) {
      if (marker) delete marker.dataset.insert;
      marker = null;
      const group = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-group]');
      if (!group || !list.contains(group)) return;
      const cards = $$('.var-item', group);
      const target = cards.find(c => {
        const r = c.getBoundingClientRect();
        return ev.clientY < r.bottom + 3;
      }) || cards.at(-1);
      if (target === item) return;
      const box = target?.getBoundingClientRect();
      const after = !box || ev.clientY > box.top + box.height / 2;
      marker = target || group;
      marker.dataset.insert = !target ? 'group' : after ? 'after' : 'before';
      return [group.dataset.group, target?.dataset.vid, after];
    }
    function scroll(now) {
      frame = 0;
      const rect = panel.getBoundingClientRect();
      if (point.clientX < rect.left || point.clientX > rect.right || point.clientY < rect.top || point.clientY > rect.bottom) return;
      const top = $('.insp-head', panel)?.getBoundingClientRect().bottom || rect.top;
      const rate = edgeRate(point.clientY - top, rect.bottom - top);
      if (!rate) return;
      const old = panel.scrollTop;
      panel.scrollTop += rate * Math.min(40, now - lastTime) * 0.65;
      lastTime = now;
      if (panel.scrollTop !== old) aim(point);
      frame = requestAnimationFrame(scroll);
    }
    beginDrag(e, ev => {
      if (!badge) {
        list.classList.add('vm-dragging'); item.classList.add('vm-origin');
        badge = document.createElement('div'); badge.className = 'vm-drag-badge';
        badge.textContent = v.name || '未命名'; document.body.append(badge);
      }
      point = ev;
      badge.style.left = Math.max(2, ev.clientX - badge.offsetWidth - 14) + 'px';
      badge.style.top = Math.max(2, ev.clientY - badge.offsetHeight / 2) + 'px';
      aim(ev);
      if (!frame) { lastTime = performance.now(); frame = requestAnimationFrame(scroll); }
    }, (cancelled, moved, up) => {
      const target = !cancelled && moved && item.isConnected && aim(up);
      cancelAnimationFrame(frame);
      if (marker) delete marker.dataset.insert;
      badge?.remove(); item.classList.remove('vm-origin'); list.classList.remove('vm-dragging');
      if (target) moveVariable(v, ...target);
    }, {canvas:panel});
  }

  // 颜色、追踪与高亮只统计当前模式的绑定。仅清理前的影响清单需要包含停用规则。
  const referenceKinds = {write:'值修改', option:'选项判断', condition:'条件判断'};
  function variableReferences(onlyId, {includeInactive = false} = {}) {
    const index = new Map();
    for (const n of S.doc.nodes) {
      function add(id, kind, rule, label, inactive, optionIndex) {
        if (!id || (onlyId && id !== onlyId) || (inactive && !includeInactive)) return;
        if (!index.has(id)) index.set(id, []);
        index.get(id).push({n, kind, rule, label, inactive, optionIndex});
      }
      for (const fx of n.effects || []) add(fx.varId, 'write', fx, '结局奖励', n.type !== 'ending');
      if (n.sequence?.varId) add(n.sequence.varId, 'write', null, `连选计分 · ${n.sequence.answers.length} 轮`, !isSequence(n));
      let group = 1;
      for (const c of n.conditions || []) {
        if (c.join === 'or') group++;
        add(c.varId, 'condition', c, '条件组 ' + group, n.type !== 'condition');
      }
      (n.options || []).forEach((o,i) => {
        const label = `选项 ${i + 1} · ${o.text?.trim() || '未命名'}`;
        const inactive = n.type !== 'choice' || isSequence(n);
        for (const fx of o.effects || []) add(fx.varId, 'write', fx, label, inactive, i);
        for (const c of o.conditions || []) add(c.varId, 'option', c, label, inactive, i);
      });
    }
    return index;
  }

  function referenceDetail({kind,rule}) {
    if (!rule) return '答对 +1';
    if (kind === 'write') {
      if (rule.op === 'toggle') return '反转';
      if (rule.op === 'add') return (rule.value >= 0 ? '+' : '') + rule.value;
      return '设为 ' + valueText(rule.value);
    }
    return ({'==':'=', '!=':'≠', '>=':'≥', '<=':'≤'}[rule.op] || rule.op) + ' ' + valueText(rule.value);
  }
  function referenceSummary(rows) {
    return `共 ${rows.length} 处引用 · ${new Set(rows.map(r => r.n.id)).size} 个节点`;
  }
  function referenceList(rows, confirm = false) {
    if (!rows.length) return '<p class="vm-empty">当前没有启用的规则引用此变量。</p>';
    return Object.entries(referenceKinds).map(([kind, label]) => {
      const items = rows.filter(r => r.kind === kind);
      if (!items.length) return '';
      const collapsed = !confirm && vm.hiddenKinds.has(kind);
      const title = `<i class="vm-dot"></i>${label}<small>${items.length} 处</small>`;
      const head = confirm ? `<div class="vm-cat">${title}</div>` : `<button data-act="fold-refs" data-kind="${kind}" class="vm-fold" aria-expanded="${!collapsed}">${title}</button>`;
      return `<section class="vm-kind vm-${kind}">${head}<div${collapsed ? ' hidden' : ''}>${items.map(r => {
        const node = (r.n.title || r.n.speaker || r.n.text || titleOf(r.n)).trim();
        const detail = `${r.inactive ? '暂未启用 · ' : ''}${r.label}`;
        const text = `<span><b>${esc(node)}</b><small>${esc(detail)}</small></span><strong>${esc(referenceDetail(r))}</strong>`;
        if (confirm) return `<div class="vm-ref">${text}</div>`;
        const opt = r.optionIndex == null || r.inactive ? '' : ` data-option-index="${r.optionIndex}"`;
        return `<button class="vm-ref" data-act="ref-jump" data-node="${esc(r.n.id)}"${opt} title="${esc(node + ' · ' + detail + ' · 点击定位')}"${S.sel.has(r.n.id) ? ' aria-current="true"' : ''}>${text}</button>`;
      }).join('')}</div></section>`;
    }).join('');
  }

  function renderReferencePanel(rows) {
    const section = $('.vars-section', el.inspector);
    const old = section && $('.vm-trace', section);
    const top = old?.querySelector('.vm-refs')?.scrollTop || 0;
    old?.remove();
    if (!section || !vm.tracking || vm.folded) return;
    const v = S.doc.variables.find(x => x.id === vm.tracking);
    if (!v) return;
    rows ||= variableReferences(v.id).get(v.id) || [];
    const usage = variableUsage(rows);
    $('.vm-search', section).insertAdjacentHTML('afterend', `<section class="vm-trace" data-var-usage="${usage}">
      <div class="vm-line"><b title="${esc(v.name)}">${esc(v.name || '未命名')}</b><button class="vm-link" data-act="stop-tracking">结束追踪</button></div>
      <div class="vm-info">${variableType(v)} · 初始值 ${esc(valueText(v.initial))} · ${usageLabels[usage]}</div>
      <div class="vm-info">${referenceSummary(rows)}</div>
      <div class="vm-refs">${referenceList(rows)}</div></section>`);
    $('.vm-refs', section).scrollTop = top;
  }

  function renderVariableManager() {
    syncVariableView();
    const refs = vm.folded ? new Map() : variableReferences();
    const old = $('.vars-section', el.inspector);
    const html = variableSection(refs);
    if (old) old.outerHTML = html;
    else el.inspector.insertAdjacentHTML('beforeend', html);
    renderReferencePanel(refs.get(vm.tracking) || []);
  }

  function updateVariableMarks() {
    const legend = $('#vm-legend');
    const v = S.doc.variables.find(x => x.id === vm.tracking);
    const rows = v ? variableReferences(v.id).get(v.id) || [] : [];
    const uses = new Map();
    for (const r of rows) {
      if (!uses.has(r.n.id)) uses.set(r.n.id, new Set());
      uses.get(r.n.id).add(r.kind);
    }
    for (const card of el.nodes.children) {
      const kinds = uses.get(card.dataset.id);
      if (kinds) card.dataset.varUses = [...kinds].join(' ');
      else delete card.dataset.varUses;
    }
    legend.hidden = !v;
    legend.innerHTML = v ? `<button class="vm-link" data-show-refs title="查看引用明细">${esc(v.name || '未命名')} · ${uses.size} 个节点</button>` +
      Object.entries(referenceKinds).map(([kind,label]) => `<span class="vm-${kind}"><i class="vm-dot"></i>${label}</span>`).join('') +
      '<button class="vm-link" data-clear-refs aria-label="结束追踪" title="结束追踪 (Esc)">✕</button>' : '';
  }
  function showReferencePanel() {
    if (el.inspector.hidden) $('#panel-toggle').click();
    if (vm.folded) { vm.folded = false; rememberVariableView(); renderVariableManager(); }
    $('.vm-trace', el.inspector)?.scrollIntoView({block:'nearest'});
  }
  function trackVariable(id) {
    vm.tracking = id;
    vm.hiddenKinds.clear();
    renderVariableManager();
    updateVariableMarks();
    if (id) showReferencePanel();
  }
  function jumpToReference(btn) {
    const id = btn.dataset.node;
    if (!nodeById(id)) return;
    const scroll = btn.closest('.vm-refs').scrollTop;
    const offset = btn.closest('.vm-trace').getBoundingClientRect().top;
    selectNode(id, false);
    centerOn(id);
    if (btn.dataset.optionIndex != null) {
      const details = $$('.opt-rules', el.inspector)[Number(btn.dataset.optionIndex)];
      if (details) details.open = true;
    }
    // 切换节点会重建右栏；保留引用列表所在位置，便于逐条检查。
    const trace = $('.vm-trace', el.inspector);
    if (trace) {
      $('.vm-refs', trace).scrollTop = scroll;
      el.inspector.scrollTop += trace.getBoundingClientRect().top - offset;
    }
  }

  function removeVariableBindings(id) {
    const keep = item => item.varId !== id;
    for (const n of S.doc.nodes) {
      if (n.sequence?.varId === id) n.sequence.varId = '';
      if (n.conditions) n.conditions = filterConditionList(n.conditions, keep);
      if (n.effects) n.effects = n.effects.filter(keep);
      for (const o of n.options || []) {
        if (o.conditions) o.conditions = o.conditions.filter(keep);
        if (o.effects) o.effects = o.effects.filter(keep);
      }
    }
  }
  function confirmVariableChange(v, type) {
    const rows = variableReferences(v.id, {includeInactive:true}).get(v.id) || [];
    const active = rows.filter(r => !r.inactive);
    const inactiveCount = rows.length - active.length;
    const summary = inactiveCount ? `当前引用 ${active.length} 处 · 暂未启用 ${inactiveCount} 处 · 涉及 ${new Set(rows.map(r => r.n.id)).size} 个节点` : referenceSummary(rows);
    const action = type ? `改为${type === 'boolean' ? '布尔' : '整数'}` : '删除变量';
    const before = snapshot();
    function apply() {
      if (!S.doc.variables.includes(v) || snapshot() !== before) { toast('剧本已变化，请重新核对引用'); return; }
      commitNow();
      removeVariableBindings(v.id);
      if (type) {
        v.type = type;
        v.initial = type === 'boolean' ? Boolean(v.initial) : Number(v.initial);
      } else S.doc.variables = S.doc.variables.filter(x => x !== v);
      render(); commitNow();
      toast((type ? '已修改变量类型' : '已删除变量') + '，可按 Ctrl+Z 撤销');
    }
    if (type && !rows.length) { apply(); return; }
    const ref = openModal({
      title:action + ' · ' + (v.name || '未命名'),
      body:`<section class="vm-impact"><b>${summary}</b>
        ${rows.length ? `<p>确认后将清除以下绑定，保留节点和连线。${inactiveCount ? '暂未启用的规则也会清除，切回原模式时不会恢复。' : ''}${active.length ? '判断结果或可选路线可能改变。' : ''}${active.some(r => !r.rule) ? '连选计分变量将清空，需重新指定。' : ''}</p>` : ''}
        ${referenceList(rows, true)}</section>`,
      footer:`<div class="grow"></div><button class="btn" data-close>取消</button><button class="btn vm-confirm" id="cf-ok">${type ? '清除引用并' + action : '确认删除'}</button>`
    });
    $('.modal-foot [data-close]', ref.modal).focus();
    $('#cf-ok', ref.modal).onclick = () => { ref.close(); apply(); };
  }

  function sequenceEditor(n) {
    const plan = sequencePlan(n), seq = n.sequence;
    const scores = variableOptions(seq.varId, 'score');
    const counts = Array.from({length: MAX_ROUNDS - 1}, (_, i) =>
      `<option value="${i + 2}"${i + 2 === plan.count ? ' selected' : ''}>${i + 2} 轮</option>`).join('');
    const rows = n.options.map((o, i) => {
      const rounds = seq.answers.map((answer, k) => {
        const state = answer === o.id ? ' selected' : answer ? ' disabled' : '';
        return `<option value="${k + 1}"${state}>第 ${k + 1} 轮</option>`;
      }).join('');
      return `<div class="optrow"><span class="idx">${i + 1}</span>
        <input type="text" data-opt="${i}" value="${esc(o.text)}" aria-label="选项 ${i + 1}" placeholder="选项文字">
        <select data-seq-answer="${i}" aria-label="选项 ${i + 1} 的加分轮次"><option value="">不加分</option>${rounds}</select>
        <button class="del" data-act="delopt" data-idx="${i}" title="删除该选项">✕</button></div>`;
    }).join('');
    const hasRules = n.options.some(o => o.conditions?.length || o.effects?.length);
    return `<div class="insp-section seq-editor">
      <h3>连续选择 · 共用一个出口</h3>
      <div class="seq-settings">
        ${field('轮数', `<select data-seq-count aria-label="轮数">${counts}</select>`)}
        ${field('计分变量 · 整数', `<div class="seq-var"><select data-seq-var aria-label="计分变量"><option value="">请选择</option>${scores}</select><button class="mini" data-act="new-seq-var" title="新建整数计分变量">＋ 新建</button></div>`)}
      </div>
      <div class="seq-labels"><span>选项文字</span><span>加分轮次</span></div>
      <div class="optlist">${rows}</div>
      <button class="btn wide" data-act="addopt">＋ 添加一个选项</button>
      ${plan.problem ? `<div class="seq-warn" role="status">${esc(plan.problem)}</div>` : ''}
      <div class="tip">每轮选一项，选中本轮加分项得 +1。无论选对与否，下一轮都隐藏本轮加分项。要改派轮次，先把原项改为「不加分」。</div>
      ${hasRules ? '<div class="tip">普通选择的条件和效果已保留，切回普通选择后生效。</div>' : ''}
    </div>`;
  }

  function inspectorNode(n) {
    const t = TYPES[n.type] || TYPES.scene;
    const head = '<div class="insp-head">' +
      '<span class="pill" style="--pc:' + t.color + '">' + esc(t.label) + '</span>' +
      '<span class="node-title" style="flex:1;font-size:11.5px;color:#7b8798">' + esc(titleOf(n)) + '</span>' +
      '</div>';

    let h = head;
    h += '<div class="insp-section">';
    const typeField = field('节点类型',
      '<select data-prop="type">' + Object.keys(TYPES).map((k) =>
        '<option value="' + k + '"' + (k === n.type ? ' selected' : '') + '>' + TYPES[k].label + '</option>'
      ).join('') + '</select>');
    if (n.type === 'choice') {
      h += '<div class="row2">' + typeField + field('选择模式',
        `<select data-choice-mode aria-label="选择模式"><option value="normal">普通选择</option><option value="sequence"${isSequence(n) ? ' selected' : ''}>连续选择</option></select>`) + '</div>';
    } else h += typeField;
    h += field('标题 / 分镜名', inputHTML('title', n.title, '例如：天台 · 放学后'));
    h += '<label class="fixed-toggle"><input type="checkbox" data-prop="fixed"' + (n.fixed ? ' checked' : '') + '> <span>固定节点位置</span></label>';
    h += '<div class="tip fixed-tip">自动整理会保留这个位置并避开节点；手动拖动不会解除固定。</div>';
    h += '</div>';

    if (n.type === 'scene' || n.type === 'start') {
      h += '<div class="insp-section"><h3>台词</h3>';
      h += field('说话人', inputHTML('speaker', n.speaker, '例如：我 / 她 / 旁白'));
      h += field('正文', textareaHTML('text', n.text, '这一屏要说的话、心理描写或旁白', 5));
      h += '</div>';
    }

    if (n.type === 'ending') {
      h += '<div class="insp-section"><h3>结局</h3>';
      h += '<label class="ending-out-toggle"><input type="checkbox" data-prop="hasOut"' + (n.hasOut ? ' checked' : '') + '> <span>允许连接到后续节点</span></label>';
      h += '<div class="tip" style="margin-top:7px;font-size:11px;color:#57626f;line-height:1.6">适合假结局后继续解锁真结局；关闭时此节点就是线路终点。</div>';
      h += field('结局描写', textareaHTML('text', n.text, '走到这里时，最后一段画面是什么', 5));
      h += '</div>';
    }

    if (n.type === 'note') {
      h += '<div class="insp-section"><h3>备注</h3>';
      h += field('内容', textareaHTML('text', n.text, '给自己看的备忘、待定设定、伏笔提醒', 6));
      h += '</div>';
    }

    if (n.type === 'ending') {
      h += '<div class="insp-section"><h3>结局变量效果</h3>'+effectEditor(n,0)+'</div>';
    }

    if (n.type === 'choice' || n.type === 'condition') {
      h += '<div class="insp-section"><h3>分支问题</h3>';
      h += field('提示文本', textareaHTML('text', n.text, n.type === 'choice' ? '她问出口的那句话' : '判定条件说明', 3));
      h += '</div>';
    }

    if (isSequence(n)) {
      h += sequenceEditor(n);
    } else if (n.type === 'choice') {
      h += '<div class="insp-section"><h3>选项与出口</h3>';
      h += '<div class="optlist">';
      n.options.forEach((o, i) => {
        const linked = !!edgeFromPort(n.id, o.id);
        h += '<div class="optrow">' +
          '<span class="idx" title="' + (linked ? '已连接' : '未连接') + '" style="' + (linked ? 'color:#3ddc97' : '') + '">' + (i + 1) + '</span>' +
          '<input type="text" data-opt="' + i + '" value="' + esc(o.text) + '" placeholder="选项文字">' +
          '<button class="del" data-act="delopt" data-idx="' + i + '" title="删除该选项">✕</button>' +
          '</div><details class="opt-rules" data-rule="'+esc(JSON.stringify([PROJ.id,n.id,o.id]))+'"><summary>选项条件与变量效果</summary>'+conditionEditor(o,i)+effectEditor(n,i)+'</details>';
      });
      h += '</div>';
      h += '<button class="btn wide" data-act="addopt">＋ 添加一个选项</button>';
      h += '<div class="tip" style="margin-top:9px;font-size:11px;color:#57626f;line-height:1.6">每个选项右侧有个圆点，从圆点拖到目标节点即可接线。</div>';
      h += '</div>';
    }

    if (n.type === 'condition') {
      h += '<div class="insp-section"><h3>条件出口</h3>';
      h += conditionNodeEditor(n);
      h += '</div>';
    }

    h += '<div class="insp-section"><h3>操作</h3><div class="row-btns">';
    h += '<button class="btn" data-act="dup" style="background:rgba(255,255,255,.045)">复制节点</button>';
    h += '<button class="btn" data-act="center" style="background:rgba(255,255,255,.045)">居中显示</button>';
    h += '<button class="btn" data-act="del" style="background:rgba(255,95,122,.12);color:#ff8fa3">删除</button>';
    h += '</div>';
    h += '<div style="margin-top:9px;font-size:10.5px;color:#4d5867">位置 ' + Math.round(n.x) + ', ' + Math.round(n.y) + '</div>';
    h += '</div>';

    return h;
  }

  function inspectorEdge(e) {
    const a = nodeById(e.from);
    const b = nodeById(e.to);
    const p = a ? outPorts(a).filter((x) => x.port === e.fromPort)[0] : null;
    let h = '<div class="insp-head"><span class="pill" style="--pc:#7c9cff">连线</span></div>';
    h += '<div class="insp-section">';
    h += '<div class="edge-box"><span>' + esc(titleOf(a)) + '</span><span class="arrow">→</span><span>' + esc(titleOf(b)) + '</span></div>';
    if (p && p.label) h += '<div style="font-size:11px;color:#57626f;margin:-4px 0 10px">出口：' + esc(p.label) + '</div>';
    h += field('连线标签', '<input type="text" data-eprop="label" value="' + esc(e.label || '') + '" placeholder="' + (isSequence(a) ? sequenceExit(a) : '可留空，例如：好感度 +3') + '">');
    h += field('连线颜色',`<div class="row-btns"><input type="color" aria-label="连线颜色" data-eprop="color" value="${e.color || (e.highlight?'#f59e0b':'#54657e')}"><button class="btn" data-act="reset-edge-color">恢复默认色</button></div>`);
    h += `<label class="fixed-toggle"><input type="checkbox" data-eprop="highlight" ${e.highlight?'checked':''}>高亮这条连线</label><div class="tip fixed-tip">颜色和高亮会随项目保存，并用于图片导出。</div>`;
    h += '<div class="row-btns"><button class="btn" data-act="del-edge" style="background:rgba(255,95,122,.12);color:#ff8fa3">删除这条连线</button></div>';
    h += '</div>';
    return h;
  }

  function inspectorMulti() {
    const ns = selectedNodes();
    const fixedCount = ns.filter(n => n.fixed).length;
    const allFixed = fixedCount === ns.length;
    const movable = ns.length - fixedCount;
    let h = '<div class="insp-head"><span class="pill">' + S.sel.size + ' 个节点</span></div>';
    h += '<div class="insp-section"><button class="btn primary" data-act="export-selection">导出选中节点图片</button><div class="tip">仅包含选中的节点和它们之间的连线。</div></div>';
    h += '<div class="insp-section"><h3>位置保护</h3>';
    h += '<label class="fixed-toggle"><input type="checkbox" data-act="toggle-fixed"' + (allFixed ? ' checked' : '') + '> <span>固定选中节点</span></label>';
    h += '<div class="tip fixed-tip">已固定 ' + fixedCount + ' / ' + ns.length + ' 个。自动整理、对齐和均分只移动未固定节点，仍可手动拖动。</div>';
    if (fixedCount && !allFixed) h += '<button class="btn" data-act="unfix">解除选中项的固定</button>';
    h += '</div>';
    h += '<div class="insp-section"><h3>批量操作</h3><div class="row-btns">';
    h += '<button class="btn" data-act="align-left"' + (movable < 2 ? ' disabled' : '') + ' style="background:rgba(255,255,255,.045)">左对齐</button>';
    h += '<button class="btn" data-act="align-top"' + (movable < 2 ? ' disabled' : '') + ' style="background:rgba(255,255,255,.045)">顶对齐</button>';
    h += '<button class="btn" data-act="dist-v"' + (movable < 3 ? ' disabled' : '') + ' style="background:rgba(255,255,255,.045)">纵向均分</button>';
    h += '<button class="btn" data-act="del" style="background:rgba(255,95,122,.12);color:#ff8fa3">删除</button>';
    h += '</div></div>';
    h += '<div class="insp-section"><h3>选中项</h3>';
    Array.from(S.sel).forEach((id) => {
      const n = nodeById(id);
      if (!n) return;
      const t = TYPES[n.type] || TYPES.scene;
      h += '<div class="chip" style="margin:0 0 6px"><span class="dot" style="background:' + t.color + '"></span>' + (n.fixed ? '<span class="fixed-chip-mark" title="已固定">◆</span>' : '') + esc(titleOf(n)) + '</div>';
    });
    h += '</div>';
    return h;
  }

  function inspectorDoc() {
    const d = S.doc;
    let h = '<div class="insp-head"><span class="pill" style="--pc:#7c9cff">剧本</span>' +
      '<span class="insp-title">' + esc(d.title || '未命名剧本') + '</span></div>';
    h += '<div class="insp-section"><h3>信息</h3>';
    h += field('剧本名', '<input type="text" data-doc="title" value="' + esc(d.title) + '" placeholder="未命名剧本">');
    h += field('简介', '<textarea data-doc="desc" rows="3" placeholder="导出图片时显示在剧本名右侧">' + esc(d.desc) + '</textarea>');
    h += '</div>';

    h += '<div class="insp-section"><h3>层间距</h3><div class="layer-gaps">';
    for(const [key,label] of [['gapRight','横向'],['gapDown','竖向']]){
      h += '<label class="field">'+label+'（格）<input type="number" min="3" max="1000" step="any" data-spacing="'+key+'" placeholder="自动" value="'+(d[key]??'')+'"></label>';
    }
    h += '</div><div class="tip">最少 3 格（72 px），可填小数。留空使用默认间距，点击「整理」生效。</div></div>';
    return h;
  }

  /* Windows WebDAV. One file per (project, writer); a version vector, never wall time,
     determines causality. Only the native host has access to saved credentials. */
  const Cloud = (() => {
    const preset = 'https://dav.jianguoyun.com/dav/';
    const slot = /^bs1-([A-Za-z0-9_-]{1,80})\.([a-f0-9]{32})\.json$/;
    const marker = /^bs2-([A-Za-z0-9_-]{1,80})\.state\.json$/;
    const strong = tag => /^"[!#-~]{1,256}"$/.test(tag);
    // Format 2 readers require a positive timestamp and expire at at + 30 days.
    // Use a reserved future value so even an older reader won't auto-purge an
    // undated entry. Never substitute a device clock for a missing server Date.
    const manualTrash = Date.UTC(9999,11,31);
    const expiry = m => m.at===manualTrash ? Infinity : m.at+30*DAY;
    const markerName = id => `bs2-${id}.state.json`;
    const inBin = m => m?.phase==='trash' || m?.phase==='purging';
    const stopped = m => !!m && m.phase!=='live';
    const authFailure = message => /HTTP (401|403)\b/.test(message);
    const sizeText = n => n>=1048576?(n/1048576).toFixed(2)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
    const eligible = id => /^[a-zA-Z0-9_-]{1,80}$/.test(id) && !id.startsWith('davcopy_');
    const random = () => crypto.randomUUID().replaceAll('-','');
    const stamp = () => new Date().toLocaleString('zh-CN',{hour12:false});
    const digest = async obj => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(obj)))),n=>n.toString(16).padStart(2,'0')).join('');
    const busySave = new Map(), failedSave = new Set();
    let cfg={}, state=null, pending=null, saveJob, retryJob, retries=0, leaving=false, editing=false;
    let info='未启用', error=false, view=null, cloudIds=[], cloudIndex=new Map(), needsSync=false;
    let controls=new Map(), serverNow=0, manager=null;
    const selected = id => cfg.all || (cfg.ids||'').split(',').includes(id);
    const call = (cmd,args={}) => HOST.call('dav'+cmd,{scope:cfg.scope,...args},['Verify','Put','Delete'].includes(cmd)?180000:65000);
    function status(text,bad=false) {
      info=text; error=bad;
      const b=$('#dav-pill');
      b.hidden=!cfg.enabled && !bad;
      b.textContent=bad?'☁ 需处理':pending?'☁ 同步中':needsSync?'☁ 待同步':'☁ 云同步';
      b.classList.toggle('dav-bad',bad); b.title=text;
      if(view) view.refresh();
      if(manager) manager.render();
    }
    function record(text,bad=false) {
      status(text,bad);
      if(state) state.log=[{time:stamp(),text},...state.log].slice(0,15);
    }
    const persist = () => call('StateSet',{text:JSON.stringify(state)});
    async function readState() {
      state=null; cloudIds=[]; cloudIndex=new Map(); controls=new Map(); serverNow=0;
      if(!cfg.enabled) return;
      const raw=await call('StateGet');
      const saved=raw?JSON.parse(raw):{format:1,writer:random(),base:{},cache:{},log:[],conflicts:{}};
      if(saved.format!==1 || !/^[a-f0-9]{32}$/.test(saved.writer) || !saved.base || !saved.cache || !saved.conflicts || !Array.isArray(saved.log))
        throw Error('本机同步记录无法识别，已暂停同步');
      for(const field of ['known','paused','queue']) {
        if(saved[field]===undefined) saved[field]={};
        if(!saved[field] || typeof saved[field]!=='object' || Array.isArray(saved[field])) throw Error('删除记录无法识别，已暂停同步');
      }
      state=saved;
      if(!raw) await persist();
    }
    // Local metadata such as save time and folder are not edits. Rebuild through the
    // editor schema, so machine-specific fields cannot be uploaded or used as paths.
    async function inspectFile(raw,id) {
      if(!raw || raw.id!==id || raw.version!==2 || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || typeof raw.title!=='string')
        throw Error('剧本格式或编号不匹配，已跳过');
      const doc=normalizeDoc(raw);
      if(doc.nodes.length!==raw.nodes.length || doc.edges.length!==raw.edges.length || doc.variables.length!==(raw.variables||[]).length ||
          doc.nodes.some((n,i)=>n.id!==raw.nodes[i].id || n.type!==raw.nodes[i].type || !Object.hasOwn(TYPES,n.type)))
        throw Error('剧本含无效节点、连线或变量，未覆盖本地项目');
      const project=projectFile(doc,id);
      delete project._folder; delete project.updatedAt;
      // Node width is recomputed by renderNodes on each screen.
      for(const n of project.nodes) delete n.w;
      return {project,hash:await digest(project)};
    }
    const covers = (a,b) => Object.keys(b).every(k=>(a[k]||0)>=b[k]);
    function join(...clocks) {
      const result={};
      for(const clock of clocks) for(const [k,n] of Object.entries(clock)) result[k]=Math.max(n,result[k]||0);
      return result;
    }
    function heads(rows) {
      return rows.filter(a=>!rows.some(b=>a!==b && covers(b.clock,a.clock) && !covers(a.clock,b.clock)));
    }
    function cachedSlot(item) {
      const hit=state.cache[item.name];
      const listTag=item.listTag??item.etag;
      return hit?.bytes && listTag===hit.etag && (hit.listTag??hit.etag)===listTag && strong(listTag) ? hit : null;
    }
    async function readSlot(item,id,full=false,refresh=full) {
      const hit=!refresh && !full && cachedSlot(item);
      if(hit) return hit;
      const listTag=item.listTag??item.etag;
      const file=await call('Get',{name:item.name});
      let env;
      try { env=JSON.parse(file.text); } catch { throw Error('云端剧本无法解析，未改写本地项目'); }
      const writer=slot.exec(item.name)[2];
      if(env?.format!==1 || !env.clock || !env.clock[writer] || Object.keys(env.clock).length>256 ||
         !Object.entries(env.clock).every(([k,n])=>/^[a-f0-9]{32}$/.test(k) && Number.isSafeInteger(n) && n>0 && n<1e12) ||
         env.check!==await digest([env.clock,env.project])) throw Error('云端副本版本或校验值异常，未覆盖');
      const doc=await inspectFile(env.project,id);
      if(JSON.stringify(doc.project)!==JSON.stringify(env.project))
        throw Error('云端剧本含不能无损读取的内容，已保留本地版本');
      const row={name:item.name,listTag,etag:file.etag,revision:file.revision,bytes:file.bytes,clock:env.clock,hash:doc.hash,title:doc.project.title};
      state.cache[item.name]=row;
      return full?{...row,project:doc.project}:row;
    }
    async function load(row,id) {
      const fresh=await readSlot(row,id,true);
      if(row.revision!==fresh.revision) throw Error('同步期间云端已更新，稍后重试');
      return fresh;
    }
    // One conditional control file per project. Trash freezes the exact revisions;
    // only trash -> purging may release bytes. The last, content-free marker stays
    // in the directory even after all writers have been offline for months.
    function tracked(id) {
      return !!(cfg.enabled && state && eligible(id) && (state.base['@'+id] || cloudIndex.has(id) || state.queue['@'+id]));
    }
    async function skipLocal(id) {
      if(pending || editing || state.queue['@'+id]) throw Error('请先完成同步或撤销待同步删除');
      const key='@'+id, old=state.paused[key];
      state.paused[key]='local';
      try { await persist(); } catch(e) { if(old) state.paused[key]=old; else delete state.paused[key]; throw e; }
    }
    function visibleCloud() {
      cloudIds=[...cloudIndex.keys()].filter(id=>!stopped(controls.get(id)));
    }
    async function readControl(item,id,clock) {
      const cached=controls.get(id);
      if((clock.now || clock.checked) && cached && strong(item.etag) && item.etag===cached.etag && (cached.listTag??cached.etag)===item.etag) return cached;
      const file=await call('Get',{name:item.name});
      clock.checked=true;
      if(!clock.now) clock.now=file.now||0;
      let raw;
      try { raw=JSON.parse(file.text); } catch { throw Error('云端删除记录无法解析，已暂停同步'); }
      const {check,...m}=raw||{}, parts=m.parts;
      if(m.format!==2 || m.id!==id || !['trash','purging','gone','live'].includes(m.phase) ||
          !['all','cloud'].includes(m.kind) || !/^[0-9a-f]{32}$/.test(m.nonce) ||
          !Number.isSafeInteger(m.serial) || m.serial<1 || !Number.isSafeInteger(m.gen) || m.gen<0 || m.gen>m.serial ||
          !Number.isSafeInteger(m.at) || m.at<=0 || typeof m.title!=='string' || m.title.length>200 ||
          !Array.isArray(parts) || parts.length>749 || !!parts.length!==inBin(m) ||
          !parts.every(p=>Array.isArray(p) && p.length===3 && slot.exec(p[0])?.[1]===id && /^[0-9a-f]{64}$/.test(p[1]) && Number.isSafeInteger(p[2]) && p[2]>0 && p[2]<=8388608) ||
          new Set(parts.map(p=>p[0])).size!==parts.length || check!==await digest(m))
        throw Error('云端删除记录校验失败，未更改项目');
      const prior=state.known['@'+id];
      if(prior && (m.serial<prior.serial || m.gen<prior.gen || m.serial===prior.serial && file.revision!==prior.revision))
        throw Error('删除记录已回退，保留本机项目');
      return {...m,revision:file.revision,etag:file.etag,listTag:item.etag};
    }
    function rememberControl(m) {
      state.known['@'+m.id]={revision:m.revision,serial:m.serial,gen:m.gen,phase:m.phase};
    }
    async function scan() {
      ensureRunning();
      const listing=await call('List'), files=new Map(), marks=new Map(), names=new Set();
      const clock={now:listing.now,checked:false};
      for(const item of listing.items) {
        const match=marker.exec(item.name), id=(match||slot.exec(item.name))?.[1];
        if(!id || !eligible(id)) continue;
        if(names.has(item.name)) throw Error('云端清单包含重复文件，已暂停同步');
        names.add(item.name);
        if(match) marks.set(id,await readControl(item,id,clock));
        else {
          if(!files.has(id)) files.set(id,[]);
          files.get(id).push(item);
        }
      }
      for(const key of Object.keys(state.known)) if(!marks.has(key.slice(1)))
        throw Error('云端删除记录缺失，已暂停同步。请核对账号、目录和网盘历史版本');
      for(const m of marks.values()) rememberControl(m);
      serverNow=clock.now; controls=marks; cloudIndex=files; visibleCloud();
    }
    function guardTag(row) {
      // Quoting is not part of the opaque identifier. This comparison only
      // detects stale listings; a weak GET is still weak and must use a lock.
      const value=tag=>{
        const opaque=tag.replace(/^W\//i,'');
        return strong(opaque)?opaque.slice(1,-1):opaque;
      };
      if(row.listTag && row.etag && value(row.listTag)!==value(row.etag))
        throw reviewRequired('云端目录与文件的版本号不一致，已停止操作。请刷新列表核对版本');
      return row.etag||row.listTag||'';
    }
    async function changeControl(id,fields) {
      const old=controls.get(id);
      const m={format:2,id,serial:(old?.serial||0)+1,gen:old?.gen||0,nonce:old?.nonce,kind:old?.kind,
        at:old?.at,title:'',parts:[],...fields};
      const text=JSON.stringify({...m,check:await digest(m)});
      const result=await call('Put',{name:markerName(id),text,previous:old?.revision||'',etag:old?guardTag(old):''});
      const next={...m,revision:result.revision,etag:result.etag};
      controls.set(id,next); rememberControl(next); visibleCloud();
      await persist();
      return next;
    }
    const byName = (a,b) => a.name<b.name?-1:a.name>b.name?1:0;
    function displayedRows(id) {
      const files=cloudIndex.get(id)||[];
      return files.map(f=>state.cache[f.name]).filter((r,i)=>r?.bytes && (r.listTag??r.etag)===files[i].etag).sort(byName);
    }
    async function rowsFor(id,refresh=false) {
      const rows=[];
      for(const item of cloudIndex.get(id)||[]) rows.push(await readSlot(item,id,false,refresh));
      return rows.sort(byName);
    }
    const frozen = rows => rows.map(r=>[r.name,r.revision,r.bytes]);
    const sameParts = (a,b) => JSON.stringify(a)===JSON.stringify(b);
    const listingToken = id => JSON.stringify((cloudIndex.get(id)||[]).map(r=>[r.name,r.etag]).sort());
    function reviewRequired(message) { return Object.assign(Error(message),{reviewRequired:true}); }
    function requireFresh(id,revision,token) {
      if((controls.get(id)?.revision||'')!==revision || (token!==undefined && token!==listingToken(id)))
        throw reviewRequired('云端已变更，请刷新后重新确认');
    }
    async function verifyBin(m) {
      const rows=await rowsFor(m.id,true);
      if(!sameParts(m.parts,frozen(rows))) throw Error('回收站副本缺失或有新改动，已停止清理。请核对网盘历史版本');
      return rows;
    }
    async function checkAfterProbe(id,rows) {
      // If the list cannot prove the copy is unchanged, re-read it after
      // releasing the probe lock and before committing a destructive intent.
      if(rows.every(r=>strong(r.etag) && r.etag===r.listTag)) return;
      if(!sameParts(frozen(rows),frozen(await rowsFor(id))))
        throw reviewRequired('确认期间云端副本已变化，请刷新列表并重新核对');
    }
    async function verifyGuards(rows) {
      let now=0;
      for(const row of rows) {
        const result=await call('Verify',{name:row.name,previous:row.revision,etag:guardTag(row)});
        if(result.now) now=result.now;
      }
      return now;
    }
    async function purgeRemote(m) {
      const id=m.id;
      if(m.phase==='trash') {
        const token=listingToken(id), originals=await verifyBin(m);
        await verifyGuards(originals);
        await scan(); requireFresh(id,m.revision,token);
        await checkAfterProbe(id,originals);
        // Restore and purge compete for the same guarded marker revision.
        m=await changeControl(id,{phase:'purging',parts:m.parts,title:m.title});
      }
      if(m.phase!=='purging') throw Error('项目已不在云端回收站');
      const parts=new Map(m.parts.map(p=>[p[0],p[1]]));
      const rows=await rowsFor(id);
      if(rows.some(r=>parts.get(r.name)!==r.revision)) throw Error('清理期间出现其他版本，已保留');
      for(const [name,previous] of parts) {
        const row=rows.find(r=>r.name===name);
        await call('Delete',{name,previous,marker:m.revision,etag:row?guardTag(row):''});
        delete state.cache[name];
      }
      // Another device may already have removed some parts. Verify the actual
      // directory before reporting success, including after an interrupted DELETE.
      await scan();
      if(cloudIndex.has(id)) throw Error('仍有云端副本，清理待重试');
      if(controls.get(id)?.phase==='gone') return;
      requireFresh(id,m.revision);
      for(const [name] of m.parts) delete state.cache[name];
      await changeControl(id,{phase:'gone'});
    }
    async function submitDeletion(id,q) {
      const m=controls.get(id);
      if(m?.nonce===q.nonce && stopped(m)) return m; // A prior PUT succeeded but its reply was lost.
      requireFresh(id,q.revision,q.token);
      if(stopped(m)) throw reviewRequired('此项目已在云端回收站，请刷新');
      const rows=await rowsFor(id,true), tips=heads(rows), clock=join(...tips.map(r=>r.clock));
      if(!rows.length) throw reviewRequired('云端文件缺失，已保留本机项目');
      // Compare the exact versions displayed when the user confirmed, not just
      // a directory token (which may contain only names on some services).
      if(q.token && !q.parts) throw reviewRequired('旧版待办缺少版本记录');
      if(q.token && !sameParts(q.parts,frozen(rows)))
        throw reviewRequired('云端副本已变化');
      if(!q.token && (!q.base || !covers(q.base.clock,clock) || !covers(clock,q.base.clock) || tips.some(t=>t.hash!==q.base.hash)))
        throw reviewRequired('云端出现新版本');
      if(q.base && !covers(clock,q.base.clock)) throw reviewRequired('云端版本回退');
      const token=listingToken(id);
      const fileTime=await verifyGuards(rows);
      await scan(); requireFresh(id,q.revision,token);
      await checkAfterProbe(id,rows);
      return changeControl(id,{nonce:q.nonce,phase:'trash',kind:q.kind,at:serverNow||fileTime||manualTrash,title:tips[0].title.slice(0,200),parts:frozen(rows)});
    }
    function ensureRunning() {
      if(!cfg.enabled || !state) throw Error('同步已停止');
    }
    function idle(id) {
      if(PROJ.busy || updateBusy || busySave.has(id)) throw Error('等待本地保存完成');
      if(failedSave.has(id)) throw Error('本地保存失败，请先重试保存');
      if(id===PROJ.id && (activeDrag || commitTimer || saveTimer)) throw Error('仍在编辑，稍后再同步');
    }
    async function localFile(id) {
      idle(id);
      const local=await call('Local',{id});
      if(local.text===null) return {hash:'',revision:''};
      return {...await inspectFile(JSON.parse(local.text),id),revision:local.revision};
    }
    async function unchanged(id,local) {
      idle(id);
      if((await call('Local',{id})).revision!==local.revision) throw Error('本地项目已改变，稍后再同步');
      if(id===PROJ.id) {
        const before=snapshot();
        if(!local.hash || (await inspectFile(projectFile(S.doc,id),id)).hash!==local.hash || before!==snapshot())
          throw Error('当前画布与磁盘不同，请先保存再同步');
      }
      idle(id); ensureRunning();
    }
    async function apply(id,project,previous,copy=false) {
      if(!copy) await unchanged(id,previous);
      ensureRunning(); idle(id);
      if(!copy && (leaving || $$('.modal-backdrop').some(b=>!b.querySelector('.dav-pane')) || (id===PROJ.id && document.activeElement?.closest('.inspector'))))
        throw Error('正在编辑或预览，稍后再接收云端更新');
      const data=normalizeDoc(project), file=projectFile(data,id);
      // Keep the editor stable just for the local compare-and-replace, never during HTTP.
      const app=$('.app'), was=app.inert;
      if(!copy) app.inert=true;
      try {
        await call('Apply',{id,expected:previous.revision,text:JSON.stringify(file)});
        if(id===PROJ.id) {
          setDoc(data,{fromCloud:true});
          el.statSave.textContent='已接收云端更新 '+timeNow();
        }
      } finally { if(!copy) app.inert=was; }
    }
    async function push(id,local,rows,clock,republish=false) {
      const name=`bs1-${id}.${state.writer}.json`;
      const old=rows.find(r=>r.name===name);
      const next={...clock,[state.writer]:(clock[state.writer]||0)+1};
      const project=local.project, check=await digest([next,project]);
      // Recheck the control and directory immediately before a write, not just at
      // the start of a possibly long sync. Conditional PUT also guards our slot.
      const revision=controls.get(id)?.revision||'', token=listingToken(id);
      await scan(); requireFresh(id,revision,token);
      if(stopped(controls.get(id)) && !republish) throw Error('此项目已停止同步，未上传');
      await unchanged(id,local);
      const result=await call('Put',{name,text:JSON.stringify({format:1,clock:next,project,check}),etag:old?.etag||'',previous:old?.revision||''});
      state.cache[name]={name,...result,clock:next,hash:local.hash,title:project.title};
      cloudIndex.set(id,[...(cloudIndex.get(id)||[]).filter(r=>r.name!==name),{name,etag:result.etag}]);
      visibleCloud();
      return {hash:local.hash,clock:next};
    }
    async function reconcile(id,items,choice,stats) {
      const key='@'+id, gen=controls.get(id)?.gen||0, previous=state.base[key];
      const base=previous && (previous.gen||0)===gen ? previous : null;
      const local=await localFile(id);
      if(!items.length && (previous || controls.has(id))) throw Error('云端版本缺失，已保留本机项目');
      if(!local.hash && previous && !choice?.download) { stats.skipped++; return; }
      if(!local.hash && !items.length) return;
      const rows=[];
      for(const item of items) { ensureRunning(); rows.push(await readSlot(item,id)); }
      const tips=heads(rows), clock=join(...tips.map(t=>t.clock));
      if(base && !covers(clock,base.clock)) throw Error('云端版本缺失或回退，已保留本机数据');
      const same=tips.every(t=>t.hash===local.hash);
      const dirty=!!local.hash && local.hash!==base?.hash;
      let next;
      if(tips.length && same) next={hash:local.hash,clock};
      else if(!tips.length || (base && covers(base.clock,clock) && dirty)) {
        next=await push(id,local,rows,clock); stats.sent++;
      } else if(local.hash && base && covers(base.clock,clock) && !dirty) {
        if(!tips.some(t=>t.hash===base.hash)) throw Error('云端版本信息发生异常，未覆盖');
        next=base;
      } else if(!dirty && tips.every(t=>t.hash===tips[0].hash) && (!base || covers(tips[0].clock,base.clock))) {
        const remote=await load(tips[0],id);
        await apply(id,remote.project,local);
        next={hash:remote.hash,clock}; stats.got++;
      } else {
        // Concurrent heads or unrelated files with the same ID. Preserve every
        // different remote body as a local-only project before offering a choice.
        const variants=[...new Map(tips.filter(t=>t.hash!==local.hash).map(t=>[t.hash,t])).values()];
        const token=await digest([local.hash,tips.map(t=>t.revision).sort()]);
        const conflict={id,token,title:local.project?.title||tips[0].title,local:!!local.hash,variants:[]};
        for(const r of variants) {
          const cid='davcopy_'+(await digest([cfg.scope,id,r.hash])).slice(0,32);
          const title='云端冲突副本 · '+r.title.slice(0,50)+' · '+r.hash.slice(0,6);
          const old=await call('Local',{id:cid});
          if(!old.text) {
            const remote=await load(r,id);
            await apply(cid,{...remote.project,title},old,true);
            stats.copies++;
          }
          conflict.variants.push({hash:r.hash,title});
        }
        state.conflicts[key]=conflict;
        if(choice?.id!==id || choice.token!==token) { stats.conflicts++; return; }
        let chosen=local;
        if(choice.hash) {
          const row=variants.find(r=>r.hash===choice.hash);
          if(!row) throw Error('云端版本变化，请重新选择');
          const remote=await load(row,id);
          await apply(id,remote.project,local);
          chosen=await localFile(id);
          if(chosen.hash!==remote.hash) throw Error('接收的版本不一致，未上传');
          stats.got++;
        }
        if(!chosen.hash) throw Error('本机项目已不存在');
        next=await push(id,chosen,rows,clock); stats.sent++;
      }
      state.base[key]={...next,gen}; delete state.conflicts[key];
    }
    // A deletion only affects the matching, synced identity. An unrelated local
    // file is never inferred to be a replica just because its ID also exists.
    async function followDeletion(m,stats,requested=false) {
      const id=m.id, key='@'+id, base=state.base[key];
      delete state.conflicts[key];
      if(m.kind!=='all' || (!requested && (!selected(id) || !base || (base.gen||0)!==m.gen)) ||
         state.paused[key]===m.nonce || (!requested && state.paused[key]==='local') ||
         !PROJ.list.some(p=>p.id===id)) return;
      const local=await localFile(id);
      if(!local.hash) return;
      if(!base || local.hash!==base.hash || (base.gen||0)!==m.gen) {
        const cid='davcopy_'+(await digest([cfg.scope,id,m.nonce,local.hash])).slice(0,32);
        const title='离线修改副本 · '+local.project.title.slice(0,60);
        const copy={...local.project,title,id:cid};
        const old=await call('Local',{id:cid});
        if(!old.text) await apply(cid,copy,old,true);
        if((await localFile(cid)).hash!==(await inspectFile(copy,cid)).hash) throw Error('未能核实离线副本，保留原项目');
        stats.protected++;
      }
      // Check the marker AND its frozen slots after preserving the offline edit.
      // A late upload can change a slot without changing the deletion record.
      await scan(); requireFresh(id,m.revision);
      if(m.phase==='trash') await verifyBin(m);
      else if(cloudIndex.has(id)) {
        const frozenParts=new Map(m.parts.map(([name,revision])=>[name,revision]));
        if((await rowsFor(id)).some(row=>frozenParts.get(row.name)!==row.revision))
          throw Error('已删除项目出现其他云端版本，未改动本机');
      }
      await unchanged(id,local);
      if(leaving || $$('.modal-backdrop').some(b=>!b.querySelector('.dav-pane')) ||
         (id===PROJ.id && document.activeElement?.closest('.inspector'))) throw Error('正在编辑或预览，稍后处理本机删除');
      const app=$('.app'), was=app.inert;
      PROJ.busy=true; app.inert=true;
      try {
        await call('Recycle',{id,expected:local.revision,days:trashDays()});
        if(id===PROJ.id) {
          emptyProject(); await rememberProject();
          try { localStorage.removeItem(STORE_KEY); } catch {}
        }
        state.paused[key]=m.nonce;
        stats.removed++;
        await refreshProjects();
      } finally { PROJ.busy=false; app.inert=was; }
    }
    function planDeletion(id,kind,title,fromManager) {
      const key='@'+id;
      return {kind,title,nonce:random(),base:state.base[key],revision:state.known[key]?.revision||'',
        token:fromManager && cloudIndex.has(id)?listingToken(id):undefined,
        parts:fromManager?frozen(displayedRows(id)):undefined};
    }
    async function enqueue(id,plan) {
      const key='@'+id;
      if(state.queue[key]) throw Error('该项目已有待同步删除，请先处理');
      state.queue[key]=plan;
      try { await persist(); } catch(e) { delete state.queue[key]; throw e; }
    }
    async function finishDeletion(id,stats) {
      const key='@'+id, q=state.queue[key];
      if(q.blocked) throw Error(q.blocked);
      let m;
      try { m=await submitDeletion(id,q); }
      catch(err) {
        // Do not turn a rejected plan into a future unattended deletion, even
        // if the server later rolls back to the version the user had seen.
        if(err.reviewRequired || /云端文件已变化|独占写锁|HTTP (404|409|412)\b/.test(err.message)) { q.blocked=err.message; await persist(); }
        throw err;
      }
      await followDeletion(m,stats,true);
      delete state.queue[key]; stats.confirmed++;
      await persist();
    }
    function statsForSync() {
      return {got:0,sent:0,copies:0,conflicts:0,skipped:0,protected:0,removed:0,confirmed:0,cleaned:0};
    }
    function effects(stats) {
      return (stats.confirmed?`，云端移入回收站 ${stats.confirmed} 项`:'')+
        (stats.removed?`，本机移入回收站 ${stats.removed} 项`:'')+
        (stats.protected?`，已另存 ${stats.protected} 份「离线修改副本」`:'')+
        (stats.cleaned?`，已清理云端 ${stats.cleaned} 项`:'');
    }
    async function cycle(reason,choice) {
      const stats=statsForSync();
      const failures=[];
      if(!state) await readState();
      ensureRunning();
      if((reason==='手动'||reason==='配置'||choice?.action) && (saveTimer||commitTimer||busySave.has(PROJ.id)||failedSave.has(PROJ.id))) await saveBeforeInstall();
      await refreshProjects();
      if(choice?.action) return operate(choice,stats);
      await scan();
      const ids=new Set([...Object.keys(state.queue).map(k=>k.slice(1)),PROJ.id,...PROJ.list.map(p=>p.id),...cloudIds,...controls.keys()]);
      for(const id of ids) {
        if(!eligible(id) || (choice && choice.id!==id)) continue;
        ensureRunning();
        const key='@'+id, writes=stats.got+stats.sent+stats.copies+stats.removed;
        try {
          if(state.queue[key]) await finishDeletion(id,stats);
          const m=controls.get(id);
          if(stopped(m)) {
            await followDeletion(m,stats);
            if(m.phase==='purging' || m.phase==='trash' && serverNow>=expiry(m)) {
              await purgeRemote(m); stats.cleaned++;
            }
          } else if(selected(id)) {
            if(PROJ.trash.some(p=>p.id===id) || state.paused[key]==='local') { stats.skipped++; continue; }
            if(state.paused[key]) delete state.paused[key];
            await reconcile(id,cloudIndex.get(id)||[],choice,stats);
          }
        } catch(err) {
          failures.push((PROJ.list.find(p=>p.id===id)?.title||id)+'：'+err.message);
          if(/HTTP |请求已接近|无法连接/.test(err.message)) break;
        }
        if(stats.got+stats.sent+stats.copies+stats.removed>writes) await persist();
      }
      await refreshProjects();
      const n=Object.values(state.conflicts).filter(c=>selected(c.id)&&!PROJ.trash.some(p=>p.id===c.id)).length;
      const report=`${reason} · 上传 ${stats.sent}，接收 ${stats.got}`+effects(stats)+(stats.skipped?`，跳过已删除 ${stats.skipped}`:'')+(n?`，冲突 ${n} 项，请在云同步中选择版本`:'' );
      if(failures.length) throw Error(report+'。'+failures.slice(0,3).join('；'));
      state.last=stamp(); record(!cfg.all&&!cfg.ids&&!effects(stats)?'只列出云端项目，尚未选中任何剧本。勾选后点「应用并同步」。':report,!!n);
      await persist();
      if(!leaving && (stats.got || stats.copies || n || effects(stats) || reason==='手动')) toast(report);
    }
    function run(reason,choice) {
      if(!cfg.enabled || editing) return Promise.resolve();
      if(pending) { if(reason==='保存') needsSync=true; return pending; }
      needsSync=false; clearTimeout(retryJob); clearTimeout(saveJob);
      pending=Promise.resolve().then(()=>cycle(reason,choice)).then(()=>{ retries=0; }).catch(async err=>{
        const waiting=Object.keys(state?.queue||{}).length;
        const blocked=waiting && Object.values(state.queue).every(q=>q.blocked);
        if(authFailure(err.message)) view?.showLogin();
        const reasonText=err.message||'云同步失败';
        const prefix=blocked?`待同步删除 ${waiting} 项已暂停。`:waiting?`待同步删除 ${waiting} 项（可在云端项目中撤销）。`:'';
        const hint=blocked && !reasonText.includes('撤销')
          ? (/独占写锁/.test(reasonText)?'请在「云端项目」撤销待同步删除。':'请在「云端项目」核对版本，撤销后重新确认。') : '';
        record(prefix+reasonText+(hint && !/[。！？]$/.test(reasonText)?'。':'')+hint,true);
        if(choice?.action && !leaving) toast(info);
        if(state) await persist().catch(()=>{});
        if(!leaving && cfg.enabled && !blocked && (!choice?.action||waiting) && !/HTTP (401|403)|请求已接近/.test(err.message)) {
          const delay=Math.min(300000,30000*2**Math.min(retries++,4));
          retryJob=setTimeout(()=>run('重试'),delay);
        }
      }).finally(()=>{
        pending=null;
        if(needsSync && !leaving) schedule();
        status(info,error);
      });
      status('正在同步…'); return pending;
    }
    function schedule() {
      if(!cfg.enabled || !cfg.after || leaving) return;
      needsSync=true; clearTimeout(saveJob);
      saveJob=setTimeout(()=>run('保存'),30000);
      status(info,error);
    }
    async function write(id,file) {
      busySave.set(id,(busySave.get(id)||0)+1);
      try {
        await HOST.call('write',{id,text:JSON.stringify(file)});
        failedSave.delete(id);
      } catch (e) {
        failedSave.add(id); throw e;
      } finally {
        const left=busySave.get(id)-1;
        if(left) busySave.set(id,left); else busySave.delete(id);
      }
      if(eligible(id) && selected(id) && !state?.paused['@'+id] && !stopped(controls.get(id))) schedule();
    }
    async function exit() {
      leaving=true;
      try {
        if(PROJ.id && !PROJ.busy && !activeDrag) await saveBeforeInstall();
        if(pending) await pending;
        if(cfg.exit && cfg.enabled) await run('退出');
      } catch {} finally { window.chrome.webview.postMessage(JSON.stringify({cmd:'davExitDone'})); }
    }
    function deleteDialog(p,ref,localOnly) {
      if(pending || editing) return toast('同步进行中，请稍后再删除');
      const {id,title}=p, key='@'+id, scope=cfg.scope;
      if(state.queue[key]) return toast('此项目正等待同步删除，请在「云端项目」中处理');
      const available=!!state.base[key] && !stopped(controls.get(id)||state.known[key]);
      const plan=planDeletion(id,'all',title,false);
      const box=openModal({title:'删除项目',body:`<div class="dav-delete"><b>如何删除「${esc(title)}」？</b>
        <label><input type="radio" name="dav-range" value="local" checked> 仅从本机移除
          <small>移入本机回收站，保留 ${trashDays()} 天。不会改动云端或其他设备。</small></label>
        ${available?`<label><input type="radio" name="dav-range" value="all"> 从所有同步设备删除
          <small>云端保留 30 天，无法获取服务器时间时需手动清理。其他设备下次同步时移入本机回收站，未上传的改动另存为本地副本。离线时可在「云端项目」撤销待同步删除。</small></label>`:
          '<div class="dav-note">此项目未在同步中。可在「云端项目」查看副本和云端回收站。</div>'}</div>`,
        footer:'<button class="btn" data-close>取消</button><button class="btn accent" id="dav-remove">仅从本机移除</button>'});
      const ok=box.modal.querySelector('#dav-remove');
      const all=()=>box.modal.querySelector('input:checked').value==='all';
      box.modal.onchange=()=>{
        ok.textContent=all()?'从所有同步设备删除':'仅从本机移除';
        ok.classList.toggle('danger',all()); ok.classList.toggle('accent',!all());
      };
      box.modal.querySelector('.modal-foot [data-close]').focus();
      ok.onclick=()=>{
        if(pending || editing || scope!==cfg.scope || !state) return toast('同步状态已改变，请稍后重新操作');
        const everywhere=all(); box.close();
        if(!everywhere) return localOnly();
        ref.close(); run('删除项目',{action:'remove',id,plan});
      };
    }
    async function selectProject(id) {
      if(selected(id)) return;
      const ids=[...new Set([...(cfg.ids||'').split(',').filter(Boolean),id])].join(',');
      cfg=await call('Save',{...cfg,ids});
      view?.pick(id);
    }
    async function resumeProject(id,stats,republish) {
      const key='@'+id, m=controls.get(id);
      if(republish) {
        if(m?.phase!=='gone') throw Error('云端状态已改变，请重新确认');
        const local=await localFile(id);
        if(!local.hash) throw Error('未找到本机项目');
        const rows=await rowsFor(id);
        // Recover an interrupted explicit publish only if our exact new body is
        // present. Do not incorporate a late writer from a retired generation.
        if(rows.length && (rows.length!==1 || rows[0].name!==`bs1-${id}.${state.writer}.json` || rows[0].hash!==local.hash))
          throw Error('清理后又出现其他副本，未重新上传。请核对云端目录');
        const next=rows.length?{hash:local.hash,clock:rows[0].clock}:await push(id,local,[],{},true);
        const live=await changeControl(id,{phase:'live',gen:m.gen+1});
        state.base[key]={...next,gen:live.gen}; stats.sent++;
      } else {
        if(stopped(m)) throw Error('此项目已停止同步，请先从云端回收站恢复');
        if(PROJ.trash.some(p=>p.id===id)) {
          if(!cloudIndex.has(id)) throw Error('云端项目已不存在，请在本机回收站还原');
          await rowsFor(id);
          await Store.recycle(id,true); await refreshProjects();
        }
        await reconcile(id,cloudIndex.get(id)||[],{download:true},stats);
      }
      delete state.paused[key];
      await selectProject(id);
    }
    async function operate(choice,stats) {
      const {action,id,plan,targets}=choice, key='@'+id;
      let note='';
      if(action==='cancel') {
        if(state.queue[key]?.nonce!==plan.nonce) throw Error('待处理状态已改变，请刷新');
        delete state.queue[key];
        try { await persist(); } catch(e) { state.queue[key]=plan; throw e; }
        note='已撤销本机待同步请求。若云端此前已确认删除，请在云端回收站恢复。';
      } else {
        // Save intent before the first HTTP request, without removing anything
        // locally until the remote acknowledgement is known.
        if(action==='remove') await enqueue(id,plan);
        await scan();
        if(action==='refresh') {
          // Prioritise unnamed / changed listings so a first page of uncacheable
          // ETags cannot starve all later entries on every refresh.
          const batch=cloudIds.filter(k=>cloudIndex.get(k).some(r=>!cachedSlot(r)));
          const displayed=k=>displayedRows(k).length===cloudIndex.get(k).length;
          batch.sort((a,b)=>Number(displayed(a))-Number(displayed(b)));
          for(const k of batch.slice(0,15)) await rowsFor(k);
          note=`云端 ${cloudIds.length} 个项目`+(batch.slice(15).some(k=>!displayed(k))?'。继续刷新可读取更多名称。':'，已刷新。');
        } else if(action==='remove' || action==='retry') {
          await finishDeletion(id,stats);
          const entry=controls.get(id);
          note='删除已确认'+effects(stats);
          if(entry?.phase==='trash') note+=entry.at===manualTrash?'。未获取服务器时间，此项仅可手动清理。':'。正文仍在「云端回收站」，可恢复或彻底删除。';
        } else if(action==='purge') {
          for(const [target,revision] of targets) {
            requireFresh(target,revision);
            await purgeRemote(controls.get(target)); stats.cleaned++;
          }
          note=`已清理 ${stats.cleaned} 个项目的云端内容。`;
        } else {
          requireFresh(id,choice.revision,choice.token);
          const m=controls.get(id);
          if(action==='restore') {
            if(m?.phase!=='trash') throw Error('该项目不在可恢复状态');
            await verifyBin(m);
            await changeControl(id,{phase:'live'});
            note='已恢复云端副本。本机如需恢复，请在「云端项目」中选择恢复到本机。';
          } else if(action==='resume' || action==='republish') {
            await resumeProject(id,stats,action==='republish');
            note=stats.conflicts?'版本冲突，已保留副本。请返回云同步面板选择版本。':`已启用同步 · 上传 ${stats.sent}，接收 ${stats.got}`;
          }
        }
      }
      await refreshProjects(); record(note,!!stats.conflicts); await persist();
      if(!manager && !leaving) toast(note);
    }
    function openManager() {
      if(manager || !state || pending || editing) return;
      let bin=false;
      const ref=openModal({title:'云端项目',wide:true,body:`<div class="dav-pane dav-manager">
        <div class="dav-line"><div class="dav-tabs"><button class="btn" id="dav-active">项目</button><button class="btn" id="dav-bin">云端回收站</button></div><button class="btn" id="dav-refresh">刷新列表</button></div>
        <div class="dav-note" id="dav-summary"></div><div id="dav-rows"></div><div id="dav-feedback" role="status"></div>
        </div>`,footer:'<button class="btn danger" id="dav-empty" hidden>清空云端回收站</button><div class="grow"></div><button class="btn" data-close>返回云同步</button>',onClose:()=>{manager=null;}});
      const q=name=>ref.modal.querySelector('#dav-'+name);
      const btn=(act,text,danger=false)=>`<button class="mini${danger?' danger':''}" data-dav-do="${act}">${text}</button>`;
      function listed() { return [...controls.values()].filter(inBin); }
      function describe(id) {
        const key='@'+id, m=controls.get(id), local=PROJ.list.find(p=>p.id===id), trash=PROJ.trash.find(p=>p.id===id);
        // A failed operation may refresh the directory but not the displayed
        // titles. Don't offer to remove a new revision under an old name.
        const files=cloudIndex.get(id)||[], rows=displayedRows(id);
        const tips=heads(rows), queue=state.queue[key];
        const title=m?.title||queue?.title||tips[0]?.title||local?.title||trash?.title||id;
        const bytes=bin?m.parts.filter(([name])=>files.some(f=>f.name===name)).reduce((n,r)=>n+r[2],0):rows.reduce((n,r)=>n+r.bytes,0);
        let label, buttons='';
        if(bin) {
          const days=serverNow?Math.max(0,Math.ceil((expiry(m)-serverNow)/DAY)):null;
          label=(m.kind==='cloud'?'仅云端':'所有同步设备')+' · '+(m.phase==='purging'?'清理待重试':m.at===manualTrash?'无服务器时间，需手动清理':days===null?'等待服务器时间':days?`剩余 ${days} 天`:'已到期，待清理');
          if(m.phase==='trash') buttons+=btn('restore','恢复到云端');
          buttons+=btn('purge',m.phase==='purging'?'重试清理':'彻底删除',true);
        } else if(queue) {
          label=(queue.blocked?`待同步删除已暂停 · ${queue.blocked}`:'待同步删除')+' · '+(queue.kind==='cloud'?'仅云端':'所有同步设备');
          buttons=(queue.blocked?'':btn('retry','重试'))+btn('cancel','撤销待同步删除');
        } else if(stopped(m)) {
          label=inBin(m)?'已停止同步 · 云端回收站':'仅本机 · 已停止同步';
          buttons=inBin(m)?btn('bin','查看回收站'):btn('republish','重新启用同步');
        } else if(!files.length) {
          label=state.base[key]?'云端版本待核对':'仅本机';
          if(!state.base[key]) buttons=btn('resume','上传并同步');
        } else {
          const conflict=!!state.conflicts[key] || new Set(tips.map(r=>r.hash)).size>1;
          const active=selected(id) && !state.paused[key] && !!state.base[key];
          label=conflict?'版本冲突':!local?(trash?'本机回收站 · 云端保留':'仅云端'):active?'已启用同步':state.paused[key]?'本机已暂停同步':'未启用同步';
          buttons=btn('resume',conflict?'处理冲突':!local?(trash||state.base[key]?'恢复到本机':'下载并同步'):active?'立即同步':'启用同步');
          if(rows.length===files.length) buttons+=btn('cloud','仅删除云端副本',true)+btn('all','从所有同步设备删除',true);
          else label+=' · 请刷新列表核对版本后再删除';
        }
        if(files.length) label+=' · '+(Number.isFinite(bytes)&&bytes>0?sizeText(bytes):'大小待刷新');
        return {id,title,bytes,html:`<div class="dav-row" data-dav-id="${esc(id)}"><div class="dav-main"><b>${esc(title)}</b><div class="dav-note">${esc(label)}</div><div class="dav-note">编号：${esc(id)}</div></div><div class="dav-actions">${buttons}</div></div>`};
      }
      function render() {
        if(!ref.modal.isConnected) return;
        const queued=Object.keys(state.queue).map(k=>k.slice(1));
        const ids=bin?listed().map(m=>m.id):[...new Set([...queued,...cloudIds,...PROJ.list.map(p=>p.id)])].filter(eligible);
        const rows=ids.map(describe);
        q('active').textContent='项目'+(queued.length?` · 待处理 ${queued.length}`:'');
        q('bin').textContent=`云端回收站 (${listed().length})`;
        q('active').classList.toggle('accent',!bin); q('bin').classList.toggle('accent',bin);
        q('summary').textContent=bin?`${rows.length} 项 · ${sizeText(rows.reduce((n,r)=>n+r.bytes,0))}。有服务器时间的项目在 30 天后联网同步时清理。清空不影响本机回收站和导出文件。`:
          `目录：${cfg.folder}。每个项目合并显示各设备副本。上传、下载会为该项目启用同步。`;
        q('rows').innerHTML=rows.map(r=>r.html).join('')||`<div class="proj-empty">${bin?'云端回收站为空':'暂无项目'}</div>`;
        q('feedback').textContent=info; q('feedback').classList.toggle('dav-bad',error);
        q('empty').hidden=!bin||!rows.length;
        for(const n of ref.modal.querySelectorAll('button:not([data-close])')) n.disabled=!!pending;
      }
      function confirmPurge(targets,subject) {
        const list=targets.map(m=>[m.id,m.revision]);
        showConfirm(`${subject}？将永久删除所列项目的所有云端剧本副本，无法从云端恢复。本机回收站和独立备份不受影响。`,'确认彻底删除',()=>run('清理回收站',{action:'purge',targets:list}));
      }
      q('active').onclick=()=>{bin=false;render();}; q('bin').onclick=()=>{bin=true;render();};
      q('refresh').onclick=()=>run('刷新列表',{action:'refresh'});
      q('empty').onclick=()=>confirmPurge(listed(),`清空云端回收站中的 ${listed().length} 个项目`);
      q('rows').onclick=e=>{
        const button=e.target.closest('[data-dav-do]'); if(!button || pending) return;
        const action=button.dataset.davDo, id=button.closest('[data-dav-id]').dataset.davId;
        const {title}=describe(id), m=controls.get(id), key='@'+id;
        const request={action,id,revision:m?.revision||'',token:listingToken(id)};
        if(action==='bin') { bin=true; render(); return; }
        if(action==='purge') return confirmPurge([m],`彻底删除云端的「${title}」（编号：${id}）`);
        if(action==='retry'||action==='cancel') return run('待同步删除',{...request,plan:state.queue[key]});
        if(action==='all'||action==='cloud') {
          const plan=planDeletion(id,action,title,true);
          const what=action==='cloud'?'仅删除云端副本':'从所有同步设备删除';
          const scope=action==='cloud'?'保留各设备上的本机项目并停止该项目同步，选择「全部」也不会重传。':'本机副本移入本机回收站，其他同步设备下次同步时处理。未上传的改动将另存为本地副本。';
          return showConfirm(`「${title}」（编号：${id}）${what}？${scope}云端版本在回收站保留 30 天，无法获取服务器时间时需手动清理。`,what,()=>run('删除项目',{action:'remove',id,plan}));
        }
        if(action==='restore') return showConfirm(`恢复「${title}」的云端副本？已启用此项目的设备将可再次同步。`,'恢复到云端',()=>run('恢复',{...request}));
        if(action==='republish') return showConfirm(`将本机「${title}」重新上传为新的云端版本？其他设备的旧副本不会覆盖此版本。`,'重新启用同步',()=>run('重新上传',request));
        if(state.conflicts[key] && selected(id)) { ref.close(); view?.conflict(); return; }
        run('单项同步',request);
      };
      manager={render}; render(); run('刷新列表',{action:'refresh'});
    }
    async function open() {
      if(view?.active() || Store.backend!=='host') return;
      await refreshProjects();
      if(view?.active()) return;
      const opts=[['startup','启动时'],['after','保存后 30 秒'],['poll','每 5 分钟'],['exit','退出前尝试']];
      const ref=openModal({title:'云同步 · WebDAV',wide:true,body:`<div class="dav-pane">
        <button id="dav-manage" aria-haspopup="dialog" aria-labelledby="dav-manage-title" aria-describedby="dav-manage-note">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 18a5 5 0 0 1-.7-9.95A7 7 0 0 1 18.6 9 4.5 4.5 0 0 1 18 18H6Z"/><path d="M9 12h6m-6 3h4"/></svg>
          <span><b id="dav-manage-title">云端项目与回收站</b><span id="dav-manage-note"></span></span>
          <span class="dav-enter" aria-hidden="true">进入管理</span>
        </button>
        <details id="dav-login"><summary id="dav-fold"><b>账号设置</b><span id="dav-profile"></span><span class="dav-disclosure"><span>修改账号</span><span>收起</span></span></summary>
        <div class="dav-grid">
          <label>服务<select id="dav-kind"><option value="nut">坚果云</option><option value="other">自定义 WebDAV</option></select></label>
          <label>远程目录<input id="dav-folder" maxlength="64" placeholder="BranchStudio"></label>
          <label class="dav-wide" id="dav-address">服务器地址<input type="url" id="dav-server" autocomplete="off"></label>
          <label>账号<input id="dav-account" autocomplete="off" placeholder="坚果云账号"></label>
          <label>应用密码<input type="password" id="dav-pass" autocomplete="new-password"></label>
        </div>
        <div class="dav-note" id="dav-tip"></div>
        <div class="dav-line dav-login-actions"><button class="btn" id="dav-forget">清除授权</button><button class="btn" id="dav-test">测试连接</button><button class="btn accent" id="dav-save">保存设置</button></div>
        </details>
        <div class="dav-line"><label><input type="checkbox" id="dav-on"> <b>启用双向同步</b></label><span class="dav-note" id="dav-last"></span></div>
        <div class="dav-line dav-trigger">${opts.map(([k,t])=>`<label><input type="checkbox" id="dav-${k}"> ${t}</label>`).join('')}</div>
        <div class="dav-line"><b>同步项目</b><button class="btn" id="dav-names" title="读取未选中云端副本的标题，不写入本机项目，每次最多 15 份" hidden>读取云端名称</button><label><input type="checkbox" id="dav-all"> 全部（含新增项目）</label></div>
        <div class="dav-items" id="dav-items"></div>
        <div class="dav-note">启用后，保存或应用设置会立即同步所选剧本。只管理云端时可不选项目。云端剧本是可读的 JSON，请勿与旧版共用目录。</div>
        <div id="dav-conflicts"></div>
        <details><summary>同步记录</summary><div id="dav-log"></div></details>
        </div>`,footer:'<div id="dav-result" role="status"></div><button class="btn accent" id="dav-apply" hidden></button><button class="btn accent" id="dav-now">立即同步</button>',onClose:()=>{view=null;}});
      const q=s=>ref.modal.querySelector('#dav-'+s);
      let changed=false, task=false, notice='', bad=false;
      const login=q('login');
      const showLogin=()=>{ login.open=true; q('fold').scrollIntoView({block:'nearest'}); };
      const accountChanged=()=>!!q('pass').value || ['account','folder','server'].some(k=>q(k).value.trim()!==(cfg[k]||''));
      function describeService() {
        const nut=q('kind').value==='nut';
        q('address').hidden=q('server').readOnly=nut;
        q('account').placeholder=nut?'坚果云账号':'WebDAV 账号';
        q('tip').textContent=(nut?'坚果云网页 → 账户信息 → 安全选项 → 第三方应用管理。请勿填写登录密码。':'请使用 HTTPS 地址。')+'应用密码由 Windows 在本机加密保存。';
      }
      const picks=new Set((cfg.ids||'').split(',').filter(Boolean));
      const unnamed=()=>cloudIds.filter(id=>!PROJ.list.some(p=>p.id===id) && !cloudIndex.get(id).some(r=>state?.cache[r.name]?.title));
      const projects=()=>{
        const names=new Map(PROJ.list.map(p=>[p.id,p.title]));
        for(const id of [...cloudIds,...picks]) if(!names.has(id)) {
          const meta=Object.values(state?.cache||{}).find(r=>slot.exec(r.name)?.[1]===id);
          names.set(id,(PROJ.trash.some(p=>p.id===id)?'已移入回收站 · ':'云端 · ')+(meta?.title||id));
        }
        q('items').innerHTML=[...names].filter(([id])=>eligible(id)).map(([id,title])=>`<label><input type="checkbox" value="${esc(id)}" ${picks.has(id)?'checked':''}> ${esc(title)}${id===PROJ.id?' · 当前':''}${stopped(controls.get(id))||state?.paused['@'+id]?' · 已暂停，请在云端项目中恢复':''}</label>`).join('')||'暂无可选项目。启用同步后可在「云端项目与回收站」查看云端剧本。';
        q('items').hidden=q('all').checked;
      };
      const loadForm=()=>{
        for(const key of ['account','folder','server']) q(key).value=cfg[key]||'';
        q('kind').value=cfg.server===preset?'nut':'other'; describeService();
        q('pass').value='';
        q('on').checked=!!cfg.enabled; q('all').checked=!!cfg.all;
        for(const [k] of opts) q(k).checked=!!cfg[k];
        projects(); changed=false;
      };
      function refresh() {
        if(!ref.modal.isConnected) return;
        const busy=task||!!pending;
        const dirtyLogin=accountChanged();
        const apply=changed&&cfg.hasPassword&&!dirtyLogin;
        q('profile').textContent=dirtyLogin?'未保存':cfg.hasPassword?(cfg.server===preset?'坚果云':'自定义 WebDAV')+' · '+cfg.folder:'尚未配置';
        q('pass').placeholder=cfg.hasPassword&&q('account').value.trim()===cfg.account&&q('server').value.trim()===cfg.server?'已保存，留空不更改':'第三方应用密码';
        q('last').textContent=state?.last?'上次完成 '+state.last:'尚未完成同步';
        q('result').textContent=notice||info;
        q('result').classList.toggle('dav-bad',notice?bad:error);
        q('log').textContent=state?.log.map(r=>r.time+'  '+r.text).join('\n')||'暂无记录';
        for(const n of ref.modal.querySelectorAll('input,select,.dav-login-actions button,.modal-foot button')) n.disabled=busy;
        q('apply').hidden=!apply; q('now').hidden=!!apply;
        q('apply').textContent=q('on').checked?'应用并同步':'应用同步选项';
        q('now').disabled=busy||!cfg.enabled||changed;
        q('manage').disabled=busy||!cfg.enabled||!state||changed;
        q('manage-note').textContent=busy?'正在处理，请稍候…':apply?'请先应用同步选项':dirtyLogin?'请先保存账号设置':!cfg.enabled?'启用双向同步并保存后，即可管理云端剧本':!state?'请检查账号设置':'下载剧本、恢复或清理云端副本';
        q('names').hidden=!cfg.enabled||q('all').checked||!unnamed().length;
        q('names').disabled=busy||changed;
        q('now').textContent=pending?'同步中…':'立即同步';
        q('forget').hidden=!cfg.hasPassword&&!error;
        if(!busy && !changed) projects();
        q('conflicts').replaceChildren();
        for(const c of Object.values(state?.conflicts||{})) {
          if(!selected(c.id) || PROJ.trash.some(p=>p.id===c.id)) continue;
          const box=document.createElement('div'); box.className='dav-conflict';
          const t=document.createElement('b'); t.textContent='版本冲突 · '+c.title; box.append(t);
          for(const item of [...(c.local?[{title:'保留本机',hash:''}]:[]),...c.variants]) {
            const button=document.createElement('button'); button.className='btn';
            button.textContent=item.hash?'采用 '+item.title:item.title; button.disabled=busy||changed;
            button.onclick=()=>showConfirm('选择的版本将成为后续同步的主版本。云端冲突副本保留在本地，替换前会备份原项目。','确认使用',()=>{notice='';run('解决冲突',{id:c.id,token:c.token,hash:item.hash});});
            box.append(button);
          }
          q('conflicts').append(box);
        }
      }
      function params() {
        const a={enabled:q('on').checked,all:q('all').checked,ids:[...picks].join(',')};
        for(const [k] of opts) a[k]=q(k).checked;
        for(const k of ['account','folder','server']) a[k]=q(k).value.trim();
        a.password=q('pass').value; return a;
      }
      async function act(which) {
        if(task||pending) return;
        task=editing=true; bad=false; notice=which==='Test'?'连接中…':'处理中…'; refresh();
        let start=false;
        try {
          if(which==='Names') {
            const batch=unnamed().slice(0,15);
            for(const id of batch) await readSlot(cloudIndex.get(id)[0],id);
            await persist();
            notice='已读取 '+batch.length+' 个远程项目的名称，未导入或上传剧本。';
          } else if(which==='Test') {
            await call('Test',params());
            // 测试不写入配置。新账号还需要明确保存，不能把保存入口一起藏起来。
            login.open=!cfg.hasPassword||accountChanged();
            notice=login.open?'连接成功，未上传剧本。请点「保存设置」使修改生效。':'连接成功，已验证服务器根目录读取权限。';
          } else {
            clearTimeout(saveJob); clearTimeout(retryJob); needsSync=false;
            cfg=await call(which,which==='Forget'?{}:params());
            picks.clear(); for(const id of (cfg.ids||'').split(',').filter(Boolean)) picks.add(id);
            loadForm(); await readState();
            if(!cfg.enabled) login.open=!cfg.hasPassword;
            start=!!cfg.enabled; notice=''; status(start?'设置已保存':which==='Forget'?'已清除本机授权':'设置已保存，双向同步已关闭');
          }
        } catch(e) { notice=e.message; bad=true; if(which!=='Names'||authFailure(e.message)) showLogin(); }
        finally { editing=task=false; refresh(); }
        if(start) {
          await run('配置');
          if(!error && !changed) login.open=false;
        }
      }
      view={refresh,showLogin:()=>{notice='';showLogin();},active:()=>ref.modal.isConnected,pick:id=>picks.add(id),conflict:()=>q('conflicts').scrollIntoView({block:'nearest'})};
      loadForm(); login.open=!cfg.hasPassword||authFailure(info); refresh();
      ref.modal.addEventListener('input',e=>{
        if(e.target===q('kind')) {
          q('server').value=q('kind').value==='nut'?preset:''; q('pass').value=''; describeService();
        }
        changed=true; bad=false;
        notice=accountChanged()||!cfg.hasPassword?'请在「账号设置」中保存修改':q('on').checked?'应用后将立即同步所选剧本':'同步选项尚未生效';
        if(e.target.closest('#dav-items')) { if(e.target.checked) picks.add(e.target.value); else picks.delete(e.target.value); }
        if(cfg.hasPassword && ['dav-account','dav-kind','dav-server','dav-folder'].includes(e.target.id)) {
          picks.clear(); q('all').checked=false; q('on').checked=false;
          if(e.target.id!=='dav-folder') q('pass').value='';
          q('items').querySelectorAll('input').forEach(n=>{ n.checked=false; });
          notice='服务、账号或目录已更改。请确认目标后重新启用并选择剧本。';
        }
        q('items').hidden=q('all').checked; refresh();
      });
      q('test').onclick=()=>act('Test');
      q('names').onclick=()=>act('Names');
      q('manage').onclick=()=>{notice='';openManager();};
      q('save').onclick=()=>act('Save');
      q('apply').onclick=()=>{ if(cfg.hasPassword&&!accountChanged()) act('Save'); else showLogin(); };
      q('forget').onclick=()=>showConfirm('停止同步并清除本机账号与应用密码？不会删除云端剧本。如需撤销授权，请到服务商管理页操作。','清除',()=>act('Forget'));
      q('now').onclick=()=>{notice='';run('手动');};
    }
    async function start() {
      if(Store.backend!=='host') return;
      $('#dav-settings').hidden=false;
      $('#dav-settings').onclick=$('#dav-pill').onclick=()=>open().catch(e=>toast(e.message));
      try {
        cfg=await call('Status'); await readState();
        const waiting=Object.keys(state?.queue||{}).length;
        status(waiting?`待同步删除 ${waiting} 项，请在「云端项目」中处理`:cfg.enabled?state.log[0]?.text||'等待同步':'未启用',!!waiting||!!Object.keys(state?.conflicts||{}).length);
        if(cfg.enabled && cfg.startup) run('启动');
      } catch(e) { status(e.message,true); }
      setInterval(()=>{if(cfg.poll&&!leaving&&!needsSync&&!view?.active()) run('定时');},300000);
      window.addEventListener('online',()=>{if((cfg.after||cfg.poll)&&!leaving) run('联网');});
    }
    return {write,start,exit,tracked,skipLocal,deleteDialog};
  })();

  const APP_VERSION = '1.2.67';
  const VERSION_NOTES = [
    '- 点击连线可自定义颜色或开启高亮。样式随项目保存，导出图片时保留颜色和加粗效果。',
    '- 选中节点时突出显示上下游路线，其他连线和标签保持原样。点击画布空白处即可取消聚焦。',
    '- 框选后右键选择「导出选中节点图片」，可将选中节点和内部连线导出为 PNG 或 SVG。',
    '- 优化多条选项自连的走向。相邻节点间有足够空间时，回线可从间隙中间穿过，减少绕行。'
  ].join('\n');
  const RELEASE_REPO = 'XDL1109/branch-studio';
  const RELEASE_URL = 'https://github.com/' + RELEASE_REPO + '/releases/';
  const pendingKey = 'bs.pendingUpdate';
  let checkingRelease, release = null, updateBusy = false, updateError = '', updateStatusText = '';
  function releaseLink(tag) {
    return '<a class="btn" style="color:#78caff" href="' + RELEASE_URL + (tag ? 'tag/' + tag : 'latest') + '" target="_blank" rel="noopener noreferrer">打开发布页</a>';
  }
  function bindNavMenus() {
    let current;
    function close(restore = false) {
      if (!current) return;
      const {button,panel} = current;
      current = null;
      panel.hidden = true;
      button.setAttribute('aria-expanded','false');
      if (restore) button.focus();
    }
    function position() {
      if (!current) return;
      const {button,panel} = current, rect = button.parentElement.getBoundingClientRect();
      if (button.id !== 'btn-settings') panel.style.width = rect.width + 'px';
      panel.style.top = (rect.bottom + 9) + 'px';
      panel.style.maxHeight = Math.max(60,innerHeight - rect.bottom - 18) + 'px';
      const x = button.id === 'btn-settings' ? rect.right - panel.offsetWidth : rect.left;
      panel.style.left = Math.max(6,Math.min(x,innerWidth-panel.offsetWidth-6)) + 'px';
    }
    for (const button of $$('.nav-toggle')) {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      function show() {
        close(); current = {button,panel}; panel.hidden = false;
        button.setAttribute('aria-expanded','true'); position();
      }
      button.onclick = () => current?.button === button ? close() : show();
      button.parentElement.addEventListener('keydown', e => {
        if(e.target.matches('select')) { e.stopPropagation(); return; }
        if (e.key === ' ') { e.stopPropagation(); return; }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault(); e.stopPropagation();
        if (current?.button !== button) show();
        const items = Array.from(panel.querySelectorAll('button:not(:disabled),a')).filter(i=>i.getClientRects().length);
        const index = items.indexOf(document.activeElement);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        items[index < 0 ? (step > 0 ? 0 : items.length-1) : (index+step+items.length)%items.length]?.focus();
      });
      panel.addEventListener('click', e => {
        if (e.target.closest('button,a') && !e.target.closest('#check-update')) close();
      }, true);
    }
    function outside(e) { if (current && !current.button.parentElement.contains(e.target)) close(); }
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside,true);
    document.addEventListener('keydown',e=>{
      if (current && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    },true);
    window.addEventListener('resize',position);
    window.addEventListener('blur',()=>close());
    $('#check-update').onclick = latestRelease;
    $('#quick-update').onclick = beginUpdate;
  }

  function updateControls() {
    const button = $('#btn-settings'), check = $('#check-update'), quick = $('#quick-update');
    button.classList.toggle('has-update',!!release);
    button.title = release ? '设置 · 有新版本 ' + release.tag : '设置';
    check.disabled = !!checkingRelease || updateBusy;
    check.textContent = updateError ? '检查更新 · 重试' : '检查更新';
    $('#update-status').textContent = 'v' + APP_VERSION + ' · ' + (checkingRelease ? '正在检查…' : updateError || updateStatusText);
    quick.hidden = !release;
    quick.disabled = !!checkingRelease || updateBusy;
    quick.textContent = Store.backend === 'host' ? '更新' : '下载更新';
    $('#update-fallback').innerHTML = release || updateError ? releaseLink(release?.tag) : '';
  }
  function latestRelease() {
    if (Store.info?.davPreview) {
      $('#check-update').hidden=true;
      $('#update-status').textContent='v'+APP_VERSION+' · 隔离试用版 · 云端回收站';
      $('.brand-text i').textContent='WebDAV 回收站试用版';
      return;
    }
    if (checkingRelease) return checkingRelease;
    if (updateBusy) return;
    release = null; updateError = '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    checkingRelease = fetch('https://api.github.com/repos/' + RELEASE_REPO + '/releases/latest', {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
    }).then(async response => {
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = await response.json(), tag = data.tag_name;
      if (data.draft || data.prerelease || typeof tag !== 'string' || !/^v?\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(tag)) throw Error('无法识别正式版本号');
      const parts = tag.replace(/^v/, '').split('.').map(Number);
      const diff = APP_VERSION.split('.').map((v,i) => parts[i] - Number(v)).find(n => n !== 0);
      if (diff > 0) {
        const asset = (data.assets || []).find(a => a.name === 'BranchStudio-Setup-Auto.exe');
        release = {tag, digest: asset?.digest || '', notes: String(data.body || '').trim().slice(0, 16000)};
      }
      updateStatusText = release ? '发现新版本 ' + tag : '当前已是最新版本';
    }).catch(() => { updateError = '检查失败，请稍后重试'; }).finally(() => {
      clearTimeout(timer); checkingRelease = null; updateControls();
    });
    updateControls(); return checkingRelease;
  }
  function rememberUpdate(item) {
    localStorage.setItem(pendingKey, JSON.stringify({version:item.tag.replace(/^v/, ''), notes:item.notes}));
  }
  function showCompletedUpdate() {
    let item,seen,previous;
    const manual=Store.info?.upgrade || document.querySelector('meta[name="bs-upgrade"]')?.content;
    const seenKey='bs.updateShown.'+APP_VERSION;
    try {
      previous=localStorage.getItem('bs.lastVersion');
      localStorage.setItem('bs.lastVersion',APP_VERSION);
      seen=localStorage.getItem(seenKey);
      item=JSON.parse(localStorage.getItem(pendingKey));
    } catch (_) {}
    const pending=item?.version===APP_VERSION;
    const upgraded=previous && /^\d+\.\d+\.\d+$/.test(previous) && APP_VERSION.split('.').map((v,i)=>Number(v)-Number(previous.split('.')[i])).find(n=>n!==0)>0;
    if(!pending && (seen || manual!==APP_VERSION && !upgraded)) return;
    if(!pending || !item.notes?.trim()) item={notes:VERSION_NOTES};
    openModal({title:'更新完成 · v' + APP_VERSION, body:'<h3>本次更新内容</h3><div style="white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7">' + esc(String(item.notes || '发布者未填写更新说明。')) + '</div>',footer:releaseLink('v' + APP_VERSION) + '<div class="grow"></div><button class="btn" data-close>知道了</button>'});
    try {
      localStorage.setItem(seenKey,'1');
      if(pending) localStorage.removeItem(pendingKey);
    } catch (_) {}
    if(Store.info?.upgrade===APP_VERSION) HOST.call('ackUpgrade',{version:APP_VERSION}).catch(()=>{});
  }
  async function beginUpdate() {
    if (!release || checkingRelease || updateBusy) return;
    const item = release, desktop = Store.backend === 'host';
    updateBusy = true; updateControls();
    const view = openModal({title:'更新至 ' + item.tag, body:'<p role="status" id="update-progress">正在保存项目…</p>',footer:'<div class="grow"></div>'});
    const progress = view.modal.querySelector('#update-progress');
    const footer = view.modal.querySelector('.modal-foot');
    const close = view.modal.querySelector('[data-close]'); close.disabled = true;
    const backdrop = view.modal.parentNode;
    const lock = e => { if (updateBusy && e.target === backdrop) e.stopImmediatePropagation(); };
    backdrop.addEventListener('click',lock,true);
    let phase = '保存项目';
    try {
      if (desktop) {
        if ($('.modal-backdrop') !== backdrop) throw Error('请先关闭其他弹窗，再重试安装');
        await saveBeforeInstall();
      }
      rememberUpdate(item);
      phase = '下载或校验'; progress.textContent = '正在下载安装包并校验签名…';
      if (desktop) {
        if (!/^sha256:[0-9a-f]{64}$/.test(item.digest)) throw Error('发布页缺少桌面安装包或校验值');
        await HOST.call('installRelease',{tag:item.tag,digest:item.digest},2147483647);
        return;
      }
      const link = document.createElement('a');
      link.href = RELEASE_URL + 'download/' + item.tag + '/BranchStudio-Web-Setup.exe';
      link.textContent = '重试下载'; link.className = 'btn'; link.rel = 'noreferrer';
      progress.textContent = '浏览器版请手动运行下载的安装包，安装后重新打开编辑器。若下载未开始，请重试或打开发布页。';
      footer.innerHTML = releaseLink(item.tag) + '<button class="btn" data-close>关闭</button>';
      footer.prepend(link); link.click();
    } catch (error) {
      if (progress.dataset.install) phase = '安装';
      const prefix = phase + '失败';
      progress.textContent = error.message.startsWith(prefix) ? error.message : prefix + '：' + error.message;
      footer.innerHTML = '<button class="btn" id="retry-update">重试</button>' + releaseLink(item.tag) + '<button class="btn" data-close>取消</button>';
      footer.querySelector('#retry-update').onclick = async () => {
        view.close(); await latestRelease();
        if (release?.tag === item.tag) beginUpdate();
        else $('#btn-settings').click();
      };
    } finally { updateBusy = false; close.disabled = false; updateControls(); }
  }
  function openHelp() {
    openModal({title:'使用说明',wide:true,body:'<div class="help-grid"><section><h4>画布操作</h4><ul><li>拖动画布空白处可平移，滚轮缩放。</li><li>拖节点右侧圆点到目标节点即可连线。</li><li>Ctrl 单击或 Ctrl 框选切换选择；Shift 框选追加。</li><li>双击空白处新建场景，双击节点编辑标题。</li><li>鼠标停在画布边缘可自动平移；Esc 取消当前操作。</li></ul></section><section><h4>快捷键</h4><ul class="keys"><li><span>搜索节点</span><kbd>Ctrl F</kbd></li><li><span>搜索结果切换</span><kbd>↑ / ↓</kbd></li><li><span>撤销 / 重做</span><kbd>Ctrl Z / Ctrl Shift Z</kbd></li><li><span>删除选中</span><kbd>Delete</kbd></li><li><span>复制节点</span><kbd>Ctrl D</kbd></li><li><span>全选</span><kbd>Ctrl A</kbd></li><li><span>适应画布</span><kbd>Ctrl 0</kbd></li><li><span>复制 / 粘贴</span><kbd>Ctrl C / Ctrl V</kbd></li></ul><p>按 Ctrl+F 在顶部搜索节点标题、正文、说话人、选项、条件和变量操作。输入后自动选中并居中显示第一个结果；按 ↑ / ↓ 切换时，每个命中节点都会移到画布中央。点 × 或按 Esc 关闭搜索，节点画布保持清晰。</p></section><section><h4>变量与预览</h4><ul><li>在右侧「变量管理器」新建分组，再在组内添加整数或布尔变量。分组不改变作用域。旧变量位于「未分组」。</li><li>变量名按当前启用的规则显示：未使用为默认色，仅修改值为蓝色，仅用于判断为黄色，两者都有为绿色。点「追踪引用」查看已启用的绑定，点击记录定位节点。绿、橙、紫分别表示值修改、选项判断、条件判断；按 Esc 结束。停用的绑定在切回对应模式后重新计入。</li><li>解散分组保留变量。删除变量或修改类型会清除相关引用，确认前请核对影响列表。</li><li>选项下方的紫色条件须全部满足。选中后执行右侧操作，进入结局时执行结局操作。通关后可带着当前变量开启下一周目。</li><li>条件节点可配置变量比较，预览按比较结果只开放对应出口。</li><li>每次重新开始预览都会重置到变量初始值。</li></ul></section><section><h4>整理与保存</h4><ul><li>选择整理方式后点「整理」，已固定的节点不会移动。</li><li>「居中」让每层整体居中，按上一层的节点顺序排列各组分支，组内按选项顺序排列。竖向布局从左到右，横向布局从上到下。</li><li>「树形」让每层子节点围绕上一级节点居中展开。横向按每列实际高度、竖向按每行实际宽度收拢短分支。旧项目点「整理」后应用。</li><li>折线会自动调整折点，尽量避开相邻分支。中点附近受阻时，会先在其他位置尝试两折连接，再考虑绕行。同一节点通往同一目标的选项仍可合流。</li><li>合并回线与节点至少相隔一格（24 px）。为减少交叉或重叠，回线可以离节点更远。</li><li>从「新建节点」选择节点类型。项目自动保存，从「项目」导入 JSON，从「导出」选择「导出图」或「导出JSON」。</li><li>横向和竖向层间距最少 3 格（72 px），留空使用默认间距。点击「整理」应用。</li><li>每次启动时检查一次 GitHub 正式版，也可在「设置」中点击「检查更新」。独立版点击「更新」会保存项目、下载并校验安装包。确认 Windows 授权后自动安装、重启并显示更新说明。手动覆盖安装时，安装器会等待同一位置的编辑器保存并退出；若旧版不支持，请手动保存、退出后重试。浏览器版需手动运行安装包。检查或下载失败可重试或打开发布页。不上传剧本。</li><li>导出图支持 SVG 和高分辨率 PNG。</li></ul></section></div>',footer:'<div class="grow"></div><button class="btn" data-close>知道了</button>'});
  }

  /* ============================ 渲染 · 状态栏 ============================ */

  function updateStatus() {
    if (!el.statNodes) return;
    el.statNodes.textContent = S.doc.nodes.length + ' 节点';
    el.statEdges.textContent = S.doc.edges.length + ' 连线';
    $('#stat-choices').textContent = S.doc.nodes.filter(n=>n.type==='choice').length+' 选择点';
    $('#stat-endings').textContent = S.doc.nodes.filter(n=>n.type==='ending').length+' 结局';
    const issues = collectIssues();
    el.statHint.textContent = issues.length ? (issues.length + ' 处待检查') : '结构完整';
    el.statHint.classList.toggle('warn', issues.length > 0);
  }

  function countDeadEnds() {
    let c = 0;
    S.doc.nodes.forEach((n) => {
      if (n.type === 'ending' || n.type === 'note') return;
      outPorts(n).forEach((p) => { if (!edgeFromPort(n.id, p.port)) c++; });
    });
    return c;
  }

  /* ============================ 整页渲染 ============================ */

  function render() {
    pruneEdges();
    if (S.doc.chapters) {
      S.doc.chapters = cleanChapters(S.doc.chapters,S.doc.nodes);
      if (!S.doc.chapters.length) delete S.doc.chapters;
    }
    renderNodes();
    renderEdges();
    renderInspector();
    updateStatus();
  }

  /* ============================ 视图（平移 / 缩放） ============================ */

  function applyView() {
    scheduleMap();
    const v = S.view;
    el.world.style.transform = 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.scale + ')';
    el.canvas.style.backgroundSize =
      (GRID * v.scale) + 'px ' + (GRID * v.scale) + 'px, ' +
      (GRID * 5 * v.scale) + 'px ' + (GRID * 5 * v.scale) + 'px';
    el.canvas.style.backgroundPosition = v.x + 'px ' + v.y + 'px, ' + v.x + 'px ' + v.y + 'px';
    const zoom = Math.round(v.scale * 100) + '%';
    if (el.zoomLabel && el.zoomLabel.textContent !== zoom) el.zoomLabel.textContent = zoom;
  }

  function screenToWorld(cx, cy, r = el.canvas.getBoundingClientRect()) {
    return {
      x: (cx - r.left - S.view.x) / S.view.scale,
      y: (cy - r.top - S.view.y) / S.view.scale
    };
  }

  function zoomAt(cx, cy, factor) {
    const r = el.canvas.getBoundingClientRect();
    const p = {
      x: (cx - r.left - S.view.x) / S.view.scale,
      y: (cy - r.top - S.view.y) / S.view.scale
    };
    S.view.scale = clamp(S.view.scale * factor, 0.15, 2.6);
    S.view.x = cx - r.left - p.x * S.view.scale;
    S.view.y = cy - r.top - p.y * S.view.scale;
    applyView();
    if (activeDrag) activeDrag.refresh();
  }

  function zoomCenter(factor) {
    const r = el.canvas.getBoundingClientRect();
    zoomAt(r.left + el.canvas.clientWidth / 2, r.top + el.canvas.clientHeight / 2, factor);
  }

  function nodeBox(n) {
    if (n.proxyBox) return n.proxyBox;
    const ne = nodeEl(n.id);
    const w = ne ? ne.offsetWidth : adaptiveWidth(n);
    const h = ne ? ne.offsetHeight : 110;
    return { x: n.x, y: n.y, w: w, h: h };
  }

  function boundsOf(nodes, routes) {
    if (!nodes.length) return { x: 0, y: 0, w: 800, h: 600 };
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    nodes.forEach((n) => {
      const b = nodeBox(n);
      x1 = Math.min(x1, b.x);
      y1 = Math.min(y1, b.y);
      x2 = Math.max(x2, b.x + b.w);
      y2 = Math.max(y2, b.y + b.h);
    });
    // 回线可能在所有节点外；适应画布与 PNG 都要给转弯、标签留出空间。
    if (routes) for (const route of routes) {
      for (const p of route.points) {
        x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x);
        y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y);
      }
      if (route.label) {
        const half = route.label.length * 5.5 + 6;
        x1 = Math.min(x1, route.mid.x - half); x2 = Math.max(x2, route.mid.x + half);
        y1 = Math.min(y1, route.mid.y - 18);
      }
    }
    return { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
  }

  function fitView() {
    fitArea(boundsOf(visibleGraph.nodes, edgeRoutes()));
  }

  function fitArea(b) {
    const cw = el.canvas.clientWidth;
    const ch = el.canvas.clientHeight;
    const pad = 70;
    const sc = clamp(Math.min((cw - pad * 2) / b.w, (ch - pad * 2) / b.h), 0.15, 1.25);
    S.view.scale = sc;
    S.view.x = (cw - b.w * sc) / 2 - b.x * sc;
    S.view.y = (ch - b.h * sc) / 2 - b.y * sc;
    applyView();
    scheduleEdges();
  }

  function centerOn(nodeId) {
    if (revealChapter(nodeId)) render();
    const n = visibleGraph.byId?.get(nodeId)||nodeById(nodeId);
    if (!n) return;
    const box = nodeBox(n);
    const cw = el.canvas.clientWidth;
    const ch = el.canvas.clientHeight;
    S.view.x = cw / 2 - (box.x + box.w / 2) * S.view.scale;
    S.view.y = ch / 2 - (box.y + box.h / 2) * S.view.scale;
    applyView();
    scheduleEdges();
  }

  /* ============================ 拖拽基座 ============================ */

  let activeDrag = null;

  // 视图的位移方向与鼠标探索的方向相反。在触发带内从零平滑加速，越界后封顶。
  function edgeRate(pos, size) {
    const band = Math.min(PAN_BAND, size / 4);
    if (band <= 0) return 0;
    const depth = clamp(1 - Math.min(pos, size - pos) / band, 0, 1);
    return (pos < size / 2 ? 1 : -1) * depth * depth;
  }

  function beginDrag(down, onMove, onEnd, { autoPan = false, canvas = el.canvas } = {}) {
    const id = down.pointerId;
    let point = null, raf = 0, lastTime = 0;

    // 即使鼠标停在边缘没有新的 pointermove，也要继续跟随视图更新选框、连线或节点。
    function tick(now) {
      raf = 0;
      const r = canvas.getBoundingClientRect();
      const dx = edgeRate(point.clientX - r.left, r.width);
      const dy = edgeRate(point.clientY - r.top, r.height);
      if (!dx && !dy) return;
      const dt = clamp(now - lastTime, 0, 50) / 1000;
      lastTime = now;
      const step = PAN_SPEED * dt / Math.max(1, Math.hypot(dx, dy));
      S.view.x += dx * step;
      S.view.y += dy * step;
      applyView(); // 已有的节点和连线共享 world 变换，不需要为平移重新计算路径。
      onMove(point, r);
      raf = requestAnimationFrame(tick);
    }

    function refresh() {
      if (!point || !autoPan) return;
      const r = canvas.getBoundingClientRect();
      onMove(point, r);
      if (!raf && (edgeRate(point.clientX - r.left, r.width) || edgeRate(point.clientY - r.top, r.height))) {
        lastTime = performance.now();
        raf = requestAnimationFrame(tick);
      }
    }

    function move(ev) {
      if (ev.pointerId !== id) return;
      if (ev.isTrusted && ev.pointerType === 'mouse' && !ev.buttons) { cancel(); return; }
      if (!point) {
        // 单击、按住不动或轻微抖动都不平移，也不触发网格吸附。
        if (Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < 3) return;
        // 真正开始拖动后才捕获，避免把节点双击重定向到画布。未支持捕获时仍有 window 监听。
        if (ev.isTrusted && canvas.setPointerCapture) {
          try { canvas.setPointerCapture(id); } catch (_) { /* 指针已释放 */ }
        }
      }
      point = ev;
      if (autoPan) refresh();
      else onMove(ev);
    }

    function finish(ev) {
      if (ev && ev.pointerId !== id) return;
      const cancelled = !ev || ev.type !== 'pointerup';
      activeDrag = null;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      canvas.removeEventListener('lostpointercapture', lost);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
      document.removeEventListener('visibilitychange', visibility);
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      // 最后一次移动与松开可能不在同一点，落点以松开时的真实坐标为准。
      if (!cancelled && point && autoPan) onMove(ev, canvas.getBoundingClientRect());
      onEnd(cancelled, !!point, ev);
    }
    function cancel() { finish(null); }
    function visibility() { if (document.hidden) cancel(); }
    function lost(ev) { if (ev.target === canvas && ev.pointerId === id) cancel(); }
    activeDrag = { cancel, refresh };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    canvas.addEventListener('lostpointercapture', lost);
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    document.addEventListener('visibilitychange', visibility);
  }

  /* ============================ 选择 ============================ */

  function clearSelection() {
    if (!S.sel.size && !S.selEdgeId) return;
    S.sel = new Set();
    S.selEdgeId = null;
    renderNodes();
    renderEdges();
    renderInspector();
  }

  function selectNode(id, additive) {
    revealChapter(id);
    if (additive) {
      if (S.sel.has(id)) S.sel.delete(id);
      else S.sel.add(id);
    } else {
      S.sel = new Set([id]);
    }
    S.selEdgeId = null;
    renderNodes();
    renderEdges();
    renderInspector();
  }

  function selectEdge(id) {
    S.selEdgeId = id;
    S.sel = new Set();
    renderNodes();
    renderEdges();
    renderInspector();
  }

  /* ============================ 指针交互 ============================ */

  function onPointerDown(e) {
    if (activeDrag || e.button === 2) return;
    const proxy=e.target.closest('.chapter-proxy');
    if(proxy && e.button===0 && !S.spaceDown)return dragChapter(proxy,e);

    const portEl = e.target.closest ? e.target.closest('.port') : null;
    const nodeElm = e.target.closest ? e.target.closest('.node') : null;
    const hitEl = e.target.closest ? e.target.closest('.edge-hit') : null;

    if (portEl && portEl.classList.contains('out') && nodeElm) {
      e.preventDefault();
      startConnect(nodeElm.getAttribute('data-id'), portEl.getAttribute('data-port'), e);
      return;
    }

    if (e.button === 1 || S.spaceDown) {
      e.preventDefault();
      startPan(e);
      return;
    }

    if (e.target.closest('.seq-toggle')) return;

    if (hitEl) {
      e.preventDefault();
      selectEdge(hitEl.getAttribute('data-edge'));
      return;
    }

    if (nodeElm) {
      e.preventDefault();
      startNodeDrag(nodeElm.getAttribute('data-id'), e);
      return;
    }

    // Ctrl 框选反转命中项，Shift 框选只追加；不按修饰键时照常平移。
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      startMarquee(e, e.ctrlKey || e.metaKey);
      return;
    }
    startPan(e, { clearOnClick: true });
  }

  /* ---------------------------- 拖动节点 ---------------------------- */

  function startNodeDrag(id, e) {
    const node = nodeById(id);
    if (!node) return;

    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      selectNode(id, true);
      if (!S.sel.has(id)) return; // 取消选中后不拖
    } else if (!S.sel.has(id)) {
      selectNode(id, false);
    } else {
      S.selEdgeId = null;
      renderEdges();
      renderInspector();
    }

    const start = screenToWorld(e.clientX, e.clientY);
    const base = visibleGraph.byId?.get(id)||node;
    const snapOrigin={x:base.x,y:base.y};
    const origin = new Map();
    const draggedIds = e.ctrlKey || e.metaKey ? [id] : Array.from(S.sel);
    draggedIds.forEach((nid) => {
      const n = nodeById(nid);
      if (n) origin.set(nid, { x: n.x, y: n.y, visible:compactPositions.get(nid) });
    });

    const moving = [];
    draggedIds.forEach((nid) => { const ne = nodeEl(nid); if (ne) { ne.classList.add('dragging'); moving.push(ne); } });

    beginDrag(e, function (ev, r) {
      const p = screenToWorld(ev.clientX, ev.clientY, r);
      let dx = p.x - start.x;
      let dy = p.y - start.y;

      if (S.snap !== false && !ev.altKey) {
        dx = Math.round((snapOrigin.x + dx) / GRID) * GRID - snapOrigin.x;
        dy = Math.round((snapOrigin.y + dy) / GRID) * GRID - snapOrigin.y;
      }

      origin.forEach(function (o, nid) {
        const n = nodeById(nid);
        if (!n) return;
        n.x = Math.round(o.x + dx);
        n.y = Math.round(o.y + dy);
        const ne = nodeEl(nid);
        if(ne && visibleGraph.byId && o.visible){
          putVisible(visibleGraph.byId.get(nid),ne,{x:o.visible.x+n.x-o.x,y:o.visible.y+n.y-o.y});
        }else if (ne) {
          ne.style.left = n.x + 'px';
          ne.style.top = n.y + 'px';
        }
      });
      scheduleEdges();
    }, function (cancelled, moved) {
      moving.forEach((ne) => ne.classList.remove('dragging'));
      if (cancelled && moved) {
        origin.forEach((p, nid) => {
          const n = nodeById(nid);
          if (n) { n.x = p.x; n.y = p.y; }
          if(p.visible)compactPositions.set(nid,p.visible);
        });
        render();
      } else if (moved) {
        if(visibleGraph.byId)saveCompact();
        commitNow();
        renderInspector();
      }
    }, { autoPan: true });
  }

  /* ---------------------------- 拖出连线 ---------------------------- */

  function startConnect(fromId, fromPort, e) {
    const from = nodeById(fromId);
    if (!from) return;
    const a = portPos(fromId, fromPort);
    if (!a) return;

    el.canvas.classList.add('connecting');
    el.tempEdge.style.display = 'block';
    el.tempEdge.setAttribute('d', '');

    let target = null;

    beginDrag(e, function (ev, r) {
      const p = screenToWorld(ev.clientX, ev.clientY, r);
      // 指针被画布捕获时也要命中正在它下方经过的真实卡片，不能用 ev.target。
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      el.tempEdge.setAttribute('d', previewPath(a, p));
      const tEl = over && over.closest ? over.closest('.node') : null;
      const tId = tEl ? tEl.getAttribute('data-id') : null;

      // 不把出口上的轻微抖动或拖回出口取消误判为改接自身。
      const ok = tId && canLink(from, nodeById(tId)) &&
        (tId !== fromId || (!over.closest('.port.out') && Math.hypot(ev.clientX-e.clientX, ev.clientY-e.clientY) >= 10));
      const next = ok ? tId : null;
      if (next !== S.hoverTarget) {
        S.hoverTarget = next;
        $$('.node.hover-target', el.nodes).forEach((x) => x.classList.remove('hover-target'));
        if (next && tEl) tEl.classList.add('hover-target');
      }
      target = next;
    }, function (cancelled) {
      el.canvas.classList.remove('connecting');
      el.tempEdge.style.display = 'none';
      el.tempEdge.setAttribute('d', '');
      S.hoverTarget = null;
      $$('.node.hover-target', el.nodes).forEach((x) => x.classList.remove('hover-target'));
      if (!cancelled && target) connectPorts(fromId, fromPort, target);
    }, { autoPan: true });
  }

  function connectPorts(fromId, fromPort, toId) {
    const from = nodeById(fromId);
    const to = nodeById(toId);
    if (!canLink(from, to) || !outPorts(from).some(p => p.port === fromPort)) return;

    // 一个出口只连一个目标：先移除旧连线
    const old = S.doc.edges.filter((e) => e.from === fromId && e.fromPort === fromPort)[0];
    if (old && old.to === toId) return;
    if (old) S.doc.edges = S.doc.edges.filter((e) => e.id !== old.id);

    S.doc.edges.push({
      id: uid('e'),
      from: fromId,
      fromPort: fromPort,
      to: toId,
      ...(old?.color ? {color:old.color} : {}),
      ...(old?.highlight ? {highlight:true} : {}),
      label: ''
    });
    S.selEdgeId = null;
    render();
    commitNow();
    toast(fromId === toId ? '已连回本节点，选中后可重新选择' : (old ? '已改接到「' + titleOf(to) + '」' : '已连接到「' + titleOf(to) + '」'));
  }

  /* ---------------------------- 框选 ---------------------------- */

  function startMarquee(e, toggleHits) {
    // 起点和命中范围都记在剧情坐标系中。即使起点已滑出屏幕，也不能丢掉起点附近的节点。
    const start = screenToWorld(e.clientX, e.clientY);
    const box = document.createElement('div');
    box.className = 'marquee';
    box.style.display = 'none';
    el.canvas.appendChild(box);

    let rect = null;
    beginDrag(e, function (ev, r) {
      const end = screenToWorld(clamp(ev.clientX, r.left, r.right), clamp(ev.clientY, r.top, r.bottom), r);
      const x1 = Math.min(start.x, end.x), y1 = Math.min(start.y, end.y);
      const x2 = Math.max(start.x, end.x), y2 = Math.max(start.y, end.y);
      const v = S.view;
      box.style.display = 'block';
      box.style.left = (v.x + x1 * v.scale) + 'px';
      box.style.top = (v.y + y1 * v.scale) + 'px';
      box.style.width = ((x2 - x1) * v.scale) + 'px';
      box.style.height = ((y2 - y1) * v.scale) + 'px';
      rect = { x1, y1, x2, y2 };
    }, function (cancelled) {
      box.remove();
      if (cancelled || !rect) return;
      const picked = new Set(S.sel);
      for (const card of el.nodes.children) {
        if (!card.matches('.node:not(.chapter-hidden)')) continue;
        const l = card.offsetLeft, t = card.offsetTop;
        if (l < rect.x2 && l + card.offsetWidth > rect.x1 && t < rect.y2 && t + card.offsetHeight > rect.y1) {
          const id = card.dataset.id;
          if (toggleHits && picked.has(id)) picked.delete(id);
          else picked.add(id);
        }
      }
      S.sel = picked;
      S.selEdgeId = null;
      renderNodes();
      renderEdges();
      renderInspector();
    }, { autoPan: true });
  }

  /* ---------------------------- 平移画布 ---------------------------- */

  function startPan(e, opts) {
    opts = opts || {};
    const start = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y };
    el.canvas.classList.add('grabbing');
    beginDrag(e, function (ev) {
      S.view.x = start.vx + (ev.clientX - start.x);
      S.view.y = start.vy + (ev.clientY - start.y);
      applyView();
    }, function (cancelled, moved) {
      el.canvas.classList.remove('grabbing');
      if (!cancelled && !moved && opts.clearOnClick) clearSelection();
    });
  }

  /* ============================ 节点操作 ============================ */

  function viewportCenterWorld() {
    const cw = el.canvas.clientWidth;
    const ch = el.canvas.clientHeight;
    return screenToWorld(
      el.canvas.getBoundingClientRect().left + cw / 2,
      el.canvas.getBoundingClientRect().top + ch / 2
    );
  }

  function addNodeAt(type, x, y, opts) {
    opts = opts || {};
    const n = makeNode(type, x, y);
    S.doc.nodes.push(n);
    S.sel = new Set([n.id]);
    S.selEdgeId = null;
    render();
    commitNow();
    if (opts.focus !== false) focusNodeTitle();
    return n;
  }

  function addNodeCentered(type) {
    const c = viewportCenterWorld();
    const n = addNodeAt(type, c.x - NODE_W / 2 + (Math.random() * 40 - 20), c.y - 60);
    return n;
  }

  function focusNodeTitle() {
    const inp = el.inspector.querySelector('input[data-prop="title"]');
    if (inp) {
      inp.focus();
      inp.select();
    }
  }

  function deleteSelected() {
    if (S.selEdgeId) {
      S.doc.edges = S.doc.edges.filter((e) => e.id !== S.selEdgeId);
      S.selEdgeId = null;
      render();
      commitNow();
      toast('已删除连线');
      return;
    }
    if (!S.sel.size) return;
    const ids = new Set(S.sel);
    S.doc.nodes = S.doc.nodes.filter((n) => !ids.has(n.id));
    S.doc.edges = S.doc.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to));
    const n = ids.size;
    S.sel = new Set();
    render();
    commitNow();
    toast('已删除 ' + n + ' 个节点');
  }

  function duplicateSelected() {
    if (!S.sel.size) return;
    pasteNodes(null,selectedGraph());
    toast('已复制 ' + S.sel.size + ' 个节点');
  }

  function changeChoiceMode(n, enabled) {
    if (n?.type !== 'choice' || enabled === isSequence(n)) return;
    const outgoing = S.doc.edges.filter(e => e.from === n.id);
    const first = outgoing[0];
    const retry = outgoing.some(e => e.to === n.id);
    const conflict = retry || outgoing.some(e => e.to !== first.to || e.label !== first.label);
    function apply() {
      if (nodeById(n.id) !== n) return;
      commitNow();
      if (!n.sequence) {
        const integers = S.doc.variables.filter(v => v.type === 'integer');
        n.sequence = { expanded:false, answers:['', '', ''], varId:integers.length === 1 ? integers[0].id : '' };
      }
      n.sequence.enabled = enabled;
      // 同目标、同标签的线可以无损合流。不同目标不可擅自挑一条。
      if (first) {
        S.doc.edges = S.doc.edges.filter(e => e.from !== n.id);
        if (enabled && !conflict) S.doc.edges.push({...first, fromPort:'out'});
        if (!enabled) n.options.forEach((o, i) => {
          S.doc.edges.push({...first, id:i ? uid('e') : first.id, fromPort:o.id});
        });
      }
      render();
      commitNow();
    }
    if (enabled && conflict) {
      renderInspector();
      const reason = retry ? '连续选择的共用出口不能连回本节点。' : '现有出口的目标或标签不同，无法合并。';
      showConfirm(reason + '切换后会断开此节点的 ' + outgoing.length + ' 条出线，保留选项与后续节点。需要重新连接共用出口。', '断开并切换', apply);
    } else apply();
  }

  function changeSequenceSetting(n, t) {
    if (!isSequence(n)) return;
    const seq = n.sequence;
    if (t.hasAttribute('data-seq-count')) {
      const count = Number(t.value);
      if (!Number.isInteger(count) || count < 2 || count > MAX_ROUNDS) return;
      const resize = () => {
        if (nodeById(n.id) !== n) return;
        commitNow();
        seq.answers = Array.from({length:count}, (_, i) => seq.answers[i] || '');
        render(); commitNow();
      };
      if (seq.answers.slice(count).some(Boolean)) {
        t.value = String(seq.answers.length);
        showConfirm('减少到 ' + count + ' 轮会清除后续轮次的加分设置，选项文字保留。', '减少轮数', resize);
      } else resize();
      return;
    }
    if (t.hasAttribute('data-seq-var')) {
      seq.varId = S.doc.variables.find(v => v.id === t.value && v.type === 'integer')?.id || '';
    } else {
      const option = n.options[Number(t.dataset.seqAnswer)];
      const round = Number(t.value) - 1;
      if (!option || !Number.isInteger(round) || round < -1 || round >= seq.answers.length) return;
      if (round >= 0 && seq.answers[round] && seq.answers[round] !== option.id) { renderInspector(); return; }
      clearSequenceAnswer(n, option.id);
      if (round >= 0) seq.answers[round] = option.id;
    }
    render(); commitNow();
  }

  function clearSequenceAnswer(n, id) {
    if (n.sequence) n.sequence.answers = n.sequence.answers.map(answer => answer === id ? '' : answer);
  }

  function changeType(n, type) {
    if (n.type === type) return;
    const wasMulti = (n.type === 'choice' && !isSequence(n)) || n.type === 'condition';
    if (type !== 'choice') delete n.sequence;
    n.type = type;
    if (type === 'choice') {
      if (!n.options || !n.options.length) {
        n.options = [
          { id: uid('o'), text: '选项 A' },
          { id: uid('o'), text: '选项 B' }
        ];
      }
    }
    if (type === 'condition') {
      if (!n.yes) n.yes = '是';
      if (!n.no) n.no = '否';
    }
    if (wasMulti && type !== 'choice' && type !== 'condition') {
      const removed = S.doc.edges.length;
      S.doc.edges = S.doc.edges.filter((e) => e.from !== n.id);
      if (S.doc.edges.length !== removed) toast('类型已改，原来的分支连线被清掉了');
    }
    if (type === 'note' || (type === 'ending' && !n.hasOut)) {
      S.doc.edges = S.doc.edges.filter((e) => e.from !== n.id);
    }
    if (type !== 'ending') n.hasOut = false;
    if (!hasInPort(n)) {
      S.doc.edges = S.doc.edges.filter((e) => e.to !== n.id);
    }
    render();
    commitNow();
  }

  function addOption(n) {
    n.options = n.options || [];
      n.options.push({ id: uid('o'), text: '选项 ' + String.fromCharCode(65 + n.options.length), effects:[], conditions:[] });
    render();
    commitNow();
  }

  function deleteOption(n, idx) {
    if (n.options.length <= 1) { toast('至少保留一个选项'); return; }
    const removed = n.options.splice(idx, 1)[0];
    clearSequenceAnswer(n, removed.id);
    if (!isSequence(n)) S.doc.edges = S.doc.edges.filter((e) => !(e.from === n.id && e.fromPort === removed.id));
    render();
    commitNow();
  }

  /* ============================ 批量对齐 ============================ */

  function selectedNodes() {
    return Array.from(S.sel).map(nodeById).filter(Boolean);
  }

  function setSelectedFixed(value) {
    const nodes = selectedNodes().filter(n => n.fixed !== value);
    if (!nodes.length) return;
    if (commitTimer) commitNow();
    nodes.forEach(n => { n.fixed = value; });
    render();
    commitNow();
    toast(value ? '已固定 ' + nodes.length + ' 个节点' : '已解除 ' + nodes.length + ' 个节点的固定');
  }

  function alignLeft() {
    const ns = selectedNodes().filter(n => !n.fixed);
    if (ns.length < 2) return;
    const x = Math.min.apply(null, ns.map((n) => n.x));
    ns.forEach((n) => { n.x = x; });
    render();
    commitNow();
  }

  function alignTop() {
    const ns = selectedNodes().filter(n => !n.fixed);
    if (ns.length < 2) return;
    const y = Math.min.apply(null, ns.map((n) => n.y));
    ns.forEach((n) => { n.y = y; });
    render();
    commitNow();
  }

  function distributeV() {
    const ns = selectedNodes().filter(n => !n.fixed).sort((a, b) => a.y - b.y);
    if (ns.length < 3) return;
    const boxes = ns.map(nodeBox);
    const first = boxes[0];
    const last = boxes[boxes.length - 1];
    const totalH = boxes.reduce((s, b) => s + b.h, 0);
    const span = (last.y + last.h) - first.y;
    const gap = (span - totalH) / (ns.length - 1);
    let cursor = first.y;
    ns.forEach(function (n, i) {
      n.y = Math.round(cursor);
      cursor += boxes[i].h + gap;
    });
    render();
    commitNow();
  }

  /* ============================ 自动整理布局 ============================ */

  function computeLayoutPositions(nodes, edges, sizes, mode, depth = NODE_W, spacing = null) {
    const dict = () => Object.create(null);
    const byId = dict(), order = dict(), incoming = dict(), outgoing = dict(), undirected = dict();
    nodes.forEach(function (n, i) {
      byId[n.id] = n; order[n.id] = i;
      incoming[n.id] = []; outgoing[n.id] = []; undirected[n.id] = [];
    });
    edges.forEach(function (e, i) {
      if (e.from === e.to || !byId[e.from] || !byId[e.to] || byId[e.to].type==='start') return;
      const link = { to: e.to, from: e.from, port: e.fromPort, edgeIndex: i };
      outgoing[e.from].push(link); incoming[e.to].push(link);
      undirected[e.from].push(e.to); undirected[e.to].push(e.from);
    });
    function portRank(n, port) {
      if (n.type === 'condition') return port === 'yes' ? 0 : port === 'no' ? 1 : 9;
      if (isSequence(n)) return 0;
      if (n.type === 'choice') {
        const i = (n.options || []).findIndex((o) => o.id === port);
        return i < 0 ? 9 : i;
      }
      return 0;
    }
    Object.keys(outgoing).forEach(function (id) {
      outgoing[id].sort((a, b) => portRank(byId[id], a.port) - portRank(byId[id], b.port) || a.edgeIndex - b.edgeIndex);
    });

    const seen = dict(), components = [], isolated = [];
      const starts = nodes.filter(n => n.type === 'start');
      const startIds = new Set(starts.map(n => n.id));
    nodes.forEach(function (seed) {
      if (seen[seed.id]) return;
      if (seed.type!=='start' && !undirected[seed.id].length) { isolated.push(seed); return; }
      const comp = [], queue = [seed.id]; seen[seed.id] = true;
      for (let i = 0; i < queue.length; i++) {
        const id = queue[i]; comp.push(byId[id]);
        undirected[id].forEach(function (next) {
          if (!seen[next]) { seen[next] = true; queue.push(next); }
        });
      }
      comp.sort((a, b) => order[a.id] - order[b.id]);
      components.push(comp);
    });

    const gap = { col: 118, row: 30, block: 96 };
    const positions = dict();
    let yOffset = 90;

    // 只在布局副本中排除指向当前祖先的边。长短支线共用的节点要等所有前驱排完再定列。
    function rankComponent(comp) {
      const state = dict(), level = dict(), finish = [];
      const roots = comp.filter(n => startIds.has(n.id)).concat(comp.filter(n => !incoming[n.id].length && !startIds.has(n.id)));
      for (const seed of roots.concat(comp)) {
        if (state[seed.id]) continue;
        const stack = [{ id: seed.id, i: 0 }];
        state[seed.id] = 1;
        while (stack.length) {
          const frame = stack[stack.length - 1];
          const edge = outgoing[frame.id][frame.i++];
          if (!edge) {
            state[frame.id] = 2;
            finish.push(frame.id);
            stack.pop();
          } else if (state[edge.to] === 1) {
            edge.back = true;
          } else if (!state[edge.to]) {
            state[edge.to] = 1;
            stack.push({ id: edge.to, i: 0 });
          }
        }
      }
      const topo = finish.reverse();
      // A new playthrough starts a fresh layer even when it has an incoming
      // unlock edge from the previous playthrough ending.
      for (const id of topo) if (startIds.has(id)) level[id] = 0;
      let returns = 0;
      for (const id of topo) {
        if (!startIds.has(id)) level[id] = level[id] || 0;
        for (const edge of outgoing[id]) {
          if (edge.back) { returns++; continue; }
          if (startIds.has(edge.to)) continue;
          level[edge.to] = Math.max(level[edge.to] || 0, level[id] + 1);
        }
      }
      return { level, topo, returns };
    }

    // 每次分叉产生一组有序子行。直行剧情沿用上一行，共同剧情回到最近的公共父行。
    // 连续的两次分叉共用垂直空间，嵌套分叉则由内向外预留足够的高度。
    function treeRows(comp, topo, cols) {
      const rows = [], assigned = dict(), entries = dict();
      function makeRow(parent) {
        const row = { parent, depth: parent ? parent.depth + 1 : 0, own: 0, forks: [], top: 0 };
        rows.push(row);
        return row;
      }
      function common(a, b) {
        while (a.depth > b.depth) a = a.parent;
        while (b.depth > a.depth) b = b.parent;
        while (a !== b) { a = a.parent; b = b.parent; }
        return a;
      }
      function fork(parent, targets) {
        const lanes = targets.map(() => makeRow(parent));
        parent.forks.push(lanes);
        return lanes;
      }
      const root = makeRow(null);
      // Every playthrough start gets its own row, even when an ending in a
      // previous playthrough points to it as an unlock/return edge.
      const heads = comp.filter(n => startIds.has(n.id) || !incoming[n.id].some(e => !e.back));
      const firstRows = heads.length === 1 ? [root] : fork(root, heads);
      heads.forEach((n, i) => { entries[n.id] = firstRows[i]; });
      for (const id of topo) {
        if (entries[id] && startIds.has(id)) {
          const row = entries[id];
          assigned[id] = row;
          row.own = Math.max(row.own, sizes[id].h);
          const targets = Array.from(new Set(outgoing[id].filter(e => !e.back && !startIds.has(e.to)).map(e => e.to)));
          const children = targets.length > 1 ? fork(row, targets) : [row];
          targets.forEach((to, i) => { entries[to] = entries[to] ? common(entries[to], children[i]) : children[i]; });
          continue;
        }
        const row = entries[id];
        assigned[id] = row;
        row.own = Math.max(row.own, sizes[id].h);
        // Several choice ports may converge on the same node. They form one
        // child in the tree, not several parallel lanes.
        const targets = Array.from(new Set(outgoing[id].filter(e => !e.back).map(e => e.to)));
        const children = targets.length > 1 ? fork(row, targets) : [row];
        targets.forEach((to, i) => {
          entries[to] = entries[to] ? common(entries[to], children[i]) : children[i];
        });
      }
      // Both orientations use normalized sizes. Pack siblings only on shared levels.
      // Keep the existing lane layout for ambiguous joins or multiple starts.
      if (heads.length === 1) {
        const merge = (map, level, lo, hi) => {
          const prev = map.get(level);
          map.set(level, prev ? [Math.min(prev[0],lo), Math.max(prev[1],hi)] : [lo,hi]);
        };
        for (const row of rows) row.bounds = new Map();
        let valid = true;
        cols.forEach((col,l) => col.forEach(n => {
          const bounds = assigned[n.id].bounds, half = sizes[n.id].h/2;
          if (bounds.has(l)) valid = false;
          bounds.set(l,[-half,half]);
        }));
        for (let i=rows.length-1;i>=0 && valid;i--) {
          const row=rows[i];
          for (const lanes of row.forks) {
            const occupied=new Map();
            let last=0;
            for (const child of lanes) {
              let shift=last;
              for (const [l,[lo]] of child.bounds) {
                if (occupied.has(l)) shift=Math.max(shift,occupied.get(l)[1]+gap.row-lo);
              }
              child.shift=last=shift;
              for (const [l,[lo,hi]] of child.bounds) merge(occupied,l,lo+shift,hi+shift);
              child.bounds=null;
            }
            for (const child of lanes) child.shift-=last/2;
            for (const [l,[lo,hi]] of occupied) {
              if (row.bounds.has(l)) valid=false;
              row.bounds.set(l,[lo-last/2,hi-last/2]);
            }
          }
        }
        if (valid) {
          root.center=0;
          for (const [lo] of root.bounds.values()) root.center=Math.max(root.center,-lo);
          for (const row of rows) if (row.parent) row.center=row.parent.center+row.shift;
          let extent=0;
          cols.forEach((col,l)=>col.forEach(n=>{
            const h=sizes[n.id].h, y=Math.round(assigned[n.id].center-h/2);
            positions[n.id]={x:80+l*(depth+gap.col),y:yOffset+y};
            extent=Math.max(extent,y+h);
          }));
          return extent;
        }
      }
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        row.height = row.own;
        for (const lanes of row.forks) {
          const h = lanes.reduce((sum, child) => sum + child.height, 0);
          row.height = Math.max(row.height, h + gap.row * (lanes.length - 1));
        }
      }
      for (const row of rows) {
        row.y = row.top + (row.height - row.own) / 2;
        for (const lanes of row.forks) {
          const extra = row.height - lanes.reduce((sum, child) => sum + child.height, 0);
          let top = row.top;
          for (const child of lanes) {
            child.top = top;
            top += child.height + extra / (lanes.length - 1);
          }
        }
      }
      // Place each tree lane as a unit. Pushing only a colliding card would
      // detach a singleton child from the center of its parent and split a
      // nested branch across the layer.
      let bottom = 0;
      for (const col of cols) for (const n of col) {
        const lane = assigned[n.id];
        const y = Math.round(lane.top + (lane.height - sizes[n.id].h) / 2);
        positions[n.id] = { x: 80 + (cols.indexOf(col)) * (depth + gap.col), y: yOffset + y };
        bottom = Math.max(bottom, y + sizes[n.id].h);
      }
      return bottom;
    }

    components.sort((a,b) => {
      const ar = a.filter(n => startIds.has(n.id)).length;
      const br = b.filter(n => startIds.has(n.id)).length;
      return br - ar || order[a[0].id] - order[b[0].id];
    });
    components.forEach(function (comp) {
      const { level, topo, returns } = rankComponent(comp);
      const cols = [];
      for (const n of comp) {
        const l = level[n.id];
        (cols[l] || (cols[l] = [])).push(n);
      }
      // 给上下相邻的剧情块之间留出回路线的通道。
      const skips=comp.reduce((k,n)=>k+outgoing[n.id].filter(e=>level[e.to]>level[n.id]+1).length,0);
      const margin = Math.min(returns, 6)*38 + (components.length>1 ? 36+Math.min(12,skips)*16 : 0);
      yOffset += margin;
      if (mode === 'tree') {
        yOffset += treeRows(comp, topo, cols) + margin + gap.block;
        return;
      }

      // 居中按相邻列的连线重心排序，不让回边拉偏正向分支。
      const index = dict(), score = dict();
      const remember = col => col.forEach((n, i) => { index[n.id] = i; });
      cols.forEach(col => {
        col.sort((a, b) => a.y - b.y || order[a.id] - order[b.id]);
        remember(col);
      });
      function sweep(l, forward) {
        for (const n of cols[l]) {
          const links = forward ? incoming[n.id] : outgoing[n.id];
          let sum = 0, count = 0;
          for (const edge of links) {
            const other = forward ? edge.from : edge.to;
            if (edge.back || Math.abs(level[other] - l) !== 1) continue;
            sum += index[other];
            count++;
          }
          score[n.id] = count ? sum / count : index[n.id];
        }
        cols[l].sort((a, b) => score[a.id] - score[b.id] || index[a.id] - index[b.id]);
        remember(cols[l]);
      }
      function enforceOptionOrder(col) {
        const current = new Map(col.map((n, i) => [n.id, i]));
        const next = dict(), indegree = dict();
        col.forEach(n => { next[n.id] = []; indegree[n.id] = 0; });
        for (const parent of comp) {
          const children = outgoing[parent.id]
            .filter(e => !e.back && current.has(e.to) && Math.abs(level[e.to] - level[parent.id]) === 1)
            .sort((a, b) => portRank(parent, a.port) - portRank(parent, b.port) || a.edgeIndex - b.edgeIndex)
            .map(e => e.to)
            .filter((id, i, all) => all.indexOf(id) === i);
          for (let i = 1; i < children.length; i++) {
            next[children[i - 1]].push(children[i]);
            indegree[children[i]]++;
          }
        }
        const ready = col.filter(n => indegree[n.id] === 0).sort((a, b) => current.get(a.id) - current.get(b.id));
        const sorted = [];
        while (ready.length) {
          const n = ready.shift(); sorted.push(n);
          for (const id of next[n.id]) {
            indegree[id]--;
            if (indegree[id] === 0) {
              ready.push(byId[id]);
              ready.sort((a, b) => current.get(a.id) - current.get(b.id));
            }
          }
        }
        if (sorted.length === col.length) col.splice(0, col.length, ...sorted);
        remember(col);
      }
      for (let pass = 0; pass < 4; pass++) {
        for (let i = 1; i < cols.length; i++) sweep(i, true);
        for (let i = cols.length - 2; i >= 0; i--) sweep(i, false);
      }
      // 反向扫描会把有后续的分支拉到相邻分支的结局之前。逐层用已定序的
      // 上一层重算父节点重心，再落实同一父节点内的选项顺序，供下一层使用。
      cols.forEach((col, l) => {
        if (l > 0) sweep(l, true);
        enforceOptionOrder(col);
      });
      const heights = cols.map(col => col.reduce((h, n) => h + sizes[n.id].h + gap.row, -gap.row));
      const height = heights.reduce((a, b) => Math.max(a, b), 0);
      cols.forEach((col, l) => {
        let y = yOffset + (height - heights[l]) / 2;
        for (const n of col) {
          positions[n.id] = { x: 80 + l * (depth + gap.col), y: Math.round(y) };
          y += sizes[n.id].h + gap.row;
        }
      });
      yOffset += height + margin + gap.block;
    });

    if (isolated.length) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(isolated.length)));
      const rowHeights = [];
      isolated.forEach((n, i) => { const row = Math.floor(i / cols); rowHeights[row] = Math.max(rowHeights[row] || 0, sizes[n.id].h); });
      let y = yOffset + gap.block / 2;
      isolated.forEach(function (n, i) {
        const row = Math.floor(i / cols), col = i % cols;
        positions[n.id] = { x: 80 + col * (depth + gap.col), y: Math.round(y + (rowHeights[row] - sizes[n.id].h) / 2) };
        if (col === cols - 1 || i === isolated.length - 1) y += rowHeights[row] + gap.row;
      });
    }

    // 自定义间距从本层最宽（竖版最高）的卡片边缘起算，不沿用全图最大宽度。
    if(spacing!=null){
      for(const comp of [...components,isolated]){
        const widths=new Map(),offsets=new Map();
        for(const n of comp){
          const x=positions[n.id].x;
          widths.set(x,Math.max(widths.get(x)||0,sizes[n.id].w));
        }
        let next=80;
        for(const x of [...widths.keys()].sort((a,b)=>a-b)){
          offsets.set(x,next); next+=widths.get(x)+spacing*24;
        }
        for(const n of comp){const p=positions[n.id];p.x=offsets.get(p.x);}
      }
    }
    const pins = nodes.filter(n => n.fixed);
    if (pins.length) placeAroundPins(nodes, components, pins, positions, sizes, gap);
    return { positions: positions, components: components.length, isolated: isolated.length, mode: mode };
  }

  function placeAroundPins(nodes, components, pins, positions, sizes, gap) {
    // 一个锚点平移整个剧情块。多个锚点按原始列插值，左右两端沿用最近锚点的偏移。
    // 同列的锚点取平均偏移来引导自由节点；固定点自身总是使用用户坐标。
    for (const comp of components) {
      const anchors = new Map();
      for (const n of comp) {
        if (!n.fixed) continue;
        const p = positions[n.id];
        const a = anchors.get(p.x) || { x: p.x, dx: 0, dy: 0, count: 0 };
        a.dx += n.x - p.x;
        a.dy += n.y - p.y;
        a.count++;
        anchors.set(p.x, a);
      }
      if (!anchors.size) continue;
      const keys = Array.from(anchors.values()).sort((a, b) => a.x - b.x);
      keys.forEach(a => { a.dx /= a.count; a.dy /= a.count; });
      const free = comp.filter(n => !n.fixed).map(n => positions[n.id]).sort((a, b) => a.x - b.x);
      let i = 0;
      for (const p of free) {
        while (i + 1 < keys.length && keys[i + 1].x <= p.x) i++;
        const a = keys[i], b = keys[i + 1] || a;
        const t = a === b ? 0 : Math.max(0, (p.x - a.x) / (b.x - a.x));
        p.x = Math.round(p.x + a.dx + t * (b.dx - a.dx));
        p.y = Math.round(p.y + a.dy + t * (b.dy - a.dy));
      }
    }

    // 各列从上到下安排，按障碍物的实际边界寻找最近空隙，不把分支挤到前后列。
    const placed = pins.map(n => {
      positions[n.id] = { x: n.x, y: n.y };
      return { x: n.x, y: n.y, w: sizes[n.id].w || NODE_W, h: sizes[n.id].h };
    });
    const columns = new Map();
    for (const n of nodes) {
      if (n.fixed) continue;
      const p = positions[n.id];
      if (!columns.has(p.x)) columns.set(p.x, []);
      columns.get(p.x).push(n);
    }
    for (const x of Array.from(columns.keys()).sort((a, b) => a - b)) {
      const col = columns.get(x).sort((a, b) => positions[a.id].y - positions[b.id].y);
      const width = col.reduce((w, n) => Math.max(w, sizes[n.id].w || NODE_W), 0);
      const blocks = placed.filter(b => x < b.x + b.w + 18 && x + width + 18 > b.x).sort((a, b) => a.y - b.y);
      let floor = -Infinity;
      for (const n of col) {
        const p = positions[n.id], h = sizes[n.id].h;
        let above = -Infinity, below = Math.max(floor, p.y), minY = floor;
        for (const b of blocks) {
          const before = Math.floor(b.y - gap.row - h);
          if (below <= before) break;
          if (before >= minY) above = before;
          minY = Math.max(minY, Math.ceil(b.y + b.h + gap.row));
          below = Math.max(below, minY);
        }
        p.y = p.y - above < below - p.y ? above : below;
        floor = Math.ceil(p.y + h + gap.row);
        placed.push({ x, y: p.y, w: sizes[n.id].w || NODE_W, h });
      }
    }
  }

  function layoutGraph(nodes,edges,mode) {
    const sizes = Object.create(null);
    nodes.forEach((n) => { sizes[n.id] = nodeBox(n); });
    const down = S.doc.vertical;
    const input = down ? nodes.map(n=>({...n,x:n.y,y:n.x})) : nodes;
    let depth = down ? 0 : Math.max(NODE_W,...nodes.map(n=>sizes[n.id].w));
    if (down) for (const n of nodes) {
      const {w,h} = sizes[n.id];
      sizes[n.id] = {w:h,h:w}; depth = Math.max(depth,h);
    }
    const result = computeLayoutPositions(input, edges, sizes, mode, depth, down?S.doc.gapDown:S.doc.gapRight);
    if (down) for (const p of Object.values(result.positions)) [p.x,p.y]=[p.y,p.x];
    return result;
  }
  function autoLayout(mode,chapter) {
    const {nodes,edges} = chapter?chapterGraph(chapter):visibleGraph;
    if (!nodes.length) return;
    const count = nodes.filter(n => n.fixed).length;
    if (count === nodes.length) { toast('所有节点均已固定，无需整理'); return; }
    if (commitTimer) commitNow();
    mode = mode || S.doc.layoutMode || 'smart';
    const result=layoutGraph(nodes,edges,mode);
    if(!chapter && visibleGraph.byId){
      compactPositions.clear();
      for(const n of nodes)compactPositions.set(n.id,result.positions[n.id]);
      saveCompact();render();commitNow();return toast('已按折叠后的布局整理');
    }
    if(chapter){
      const ps=result.positions, members=new Set(chapter.nodeIds);
      const outside=S.doc.nodes.filter(n=>!members.has(n.id)).map(nodeBox);
      const anchor=boundsOf(nodes), dx=count?0:anchor.x-Math.min(...nodes.map(n=>ps[n.id].x)),dy=count?0:anchor.y-Math.min(...nodes.map(n=>ps[n.id].y));
      const free=nodes.filter(n=>!n.fixed);
      // 整章平移避开外部卡片，保留章节内部的相对布局和固定点。
      let shift=0;const forbidden=[];
      for(const n of free){
        const p=ps[n.id],{w,h}=nodeBox(n);p.x+=dx;p.y+=dy;
        for(const a of outside)if(p.x<a.x+a.w+16 && p.x+w+16>a.x)forbidden.push([a.y-p.y-h-16,a.y+a.h+16-p.y]);
      }
      for(const [lo,hi] of forbidden.sort((a,b)=>a[0]-b[0]))if(shift>lo && shift<hi)shift=hi;
      if(count && shift)return toast('固定节点附近空间不足，请移开相邻章节或取消固定');
      for(const n of free)ps[n.id].y+=shift;
    }
    nodes.forEach(function (n) {
      const p = result.positions[n.id];
      if (p && !n.fixed) { n.x = p.x; n.y = p.y; }
    });
    if(chapter && folded.delete(chapter.id))saveFolds();
    else if(chapter && visibleGraph.byId){
      const first=nodes[0],old=visibleGraph.byId.get(first.id);
      const dx=old.x-first.x,dy=old.y-first.y;
      for(const n of nodes)compactPositions.set(n.id,{x:n.x+dx,y:n.y+dy});
      saveCompact();
    }
    render();commitNow();
    if(chapter)return toast('已整理「'+chapter.name+'」');
    const modeName = mode === 'tree' ? '树形' : '居中';
    if (count) { toast('已按' + modeName + '整理，保留 ' + count + ' 个固定节点。点「适应」查看全图'); return; }
    const extra = (result.components > 1 ? '，分开摆放 ' + result.components + ' 个剧情块' : '') + (result.isolated ? '，' + result.isolated + ' 个未连接节点移到单独区域' : '');
    toast('已按' + modeName + '整理' + extra);
  }

  /* ============================ 检查器事件 ============================ */

  function onInspectorInput(e) {
    const t = e.target;
    if (!t || !t.dataset) return;
    const d = t.dataset;

    if (t.id === 'vm-search') { filterVariables(t.value); return; }
    if(d.var){
      const v=(S.doc.variables||[]).find(x=>x.id===d.vid); if(!v)return;
      if (d.var === 'note') {
        if (t.value.trim()) v.note = t.value; else delete v.note;
        commitSoon(); return;
      }
      if(d.var==='type') return;
      if(d.var==='name') v.name=t.value;
      if(d.var==='initial') v.initial=v.type==='boolean'?t.value==='true':Math.trunc(Number(t.value)||0);
      if (d.var === 'name') {
        const opt = Array.from(el.inspector.querySelectorAll('[data-seq-var] option')).find(o => o.value === v.id);
        if (opt) opt.textContent = v.name || '未命名';
      }
      if(d.var==='name') {
        el.inspector.querySelectorAll('[data-effect-var] option,[data-expr="varId"] option').forEach(opt=>{
          if(opt.value===v.id) opt.textContent=(v.name||'未命名')+(opt.closest('[data-effect-var]') ? ' · '+variableType(v) : '');
        });
        const selected = singleNode();
        $$('.effect-list', el.inspector).forEach((list,i)=>{
          const effects = (selected.type === 'ending' ? selected : selected.options[i]).effects || [];
          $$('.effect-chip', list).forEach((chip,j)=>{ if (effects[j]?.varId===v.id) chip.firstChild.textContent=effectText(effects[j])+' '; });
        });
      }
      if (v.id === vm.tracking) renderReferencePanel();
      renderNodes();scheduleEdges();commitSoon(); return;
    }

    if (d.prop === 'fixed' || d.act === 'toggle-fixed') {
      setSelectedFixed(t.checked);
      return;
    }
    if (d.prop && d.prop !== 'type') {
      const n = singleNode();
      if (!n) return;
      n[d.prop] = t.value;
      if (d.prop === 'hasOut') {
        n.hasOut = !!t.checked;
        if (!n.hasOut) S.doc.edges = S.doc.edges.filter((edge) => edge.from !== n.id);
        render();
        commitNow();
        return;
      }
      renderNodes();
      scheduleEdges();
      updateStatus();
      if (d.prop === 'title' || d.prop === 'speaker') renderInspectorTitle();
      if (vm.tracking) renderReferencePanel();
      commitSoon();
      return;
    }

    if (d.opt != null) {
      const n = singleNode();
      if (!n || !n.options || !n.options[+d.opt]) return;
      n.options[+d.opt].text = t.value;
      if (vm.tracking) renderReferencePanel();
      renderNodes();
      scheduleEdges();
      updateStatus();
      commitSoon();
      return;
    }

      if(d.expr){
      const n=singleNode(), index=+(t.dataset.condExpr||0), optionIndex=t.dataset.choiceCond==null?null:+t.dataset.choiceCond,holder=optionIndex==null?n:n&&n.options&&n.options[optionIndex];if(!n||(!holder||!Array.isArray(holder.conditions))&&n.type!=='condition')return;
      if(n.type==='condition')n.conditions=conditionExpressions(n);const list=n.type==='condition'?n.conditions:holder.conditions,expr=list[index];if(!expr)return;
      const key=d.expr,v=S.doc.variables.find(x=>x.id===expr.varId);
      if(key==='varId'){expr.varId=t.value;const nv=S.doc.variables.find(x=>x.id===t.value);expr.op='==';expr.value=nv.type==='boolean'?true:0;renderInspector();}
      else if(key==='op')expr.op=t.value;
      else expr.value=v&&v.type==='boolean'?t.value==='true':Math.trunc(Number(t.value)||0);
      if (vm.tracking && key !== 'varId') renderReferencePanel();
      renderNodes();scheduleEdges();commitSoon();return;
    }

    if(d.effectVar!=null||d.effectOp!=null||d.effectValue!=null||d.effectBoolValue!=null)return;

    if (d.doc) {
      S.doc[d.doc] = t.value;
      renderInspectorTitle();
      commitSoon();
      return;
    }

    if (d.eprop) {
      const ed = edgeById(S.selEdgeId);
      if (!ed) return;
      if (d.eprop==='highlight') {
        if (commitTimer) commitNow();
        if (t.checked) ed.highlight=true; else delete ed.highlight;
        if (!ed.color) $('[data-eprop="color"]',el.inspector).value=t.checked?'#f59e0b':'#54657e';
        renderEdges(); commitNow(); return;
      }
      if (d.eprop==='color' && !/^#[a-f\d]{6}$/i.test(t.value)) return;
      ed[d.eprop] = t.value;
      renderEdges();
      commitSoon();
    }
  }

  function renderInspectorTitle() {
    // 只刷新头部显示，不动输入框，避免丢焦点
    const head = el.inspector.querySelector('.insp-head .insp-title');
    if (head) head.textContent = S.doc.title || '未命名剧本';
    const t = el.inspector.querySelector('.insp-head .node-title');
    const n = singleNode();
    if (t && n) t.textContent = titleOf(n);
  }

  function onInspectorChange(e) {
    const t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.eprop==='color') { commitNow(); return; }
    if (t.dataset.conditionJoin) {
      const n=singleNode(), index=Number(t.dataset.conditionJoin);
      if(!n||n.type!=='condition'||!conditionExpressions(n)[index]||index<1)return;
      n.conditions=conditionExpressions(n);
      if(t.value==='or') n.conditions[index].join='or'; else delete n.conditions[index].join;
      render();commitNow();return;
    }
    if (t.hasAttribute('data-choice-mode')) {
      changeChoiceMode(singleNode(), t.value === 'sequence');
      return;
    }
    if (t.matches('[data-seq-count],[data-seq-var],[data-seq-answer]')) {
      changeSequenceSetting(singleNode(), t);
      return;
    }
    if(t.dataset.spacing){
      const key=t.dataset.spacing;
      if(t.validity.rangeUnderflow){t.value=t.min;toast('层间距最少为 3 格，已调整为 3 格');}
      if(!t.validity.valid){t.value=S.doc[key]??'';toast('请输入 3 到 1000 之间的间距');return;}
      S.doc[key]=validSpacing(t.valueAsNumber);
      commitNow();return;
    }
    if (t.dataset.prop === 'type') {
      const n = singleNode();
      if (!n) return;
      changeType(n, t.value);
    } else if(t.dataset.var==='type'){
      const v=(S.doc.variables||[]).find(x=>x.id===t.dataset.vid);if(!v)return;
      const next=t.value;
      t.value=v.type;
      if(next!==v.type) confirmVariableChange(v,next);
    } else if(t.dataset.effectOp!=null || t.dataset.effectVar!=null){
      const row=t.closest('.effect-editor'),varSelect=row.querySelector('[data-effect-var]'),v=S.doc.variables.find(x=>x.id===varSelect.value),op=row.querySelector('[data-effect-op]'),bool=v&&v.type==='boolean';
      if(t.dataset.effectVar!=null)op.innerHTML=bool?'<option value="set">设为</option><option value="toggle">反转</option>':'<option value="add">增加</option><option value="set">设为</option>';
      row.querySelector('.effect-value-wrap').hidden=op.value==='toggle';
      if(bool&&!['set','toggle'].includes(op.value))op.value='set'; else if(!bool&&op.value==='toggle')op.value='add';
      row.querySelector('[data-effect-value]').hidden=bool;row.querySelector('[data-effect-bool-value]').hidden=!bool;row.querySelector('[data-effect-value]').disabled=bool;row.querySelector('[data-effect-bool-value]').disabled=!bool;
    } else if (t.dataset.prop === 'hasOut') {
      const n = singleNode();
      if (!n || n.type !== 'ending') return;
      n.hasOut = !!t.checked;
      if (!n.hasOut) S.doc.edges = S.doc.edges.filter((edge) => edge.from !== n.id);
      render();
      commitNow();
    }
  }

  function onInspectorClick(e) {
    const btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    const n = singleNode();
    if (btn.closest('.vars-section')) { handleVariableAction(btn, act); return; }

    if (act === 'new-seq-var' && isSequence(n)) {
      commitNow();
      const base = (n.title.trim() || '连选') + '得分';
      let name = base, i = 1;
      while (S.doc.variables.some(v => v.name === name)) name = base + (++i);
      const id = uid('v');
      const groupId = S.doc.variables.find(v => v.id === n.sequence.varId)?.groupId || S.doc.variableGroups?.[0]?.id;
      const added = {id, name, type:'integer', initial:0, ...(groupId ? {groupId} : {})};
      S.doc.variables.push(added);
      n.sequence.varId = id;
      renderNodes(); renderEdges(); revealVariable(added, true); commitNow();
      return;
    }
    if(act==='add-condition'){
      const n=singleNode();if(!n||n.type!=='condition'||!S.doc.variables.length)return;
      n.conditions=conditionExpressions(n);const v=S.doc.variables[0];n.conditions.push({varId:v.id,op:'==',value:v.type==='boolean'?true:0});render();commitNow();return;
    }
    if(act==='add-condition-group'){
      const n=singleNode();if(!n||n.type!=='condition'||!S.doc.variables.length||!conditionExpressions(n).length)return;
      n.conditions=conditionExpressions(n);const v=S.doc.variables[0];n.conditions.push({varId:v.id,op:'==',value:v.type==='boolean'?true:0,join:'or'});render();commitNow();return;
    }
    if(act==='del-condition'){
      const n=singleNode();if(!n||n.type!=='condition')return;n.conditions=filterConditionList(conditionExpressions(n),(_,i)=>i!==+btn.dataset.idx);render();commitNow();return;
    }
    if(act==='add-choice-condition'||act==='del-choice-condition'){
      const n=singleNode(),o=n&&n.options&&n.options[+btn.dataset.idx];if(!o)return;o.conditions=Array.isArray(o.conditions)?o.conditions:[];
      if(act==='add-choice-condition'){const v=S.doc.variables[0];if(!v)return;o.conditions.push({varId:v.id,op:'==',value:v.type==='boolean'?true:0});}
      else o.conditions.splice(+btn.dataset.condition,1);
      render();commitNow();return;
    }
    if(act==='add-effect'){
      const i=+btn.dataset.idx,o=n&&n.type==='ending'?n:n&&n.options&&n.options[i];if(!o)return;
      const row=btn.closest('.effect-editor'),varId=row.querySelector('[data-effect-var]').value,v=S.doc.variables.find(x=>x.id===varId),op=row.querySelector('[data-effect-op]').value;
      if(!v){toast('请先在变量管理器中新建分组和变量');return;}
      o.effects=o.effects||[];o.effects.push(v.type==='boolean'?(op==='toggle'?{varId,op:'toggle'}:{varId,op:'set',value:row.querySelector('[data-effect-bool-value]').value==='true'}):{varId,op:op==='set'?'set':'add',value:Math.trunc(Number(row.querySelector('[data-effect-value]').value)||0)});render();commitNow();return;
    }
    if(act==='del-effect'){
      const o=n&&n.type==='ending'?n:n&&n.options&&n.options[+btn.dataset.idx];if(o){o.effects.splice(+btn.dataset.effect,1);render();commitNow();}return;
    }

    if (act === 'del') { deleteSelected(); return; }
    if (act === 'dup') { duplicateSelected(); return; }
    if (act === 'center') { if (n) centerOn(n.id); return; }
    if (act === 'delopt') { if (n) deleteOption(n, +btn.getAttribute('data-idx')); return; }
    if (act === 'addopt') { if (n) addOption(n); return; }
    if (act === 'reset-edge-color') {
      const edge=edgeById(S.selEdgeId); if (!edge?.color) return;
      if (commitTimer) commitNow();
      delete edge.color; renderEdges(); renderInspector(); commitNow(); return;
    }
    if (act === 'export-selection') return exportSelection();
    if (act === 'del-edge') { deleteSelected(); return; }
    if (act === 'align-left') { alignLeft(); return; }
    if (act === 'align-top') { alignTop(); return; }
    if (act === 'dist-v') { distributeV(); return; }
    if (act === 'unfix') { setSelectedFixed(false); return; }
    if (act === 'new') { newDocument(); return; }
    if (act === 'demo') { loadDemo(); return; }
    if (act === 'export') { exportJSON(); return; }
    if (act === 'png') { openImageExport(); return; }
  }

  /* ============================ 右键菜单 ============================ */

  let ctxMenu = null;

  function closeContextMenu() {
    if (ctxMenu) { ctxMenu.remove(); ctxMenu = null; }
  }

  function openContextMenu(e, world) {
    closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    let html = '';
    if (S.sel.size) {
      html += `<button data-cmd="export-selection">导出选中节点图片 · ${S.sel.size} 个</button>`;
      html += `<button data-cmd="chapter">创建章节 · ${S.sel.size} 个节点</button>`;
      if (S.doc.chapters?.length) html += '<button data-cmd="assign">移动到章节…</button>';
      html += '<div class="sep"></div>';
    }
    const SQCLS = { start: 's-start', scene: 's-scene', choice: 's-choice', condition: 's-cond', ending: 's-end', note: 's-note' };
    ['start', 'scene', 'choice', 'condition', 'ending', 'note'].forEach(function (k) {
      html += '<button data-type="' + k + '"><span class="sq ' + SQCLS[k] + '"></span>新建' + TYPES[k].label + '</button>';
    });
    html += '<div class="sep"></div><button data-cmd="paste">粘贴到此处</button>';
    menu.innerHTML = html;
    document.body.appendChild(menu);

    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.min(e.clientX, window.innerWidth - mw - 8) + 'px';
    menu.style.top = Math.min(e.clientY, window.innerHeight - mh - 8) + 'px';

    menu.addEventListener('click', function (ev) {
      const b = ev.target.closest('button');
      if (!b) return;
      const type = b.getAttribute('data-type');
      const cmd = b.getAttribute('data-cmd');
      closeContextMenu();
      if (cmd === 'chapter') return editChapter();
      if (cmd === 'export-selection') return exportSelection();
      if (cmd === 'assign') return assignChapter();
      if (type) {
        addNodeAt(type, world.x - NODE_W / 2, world.y - 20);
      } else if (cmd === 'paste') {
        if (clipboard) pasteNodes(world);
        else toast('剪贴板是空的');
      }
    });

    ctxMenu = menu;
  }

  let clipboard = null;

  function selectedGraph() {
    const nodes=selectedNodes();
    const edges=S.doc.edges.filter(e=>S.sel.has(e.from) && S.sel.has(e.to));
    return JSON.parse(JSON.stringify({nodes,edges}));
  }

  function copySelected() {
    const ns = selectedNodes();
    if (!ns.length) return;
    clipboard = selectedGraph();
    toast('已复制 ' + ns.length + ' 个节点');
  }

  function pasteNodes(world,graph=clipboard) {
    if (!graph?.nodes.length) return;
      const {nodes,edges}=JSON.parse(JSON.stringify(graph));
    const dx=world?Math.round(world.x-Math.min(...nodes.map(n=>n.x))):48;
    const dy=world?Math.round(world.y-Math.min(...nodes.map(n=>n.y))):48;
    const ids=new Map(), ports=new Map();
      for(const n of nodes) {
      const remap=new Map();
      ports.set(n.id,remap);
      ids.set(n.id,n.id=uid('n'));
      n.x+=dx; n.y+=dy;
      for(const o of n.options||[]) remap.set(o.id,o.id=uid('o'));
        if (n.sequence) {
        n.sequence.answers = n.sequence.answers.map(id => remap.get(id) || '');
        n.sequence = normalizeSequence(n.sequence, n.options, S.doc.variables);
        if (isSequence(n)) remap.set('out', 'out');
        }
        if (n.type === 'condition') n.conditions = normalizeConditionList(n.conditions, S.doc.variables);
        (n.options || []).forEach(o => { o.conditions = normalizeOptionConditions(o.conditions, S.doc.variables); });
        S.doc.nodes.push(n);
    }
    for(const e of edges) {
      const fromPort=ports.get(e.from).get(e.fromPort)??e.fromPort;
      S.doc.edges.push({...e,id:uid('e'),from:ids.get(e.from),to:ids.get(e.to),fromPort});
    }
    S.sel = new Set(ids.values());
    S.selEdgeId = null;
    render();
    commitNow();
  }

  /* ============================ 轻提示 ============================ */

  let toastEl = null;
  let toastTimer = null;

  function toast(msg) {
    if (toastEl) { toastEl.remove(); toastEl = null; }
    if (toastTimer) clearTimeout(toastTimer);
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    document.body.appendChild(t);
    toastEl = t;
    toastTimer = setTimeout(function () {
      t.classList.add('out');
      setTimeout(() => t.remove(), 200);
      if (toastEl === t) toastEl = null;
    }, 1900);
  }

  /* ============================ 弹窗基座 ============================ */

  function openModal(opts) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const footer = opts.footer
      ? '<div class="modal-foot">' + opts.footer + '</div>'
      : '';
    backdrop.innerHTML =
      '<div class="modal' + (opts.wide ? ' wide' : '') + '">' +
        '<div class="modal-head">' +
          '<h3>' + esc(opts.title || '') + '</h3>' +
          '<button class="modal-x" data-close title="关闭 (Esc)">✕</button>' +
        '</div>' +
        '<div class="modal-body">' + (opts.body || '') + '</div>' +
        footer +
      '</div>';

    const modal = backdrop.firstChild;
    function close() {
      backdrop.remove();
      if (opts.onClose) opts.onClose();
    }
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) return close();
      const x = e.target.closest ? e.target.closest('[data-close]') : null;
      if (x) close();
    });
    el.modalRoot.appendChild(backdrop);
    if (opts.onMount) opts.onMount(modal, close);
    return { modal: modal, close: close };
  }

  function showConfirm(text, okText, onOk) {
    const ref = openModal({
      title: '确认',
      body: '<div style="font-size:12.5px;line-height:1.8;color:#b7c4d3">' + esc(text) + '</div>',
      footer: '<div class="grow"></div><button class="btn" data-close>取消</button>' +
        '<button class="btn" id="cf-ok" style="background:rgba(255,95,122,.14);color:#ff8fa3">' + esc(okText || '确定') + '</button>'
    });
    if ($('.dav-manager')) ref.modal.querySelector('.modal-foot [data-close]').focus();
    ref.modal.querySelector('#cf-ok').addEventListener('click', function () {
      ref.close();
      onOk();
    });
  }

  /* ============================ 剧情预览 ============================ */

  function findStartNode() {
    const starts = S.doc.nodes.filter((n) => n.type === 'start');
    if (starts.length) return starts[0];
    const withIn = new Set(S.doc.edges.map((e) => e.to));
    const roots = S.doc.nodes.filter((n) => !withIn.has(n.id));
    return roots[0] || S.doc.nodes[0] || null;
  }

  function outEdgeOf(node, port) {
    return S.doc.edges.filter((e) => e.from === node.id && e.fromPort === port)[0] || null;
  }

  function openPreview() {
    const start = findStartNode();
    if (!start) { toast('剧本里还没有节点'); return; }

    const ref = openModal({
      title: '剧情预览',
      wide: true,
      body: '<div class="pv" id="pv"></div>',
      footer:
        '<span class="pv-note">只读预览，不改动画布</span>' +
        '<div class="grow"></div>' +
        '<button class="btn" id="pv-back">← 上一步</button>' +
        '<button class="btn" id="pv-restart">重新开始</button>'
    });

    const pv = ref.modal.querySelector('#pv');
    let cur = start;
    let round = 0;
    let trail = [];
    let backStack = [];
    let values = Object.fromEntries((S.doc.variables||[]).map(v=>[v.id,v.initial]));

    function restart(carry=false){
      cur=start; round=0; trail=[]; backStack=[];
      if(!carry)values=Object.fromEntries(S.doc.variables.map(v=>[v.id,v.initial]));
      if(cur.type==='ending')applyEffects(cur.effects,values);
      paint();
    }
    function paint() {
      const n = cur;
      const crumbs = trail.concat([titleOf(n)]);
      let h = '<div class="pv-crumbs">' + crumbs.map((c) => '<span>' + esc(c) + '</span>').join('<i>›</i>') + '</div>';
      const text = textBlock('pv-text', n.text);
      const card = (n.type === 'ending' ? '<div class="pv-end-mark">END</div>' : '') +
        textBlock('pv-speaker', n.speaker) + textBlock('pv-title', n.title) + text;
      if (card) h += '<div class="pv-card' + (text ? '' : ' compact') + '">' + card + '</div>';

      if((S.doc.variables||[]).length) h+='<div class="pv-vars"><b>变量</b>'+(S.doc.variables||[]).map(v=>'<span>'+esc(v.name)+'：'+(v.type==='boolean'?valueText(!!values[v.id]):Number(values[v.id]||0))+'</span>').join('')+'</div>';


      if (n.type === 'ending') {
        const e = n.hasOut ? outEdgeOf(n, 'out') : null;
        h += '<div class="pv-actions">' +
          (e ? '<button class="btn accent" data-pv="next">继续 → ' + esc(titleOf(nodeById(e.to))) + '</button>' : '') +
          (n.hasOut && !e ? '<span class="ph">后续出口还没有连接</span>' : '') +
          (S.doc.variables.length?'<button class="btn" data-pv="carry">继承变量开始下一周目</button>':'')+
          '<button class="btn' + (e ? '' : ' accent') + '" data-pv="restart">重新开始</button></div>';
      } else if (isSequence(n)) {
        const plan = sequencePlan(n);
        const warning = plan.problem || (!outEdgeOf(n, 'out') ? '共用出口还没有连接' : '');
        h += `<div class="pv-choices"><div class="pv-round"><b>第 ${round + 1} / ${plan.count} 轮</b><span>请选择一项</span></div>`;
        if (warning) h += `<div class="seq-warn">${esc(warning)}</div>`;
        for (const o of n.options) {
          if (!plan.visible(o, round)) continue;
          h += `<button class="pv-choice pv-seq-option${warning ? ' dead' : ''}" data-pv="round" data-option="${esc(o.id)}"${warning ? ' disabled' : ''}>` +
            `<span class="pv-choice-label">${esc(o.text.trim() || '（未命名）')}</span></button>`;
        }
        h += '</div>';
      } else if (n.type === 'choice' || n.type === 'condition') {
        h += '<div class="pv-choices">';
        const conditions=n.type==='condition'?conditionExpressions(n):[];
        const isCondition=n.type==='condition';
        const retryChoice = !isCondition && S.doc.edges.some(e => e.from === n.id && e.to === n.id);
        if (retryChoice && backStack.at(-1)?.id === n.id) {
          h += '<div class="pv-note" role="status">请再选一次。</div>';
        }
        const conditionValue=isCondition?conditionNodePass(conditions,values):null;
        if(isCondition){
          const summary=conditions.length?conditionText(conditions):'未设置条件';
          h+='<div class="pv-condition-result">'+esc(summary)+' → <b>'+(conditions.length?(conditionValue?'满足':'不满足'):'请先设置')+'</b></div>';
        }
        outPorts(n).forEach(function (p) {
          const e = outEdgeOf(n, p.port);
          const to = e ? nodeById(e.to) : null;
          const option=n.type==='choice'?(n.options||[]).find(o=>o.id===p.port):null;
          const allowed=n.type!=='choice'||!option||conditionsPass(option.conditions||[],values);
          const picked=isCondition ? (conditions.length && p.port===(conditionValue?'yes':'no')) : true;
          const canGo=!!e&&allowed&&picked;
          h += '<button class="pv-choice' + (canGo ? '' : ' dead') + '" data-pv="go" data-port="' + esc(p.port) + '"' + (canGo ? '' : ' disabled') + '>' +
            '<span class="pv-choice-label">'+(option?choiceLabel(option,p.label||'继续'):esc(p.label||'继续'))+'</span>'+


            '<span class="pv-choice-go">' + (!e?'未连接':!allowed?'条件不满足':!picked?'条件结果未选中':retryChoice?'':'→ '+esc(titleOf(to))) + '</span>' +
            '</button>';
        });
        h += '</div>';
      } else {
        const e = outEdgeOf(n, 'out');
        h += '<div class="pv-actions">' +
          (e ? '<button class="btn accent" data-pv="next">继续 →</button>'
             : '<span class="ph">这里是死路，后面没有接任何节点</span>') +
          '</div>';
      }
      pv.innerHTML = h;
      ref.modal.querySelector('#pv-back').disabled = backStack.length === 0;
    }

    function go(id, effects, nextRound = 0) {
      const to = nodeById(id);
      if (!to) return;
      backStack.push({ id: cur.id, round, trail: trail.slice(), values: {...values} });
      if (!nextRound && id !== cur.id) trail.push(titleOf(cur));
      round = nextRound;
      applyEffects(effects,values); cur = to;
      if(cur.type==='ending')applyEffects(cur.effects,values);
      paint();
    }

    pv.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('[data-pv]') : null;
      if (!b) return;
      const cmd = b.getAttribute('data-pv');
      if (cmd === 'round' && isSequence(cur)) {
        const plan = sequencePlan(cur), exit = outEdgeOf(cur, 'out');
        const option = cur.options.find(o => o.id === b.dataset.option);
        if (!exit || plan.problem || !option || !plan.visible(option, round)) return;
        const effects = plan.winners[round] === option ? [{varId:plan.variable.id, op:'add', value:1}] : [];
        if (round + 1 < plan.count) go(cur.id, effects, round + 1);
        else go(exit.to, effects);
      } else if (cmd === 'go') {
        const port=b.getAttribute('data-port'), e2 = outEdgeOf(cur, port);
        if(cur.type==='choice'){
          const option=(cur.options||[]).find(o=>o.id===port);
          if(option&&e2&&conditionsPass(option.conditions||[],values))go(e2.to,option.effects);
          return;
        }
        if(cur.type==='condition'){
          const conditions=conditionExpressions(cur);
          if(!conditions.length || port!==(conditionNodePass(conditions,values)?'yes':'no'))return;
        }
        if (e2) go(e2.to);
      } else if (cmd === 'next') {
        const e2 = outEdgeOf(cur, 'out');
        if(e2)go(e2.to);
      } else if(cmd==='carry')restart(true);
      else if (cmd === 'restart') {
      restart();
      }
    });

    ref.modal.querySelector('#pv-back').addEventListener('click', function () {
      const prev = backStack.pop();
      if (!prev) return;
      cur = nodeById(prev.id) || start;
      round = prev.round;
      trail = prev.trail;
      values=prev.values||values;
      paint();
    });

    ref.modal.querySelector('#pv-restart').addEventListener('click', function () {
      restart();
    });

    restart();
  }

  /* ============================ 结构检查 ============================ */

  function collectIssues() {
    const issues = [];
    const nodes = S.doc.nodes;
    if (!nodes.length) {
      issues.push({ level: 'error', text: '画布是空的，先加一个「起点」节点', nodeId: null });
      return issues;
    }

    const starts = nodes.filter((n) => n.type === 'start');
    if (!starts.length) issues.push({ level: 'warn', text: '没有「起点」类型的节点，预览时只能靠猜测找入口', nodeId: null });
    if (starts.length > 1) issues.push({ level: 'warn', text: '有 ' + starts.length + ' 个起点节点，确认不是重复', nodeId: null });

    nodes.forEach(function (n) {
      if (n.type === 'note' || (n.type === 'ending' && !n.hasOut)) return;
      if (isSequence(n)) {
        const {problem} = sequencePlan(n);
        if (problem) issues.push({ level:'error', text:'「' + titleOf(n) + '」' + problem, nodeId:n.id });
      }
      const ports = outPorts(n);
      if (!ports.length) return;
      const missing = ports.filter((p) => !outEdgeOf(n, p.port));
      if (n.type === 'choice' && !missing.length && ports.every(p => outEdgeOf(n,p.port).to === n.id)) {
        issues.push({level:'warn', text:'「' + titleOf(n) + '」所有选项都连回本节点，至少将一项连到后续剧情', nodeId:n.id});
      }
      if (missing.length === ports.length) {
        issues.push({ level: 'error', text: '「' + titleOf(n) + '」没有任何后续连线（死路）', nodeId: n.id });
      } else if (missing.length) {
        const names = missing.map((p) => p.label || '默认出口').join('、');
        issues.push({
          level: 'warn',
          text: '「' + titleOf(n) + '」有 ' + missing.length + ' 个分支没接：' + names,
          nodeId: n.id
        });
      }
    });

    const root = starts[0] || findStartNode();
    if (root) {
      const reach = new Set([root.id]);
      const q = [root.id];
      let guard = 0;
      while (q.length && guard++ < nodes.length * 8 + 100) {
        const id = q.shift();
        S.doc.edges.forEach(function (e) {
          if (e.from === id && !reach.has(e.to)) { reach.add(e.to); q.push(e.to); }
        });
      }
      nodes.forEach(function (n) {
        if (!reach.has(n.id)) {
          issues.push({ level: 'warn', text: '「' + titleOf(n) + '」从起点走不到（孤立节点）', nodeId: n.id });
        }
      });
    }

    if (!nodes.some((n) => n.type === 'ending')) {
      issues.push({ level: 'warn', text: '还没有结局节点，分支会一直悬着', nodeId: null });
    }

    return issues;
  }

  function openCheck() {
    const issues = collectIssues();
    const errors = issues.filter((i) => i.level === 'error').length;
    const body = issues.length
      ? '<div class="issues">' + issues.map(function (it) {
          return '<div class="issue ' + it.level + '" data-node="' + esc(it.nodeId || '') + '">' +
            '<span class="lv">' + (it.level === 'error' ? '错误' : '提醒') + '</span>' +
            '<span class="tx">' + esc(it.text) + '</span>' +
            (it.nodeId ? '<span class="go">定位 →</span>' : '') +
            '</div>';
        }).join('') + '</div>'
      : '<div class="issues"><div class="empty">没发现问题，所有分支都接上了。</div></div>';

    const ref = openModal({
      title: '结构检查 · ' + (issues.length ? issues.length + ' 项（' + errors + ' 个错误）' : '通过'),
      body: body,
      footer: '<span class="pv-note">点条目可以定位到对应节点</span><div class="grow"></div><button class="btn" data-close>知道了</button>'
    });

    ref.modal.addEventListener('click', function (e) {
      const it = e.target.closest ? e.target.closest('.issue') : null;
      if (!it) return;
      const id = it.getAttribute('data-node');
      if (!id) return;
      S.sel = new Set([id]);
      S.selEdgeId = null;
      render();
      centerOn(id);
      ref.close();
    });
  }

  /* ====================== 整图导出：共用矢量绘制指令 ====================== */

  function hexAlpha(hex, a) {
    const h = String(hex || '#7c9cff').replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const r = parseInt(full.slice(0, 2), 16) || 0;
    const g = parseInt(full.slice(2, 4), 16) || 0;
    const b = parseInt(full.slice(4, 6), 16) || 0;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function clipText(ctx, text, maxW) {
    const s = String(text);
    if (maxW <= 0) return '';
    if (ctx.measureText(s).width <= maxW) return s;
    const chars = Array.from(s);
    let lo = 0, hi = chars.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (ctx.measureText(chars.slice(0, mid).join('') + '…').width <= maxW) lo = mid;
      else hi = mid;
    }
    return chars.slice(0, lo).join('') + '…';
  }

  // 按页面实际排版提取每一行。手工按字符宽度换行会在中英文混排时截掉末行。
  function eachPrintedLine(block, scale, emit) {
    const range = document.createRange();
    const top = block.getBoundingClientRect().top;
    const lineHeight = parseFloat(getComputedStyle(block).lineHeight) || 18;
    for (const node of block.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue; // <br> 已体现在后面文字的坐标中
      const str = node.data;
      const middle = i => {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        return ((r.top + r.bottom) / 2 - top) / scale;
      };
      for (let start = 0; start < str.length;) {
        const y = middle(start);
        let lo = start, hi = str.length;
        while (lo + 1 < hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (middle(mid) < y + lineHeight * 0.5) lo = mid;
          else hi = mid;
        }
        const line = str.slice(start, hi).replace(/[\t\n\r ]+/g, ' ').trim();
        if (line) emit(line, y);
        start = hi;
      }
    }
  }

  function imageScene(chapter) {
    const {nodes,edges}=chapter?chapterGraph(chapter):S.doc;
    if (!nodes.length) return null;
    const viewScale = S.view.scale || 1;
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const measure = document.createElement('canvas').getContext('2d');
    const PAD = 56;
    const routes = edgeRoutes(nodes,edges);
    const box = boundsOf(nodes, routes);
    const title = (S.doc.title || '未命名剧本')+(chapter?' · '+chapter.name:'');
    const sub = nodes.length + ' 个节点 · ' + routes.length + ' 条连线 · Branch Studio 导出';
    measure.font = '600 21px ' + family;
    const titleWidth = measure.measureText(title).width;
    measure.font = '400 11.5px ' + family;
    const desc = chapter?'':(S.doc.desc || '').trim();
    const descOffset = titleWidth + 24;
    const contentW = Math.max(box.w, titleWidth, measure.measureText(sub).width, desc ? descOffset + 280 : 0);
    const lines = [];
    if (desc) {
      measure.font = '400 14px ' + family;
      const limit = Math.min(840, contentW - descOffset);
      for (const paragraph of desc.split(/\r\n?|\n/)) {
        let line = '';
        for (const ch of paragraph) {
          if (line && measure.measureText(line + ch).width > limit) {
            lines.push(line); line = '';
          }
          line += ch;
        }
        lines.push(line);
      }
    }
    const HEAD = 94 + Math.max(0,lines.length - 1) * 21;
    const scene = {
      x: Math.floor(box.x) - PAD, y: Math.floor(box.y) - PAD - HEAD,
      w: Math.ceil(box.x + contentW) - Math.floor(box.x) + PAD * 2,
      h: Math.ceil(box.y + box.h) - Math.floor(box.y) + PAD * 2 + HEAD,
      family, title, name: safeFileName(title), count: nodes.length, layers: []
    };
    if (![scene.x, scene.y, scene.w, scene.h].every(Number.isFinite)) throw new Error('节点坐标无效');
    let items;
    function layer(x, y, w, h) {
      items = [];
      scene.layers.push({ x, y, w, h, items });
    }
    function rect(x, y, w, h, r, fill, stroke, dash) {
      items.push({ kind: 'rect', x, y, w, h, r, fill, stroke, dash });
    }
    function path(d, stroke, sw = 1, dash, fill) {
      items.push({ kind: 'path', d, stroke, sw, dash, fill });
    }
    function rule(x, y, width) {
      path('M ' + x + ' ' + y + ' h ' + width, 'rgba(255,255,255,0.06)');
    }
    function text(value, x, cy, size, fill, weight = 400, center = false, maxWidth) {
      if (!value) return;
      if (maxWidth !== undefined) {
        measure.font = weight + ' ' + size + 'px ' + family;
        value = clipText(measure, value, maxWidth);
      }
      items.push({ kind: 'text', value, x, y: cy + size * 0.35, size, weight, fill, center });
    }

    const left = box.x - 6;
    layer(left, scene.y, contentW + 12, HEAD);
    text(title, left, scene.y + 43, 21, '#eef3fa', 600);
    lines.forEach((line,i) => text(line, left + descOffset, scene.y + 45 + i * 21, 14, '#bac9de'));
    text(sub, left, scene.y + 68, 11.5, '#98a6ba');
    rule(left, scene.y + HEAD - 12, contentW + 12);

    routes.forEach(function ({ e, b, d, mid: m, back, label, points }) {
      measure.font = '400 10px ' + family;
      const tw = label ? measure.measureText(label).width + 10 : 0;
      const xs = points.map(p => p.x).concat(m.x - tw / 2, m.x + tw / 2);
      const ys = points.map(p => p.y).concat(m.y - 15, m.y);
      const x = Math.min(...xs), y = Math.min(...ys);
      layer(x - 12, y - 6, Math.max(...xs) - x + 24, Math.max(...ys) - y + 12);
      const ink = e.color || (e.highlight ? '#f59e0b' : back ? '#bb9aeb' : '#8091ab');
      path(d, ink, e.highlight ? 3.5 : back ? 1.8 : 1.3, back ? [8, 5] : null);
      path(S.doc.vertical ? `M ${b.x} ${b.y-1.5} l -4.2 -9 h 8.4 Z` : `M ${b.x - 1.5} ${b.y} l -9 -4.2 v 8.4 Z`, null, 1, null, ink);
      if(e.color) for(const item of items) item.customInk=true;
      if (label) {
        rect(m.x - tw / 2, m.y - 15, tw, 15, 5, '#0f151d', '#27303c');
        text(label, m.x, m.y - 7.5, 10, back ? '#d3b5ff' : '#adbed4', 400, true);
      }
    });

    // 节点
    nodes.forEach(function (n) {
      const ne = nodeEl(n.id);
      if (!ne) return;
      const t = TYPES[n.type] || TYPES.scene;
      const nr = ne.getBoundingClientRect();
      const w = ne.offsetWidth;
      const h = ne.offsetHeight;
      const X = n.x;
      const Y = n.y;

      function local(elx) {
        const r = elx.getBoundingClientRect();
        return {
          x: X + (r.left - nr.left) / viewScale,
          y: Y + (r.top - nr.top) / viewScale,
          w: r.width / viewScale,
          h: r.height / viewScale
        };
      }

      function centerY(lb) {
        return lb.y + lb.h / 2;
      }

      layer(X - 8, Y - 2, w + 16, h + 4);
      rect(X + 0.5, Y + 0.5, w - 1, h - 1, 10, 'card', '#2e3a4b', n.type === 'note' ? [5, 4] : null);
      const accent = hexAlpha(t.color, 0.85);
      if (S.doc.vertical) rect(X + 14, Y - 1, Math.max(8, w - 28), 3, 1.5, accent);
      else rect(X - 1, Y + 14, 3, Math.max(8, h - 28), 1.5, accent);

      // 头部：图标 / 标题 / 类型角标
      const gEl = ne.querySelector('.glyph');
      if (gEl) {
        const gb = local(gEl);
        rect(gb.x, gb.y, gb.w, gb.h, 6, hexAlpha(t.color, 0.2));
        text(gEl.textContent.trim(), gb.x + gb.w / 2, centerY(gb), 10, t.color, 700, true);
      }

      const tEl = ne.querySelector('.node-title');
      if (tEl) {
        const tb = local(tEl);
        text(tEl.textContent.trim(), tb.x, centerY(tb), 12.5, '#eef3fa', 600, false, tb.w);
      }

      const tagEl = ne.querySelector('.node-tag');
      if (tagEl) {
        const gb = local(tagEl);
        rect(gb.x, gb.y, gb.w, gb.h, 5, hexAlpha(t.color, 0.12));
        text(tagEl.textContent.trim(), gb.x + gb.w / 2, centerY(gb), 9.5, t.color, 400, true);
      }

      const bodyEl = ne.querySelector('.node-body');
      if (bodyEl) rule(X + 1, local(bodyEl).y, local(bodyEl).w);

      // 只有说话人、没有台词时，也要画出实际占据这一行的名字。
      const speakerEl = ne.querySelector('.speaker');
      if (speakerEl) {
        const sb = local(speakerEl);
        rect(sb.x, sb.y, sb.w, sb.h, 5, hexAlpha(t.color, 0.14));
        text(speakerEl.textContent.trim(), sb.x + 7, centerY(sb), 10.5, t.color, 600, false, sb.w - 14);
      }

      // 正文
      const textEl = ne.querySelector('.node-text');
      if (textEl) {
        const cs = getComputedStyle(textEl);
        const tb = local(textEl);
        const fs = parseFloat(cs.fontSize) || 11.5;
        eachPrintedLine(textEl, viewScale, (line, y) => {
          text(line, tb.x, tb.y + y, fs, n.type === 'ending' ? '#edbdd0' : '#c3cfdf');
        });
      }

      // 连选：沿用画布的行高、换行和折叠状态，不导出展开按钮和悬停高亮。
      const sequenceBody = ne.querySelector('.seq-body');
      if (sequenceBody) {
        rule(X + 1, local(sequenceBody).y, w - 2);
        for (const row of sequenceBody.querySelectorAll('tr')) {
          const r = local(row);
          rule(r.x, r.y + r.h, r.w);
        }
        for (const span of sequenceBody.querySelectorAll('.seq-ink')) {
          const r = local(span), cs = getComputedStyle(span), cl = span.classList;
          const badge = cl.contains('seq-badge'), index = cl.contains('seq-index');
          const green = cl.contains('seq-green') || cl.contains('seq-points');
          const muted = index || cl.contains('seq-hint') || cl.contains('seq-arrow') || span.closest('.seq-foot,.seq-summary thead,.seq-matrix td');
          const ink = green ? '#78e6d4' : cl.contains('seq-warn') ? t.color : muted ? '#9facbf' : '#eef3fa';
          if (badge) rect(r.x, r.y, r.w, r.h, 5, 'rgba(43,153,126,0.14)', 'rgba(70,192,161,0.25)');
          if (index) rect(r.x, r.y, r.w, r.h, 4, 'rgba(137,155,179,0.14)');
          const center = badge || cs.textAlign === 'center';
          eachPrintedLine(span, viewScale, (line, y) => {
            text(line, r.x + (center ? r.w / 2 : 0), r.y + y, parseFloat(cs.fontSize), ink, Number(cs.fontWeight) || 400, center);
          });
        }
      }

      // 选项行
      const optsBox = ne.querySelector('.opts');
      ne.querySelectorAll(':scope > .effect-stack .opt-effect').forEach(b=>{const r=local(b),cs=getComputedStyle(b);rect(r.x,r.y,r.w,r.h,5,cs.backgroundColor,cs.borderColor);text(b.textContent,r.x+r.w/2,centerY(r),9.5,cs.color,600,true);});
      ne.querySelectorAll('.node-conditions .choice-predicate,.node-conditions .condition-join').forEach(badge=>{const bb=local(badge),cs=getComputedStyle(badge);if(badge.classList.contains('choice-predicate'))rect(bb.x,bb.y,bb.w,bb.h,5,cs.backgroundColor,cs.borderColor);text(badge.textContent.trim(),bb.x+(badge.classList.contains('choice-predicate')?6:0),centerY(bb),badge.classList.contains('choice-predicate')?9.5:9,cs.color,badge.classList.contains('choice-predicate')?600:400);});
      const optEls = Array.prototype.slice.call(ne.querySelectorAll('.opt'));
      if (optsBox && optEls.length) {
        rule(X + 1, local(optsBox).y, w - 2);

        optEls.forEach(function (oe) {
          const rb = local(oe);
          const unlinked = oe.classList.contains('unlinked');

          const idxEl = oe.querySelector('.opt-idx');
          if (idxEl) {
            const ib = local(idxEl);
            text(idxEl.textContent.trim(), ib.x + ib.w / 2, centerY(ib), 10.5, '#8eacff', 600, true);
          }

          const txtEl = oe.querySelector('.opt-text');
          if (txtEl) {
            const labelEl=txtEl.querySelector('.choice-title,.condition-title')||txtEl,cb=local(labelEl);
            const mainEl=txtEl.querySelector('.condition-outcome');
            if(mainEl){const mb=local(mainEl);const label=(mainEl.textContent||'').trim();const cs=getComputedStyle(mainEl);rect(mb.x,mb.y,mb.w,mb.h,5,cs.backgroundColor,cs.borderColor);text(label,mb.x+mb.w/2,centerY(mb),10,cs.color,700,true);}
            txtEl.querySelectorAll('.opt-effect,.choice-predicate').forEach(badge=>{const bb=local(badge),cs=getComputedStyle(badge);rect(bb.x,bb.y,bb.w,bb.h,5,cs.backgroundColor,cs.borderColor);text(badge.textContent.trim(),bb.x+bb.w/2,centerY(bb),9.5,cs.color,600,true);});
            if(!mainEl)eachPrintedLine(labelEl, viewScale, (line, y) => {
              text(line, cb.x, cb.y + y, 12, unlinked ? '#94a2b6' : '#d0dcec');
            });
          }
          if (oe !== optEls[optEls.length - 1]) {
            if (S.doc.vertical) path(`M ${rb.x+rb.w} ${rb.y} v ${rb.h}`, '#27303c', 1);
            else rule(X + 1, rb.y + rb.h, w - 2);
          }
        });
      }

      // 端口小圆点
      ne.querySelectorAll('.port').forEach(function (pe) {
        const pb = local(pe);
        items.push({ kind: 'circle', x: pb.x + pb.w / 2, y: centerY(pb), r: 3.6,
          fill: '#161d27', stroke: hexAlpha(t.color, 0.8), sw: 1.3 });
      });
    });
    return scene;
  }

  // 纯 SVG：保留可选中的文字和原始曲线，不嵌位图、HTML 或外部资源。
  function svgImage(scene) {
    const { x, y, w, h } = scene;
    const xml = value => esc(String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd'));
    const num = value => Math.round(value * 1000) / 1000;
    const bg = `x="${x}" y="${y}" width="${w}" height="${h}"`;
    function paint(key, color) {
      if (color === 'card') return 'fill="url(#card)"';
      const alpha = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(color);
      return alpha ? `${key}="rgb(${alpha[1]},${alpha[2]},${alpha[3]})" ${key}-opacity="${alpha[4]}"` : `${key}="${color || 'none'}"`;
    }
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}" font-family="${xml(scene.family)}" text-rendering="geometricPrecision">`,
      `<title>${xml(scene.title)}</title>`,
      '<defs><linearGradient id="card" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#1b2330"/><stop offset="1" stop-color="#161d27"/></linearGradient>',
      `<pattern id="grid" patternUnits="userSpaceOnUse" x="${-GRID/2}" y="${-GRID/2}" width="${GRID}" height="${GRID}" viewBox="${-GRID/2} ${-GRID/2} ${GRID} ${GRID}">`,
      '<rect x="-0.7" y="-0.7" width="1.4" height="1.4" fill="#fff" fill-opacity="0.055"/></pattern></defs>',
      scene.white ? `<rect ${bg} fill="#ffffff"/>` : `<rect ${bg} fill="#0d1117"/><rect ${bg} fill="url(#grid)"/>`
    ];
    for (const layer of scene.layers) {
      lines.push('<g>');
      for (const item of layer.items) {
        const px = num(item.x), py = num(item.y);
        let style = paint('fill', item.fill);
        if (item.stroke) style += ` ${paint('stroke', item.stroke)} stroke-width="${item.sw || 1}"`;
        if (item.dash) style += ` stroke-dasharray="${item.dash.join(' ')}"`;
        switch (item.kind) {
          case 'text':
            lines.push(`<text x="${px}" y="${py}" font-size="${item.size}" font-weight="${item.weight}" text-anchor="${item.center ? 'middle' : 'start'}" ${style}>${xml(item.value)}</text>`);
            break;
          case 'rect':
            lines.push(`<rect x="${px}" y="${py}" width="${num(item.w)}" height="${num(item.h)}" rx="${item.r}" ${style}/>`);
            break;
          case 'circle':
            lines.push(`<circle cx="${px}" cy="${py}" r="${item.r}" ${style}/>`);
            break;
          case 'path':
            lines.push(`<path d="${xml(item.d)}" ${style}/>`);
            break;
        }
      }
      lines.push('</g>');
    }
    lines.push('</svg>');
    return new Blob([lines.join('\n')], { type: 'image/svg+xml;charset=utf-8' });
  }

  // 每块都直接以目标像素密度绘制。tx / ty 是输出像素坐标，不是视口坐标。
  function paintImage(ctx, scene, k, tx, ty) {
    const { width, height } = ctx.canvas;
    const left = scene.x + tx / k, top = scene.y + ty / k;
    const right = left + width / k, bottom = top + height / k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = scene.white ? '#ffffff' : '#0d1117';
    ctx.fillRect(0, 0, width, height);
    ctx.setTransform(k, 0, 0, k, -scene.x * k - tx, -scene.y * k - ty);
    ctx.fillStyle = 'rgba(255,255,255,0.055)';
    if (!scene.white) for (let y = Math.floor(top / GRID) * GRID; y < bottom + 1; y += GRID) {
      for (let x = Math.floor(left / GRID) * GRID; x < right + 1; x += GRID) {
        ctx.fillRect(x - 0.7, y - 0.7, 1.4, 1.4);
      }
    }
    ctx.textBaseline = 'alphabetic';
    if ('textRendering' in ctx) ctx.textRendering = 'geometricPrecision';
    for (const layer of scene.layers) {
      if (layer.x > right || layer.y > bottom || layer.x + layer.w < left || layer.y + layer.h < top) continue;
      for (const item of layer.items) {
        const { x, y, w, h, r } = item;
        if (item.fill === 'card') {
          const gradient = ctx.createLinearGradient(0, y, 0, y + h);
          gradient.addColorStop(0, '#1b2330');
          gradient.addColorStop(1, '#161d27');
          ctx.fillStyle = gradient;
        } else if (item.fill) ctx.fillStyle = item.fill;
        if (item.kind === 'text') {
          ctx.font = `${item.weight} ${item.size}px ${scene.family}`;
          ctx.textAlign = item.center ? 'center' : 'left';
          ctx.fillText(item.value, x, y);
          continue;
        }
        let shape;
        if (item.kind === 'path') {
          shape = new Path2D(item.d);
        } else if (item.kind === 'circle') {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
        } else {
          roundRectPath(ctx, x, y, w, h, r);
        }
        if (item.fill) shape ? ctx.fill(shape) : ctx.fill();
        if (item.stroke) {
          ctx.strokeStyle = item.stroke;
          ctx.lineWidth = item.sw || 1;
          if (item.dash) ctx.setLineDash(item.dash);
          shape ? ctx.stroke(shape) : ctx.stroke();
          if (item.dash) ctx.setLineDash([]);
        }
      }
    }
  }

  function pngPlan(scene, k) {
    const w = scene.w * k, h = scene.h * k;
    const tiled = w > 16384 || h > 16384 || w * h > 24000000;
    let error = '';
    if (Math.max(w, h) > 250000 || w * h > 200000000) {
      error = '这档超过单边 25 万或总计 2 亿像素。请改用 SVG，或选择较低倍数。';
    } else if (tiled && typeof CompressionStream === 'undefined') {
      error = '当前浏览器不支持超大 PNG 的分块编码。请改用 SVG 或更新浏览器。';
    }
    return { w, h, k, tiled, error };
  }

  // PNG 的每个数据块都需要长度、类型和 CRC。所有 IDAT 共用一个 zlib 流。
  function pngChunk(type, data, table) {
    const bytes = new Uint8Array(data.length + 12);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) bytes[4 + i] = type.charCodeAt(i);
    bytes.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < bytes.length - 4; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    view.setUint32(bytes.length - 4, crc ^ 0xffffffff);
    return bytes;
  }

  // 超长图绕开单个 Canvas 的边长和面积限制。小块按行拼入同一张 PNG，
  // 只保留当前条带和已压缩的数据；块边缘多画 4px 再裁掉，避免文字、虚线出现接缝。
  async function tiledPNG(scene, { w, h, k }, progress) {
    const table = Uint32Array.from({ length: 256 }, (_, i) => {
      let c = i;
      for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      return c;
    });
    const header = new Uint8Array(13);
    const dims = new DataView(header.buffer);
    dims.setUint32(0, w);
    dims.setUint32(4, h);
    header[8] = 8; header[9] = 2; // 8 位 RGB，不隔行
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header, table)];
    const tileW = Math.min(8192, w), pad = 4;
    const bandH = Math.min(512, Math.floor(2097152 / w), h);
    const cv = document.createElement('canvas');
    cv.width = tileW + pad * 2;
    cv.height = bandH + pad * 2;
    const ctx = cv.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) throw new Error('无法创建绘图画布');
    const stride = 1 + w * 3;
    let y = 0;
    const bands = new ReadableStream({
      async pull(controller) {
        const rows = Math.min(h - y, bandH);
        const raw = new Uint8Array(stride * rows); // 每行第一个字节为 0（无滤波）
        for (let x = 0; x < w; x += tileW) {
          const cols = Math.min(tileW, w - x);
          paintImage(ctx, scene, k, x - pad, y - pad);
          if (ctx.isContextLost && ctx.isContextLost()) throw new Error('图片绘制中断');
          const pixels = ctx.getImageData(pad, pad, cols, rows).data;
          let src = 0;
          for (let j = 0; j < rows; j++) {
            let dest = stride * j + 1 + x * 3;
            for (let col = 0; col < cols; col++, src += 4) {
              raw[dest++] = pixels[src];
              raw[dest++] = pixels[src + 1];
              raw[dest++] = pixels[src + 2];
            }
          }
        }
        y += rows;
        controller.enqueue(raw);
        if (y === h) controller.close();
        else {
          await new Promise(resolve => setTimeout(resolve, 0));
          progress(y / h);
        }
      }
    });
    try {
      await bands.pipeThrough(new CompressionStream('deflate')).pipeTo(new WritableStream({
        write(data) { parts.push(pngChunk('IDAT', data, table)); }
      }));
      parts.push(pngChunk('IEND', new Uint8Array(0), table));
      return new Blob(parts, { type: 'image/png' });
    } finally { cv.width = cv.height = 1; }
  }

  async function pngImage(scene, plan, progress) {
    if (plan.error) throw new Error(plan.error);
    if (plan.tiled) return tiledPNG(scene, plan, progress);
    const cv = document.createElement('canvas');
    cv.width = plan.w;
    cv.height = plan.h;
    try {
      const ctx = cv.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) throw new Error('无法创建绘图画布');
      paintImage(ctx, scene, plan.k, 0, 0);
      const blob = await new Promise(resolve => cv.toBlob(resolve, 'image/png'));
      if (blob && !(ctx.isContextLost && ctx.isContextLost())) return blob;
    } finally { cv.width = cv.height = 1; }
    if (typeof CompressionStream !== 'undefined') return tiledPNG(scene, plan, progress);
    throw new Error('浏览器无法生成该尺寸的 PNG');
  }

  // Capture computed badge styles in the original palette before applying the independent print palette.
  function exportScene(chapter) {
    const root=document.documentElement;
    const previous=root.dataset.theme;
    try { root.dataset.theme='dark'; return imageScene(chapter); }
    finally { root.dataset.theme=previous; }
  }
  function onPaper(scene,paper) {
    if(paper!=='white') return scene;
    const colors={card:'#f8fafc','#161d27':'#ffffff','#0f151d':'#ffffff','#27303c':'#c1ccda',
      '#2e3a4b':'#9baec4','#8091ab':'#526885','#bb9aeb':'#7344ab','rgba(255,255,255,0.06)':'#dae2ec'};
    const inks={'#eef3fa':'#14253c','#edbdd0':'#892342','#d3b5ff':'#663599','#8eacff':'#294e99','#78e6d4':'#075c43'};
    const typeInk={start:'#006447',scene:'#184f97',choice:'#804b00',condition:'#663599',ending:'#992349',note:'#475569'};
    for(const [name,ink] of Object.entries(typeInk)) inks[TYPES[name].color]=ink;
    return {...scene,white:true,layers:scene.layers.map(layer=>({...layer,items:layer.items.map(item=>item.customInk?item:({
      ...item,fill:item.kind==='text'?(inks[item.fill]||'#30445e'):(colors[item.fill]||item.fill),
      stroke:colors[item.stroke]||item.stroke
    }))}))};
  }

  function exportSelection() {
    if (S.sel.size) openImageExport({selection:true,name:'选中节点',nodeIds:[...S.sel]});
  }
  function openImageExport(chapter) {
    if ($('#image-export')) return;
    let scene;
    try { scene = exportScene(chapter); }
    catch (err) { toast('读取剧情图失败：' + err.message); return; }
    if (!scene) { toast('画布是空的，先加几个节点再导出'); return; }
    const scope=chapter?.selection?'导出选中节点':chapter?'导出章节':'导出整张剧情图';
    const ref = openModal({
      title: scope+(chapter&&!chapter.selection?' · '+chapter.name:'')+' · ' + scene.count + ' 个节点',
      body: '<div id="image-export">' +
        '<label class="palette-row">导出背景（SVG / PNG）<select id="image-paper"><option value="dark">深色网格</option><option value="white">纯白</option></select></label>' +
        '<section class="image-choice vector"><div><h4>SVG 矢量图 <span>推荐长图</span></h4>' +
        '<p>用浏览器打开，放大看文字和连线依然清晰。</p></div>' +
        '<button class="btn primary" id="save-svg">导出 SVG</button></section>' +
        '<section class="image-choice"><div><h4>PNG 高清图片</h4>' +
        '<p>适合分享或插入文档。倍数越高，文字越清晰，文件也越大。</p></div>' +
        '<button class="btn accent" id="save-png">导出 PNG</button>' +
        '<fieldset class="image-scales" aria-label="PNG 分辨率">' +
        [1, 2, 3, 4].map(k => `<label><input type="radio" name="png-scale" value="${k}"${k === 3 ? ' checked' : ''}><span>${k}×</span></label>`).join('') +
        '</fieldset><output class="image-size" aria-live="polite"></output></section>' +
        '<div class="image-status" role="status"></div></div>',
      footer: '<span class="image-dir"></span><div class="grow"></div><button class="btn" data-close>取消</button>'
    });
    const box = ref.modal;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', scope);
    const svg = $('#save-svg', box), png = $('#save-png', box);
    const paper=$('#image-paper',box);
    paper.value=imagePaper;
    paper.onchange=()=>{imagePaper=paper.value;rememberAppearance('bs.paper',imagePaper);};
    const scales = $('.image-scales', box), size = $('.image-size', box);
    const status = $('.image-status', box), dir = $('.image-dir', box);
    dir.textContent = dir.title = '保存到：' + Store.exportLabel();
    let plan;
    function refresh() {
      plan = pngPlan(scene, Number($('input:checked', scales).value));
      const notice = plan.error || (plan.tiled ? '分块绘制，保存为一张图' : '整图，不受画布缩放影响');
      size.textContent = `${plan.w} × ${plan.h} 像素 · ${notice}`;
      size.classList.toggle('warn', !!plan.error);
      png.disabled = !!plan.error;
    }
    scales.addEventListener('change', refresh);
    refresh();
    async function save(vector) {
      if (svg.disabled || (!vector && plan.error)) return;
      const format = vector ? 'SVG' : 'PNG';
      const name = scene.name + '.' + format.toLowerCase();
      paper.disabled = svg.disabled = png.disabled = scales.disabled = true;
      const progress = ratio => {
        if (!box.isConnected) throw new Error('已取消');
        status.textContent = `正在绘制 ${format}…` + (ratio ? ' ' + Math.floor(ratio * 100) + '%' : '');
      };
      try {
        progress(0);
        await new Promise(resolve => setTimeout(resolve, 15));
        if (!box.isConnected) return;
        const output=onPaper(scene,paper.value);
        const blob = vector ? svgImage(output) : await pngImage(output, plan, progress);
        if (!box.isConnected) return;
        ref.close();
        let saved;
        try { saved = await Store.saveFile(name, { blob }); }
        catch (_) { /* 文件夹权限失效时仍可直接下载 */ }
        const label = vector ? 'SVG 矢量图' : `PNG（${plan.w} × ${plan.h}）`;
        if (saved && saved.path) toast('已保存 ' + label + ' 到 ' + saved.path);
        else { downloadBlob(blob, name); toast('已开始下载 ' + label); }
      } catch (err) {
        if (!box.isConnected) { toast('保存失败：' + err.message); return; }
        status.textContent = '导出失败：' + err.message + (vector ? '' : '。可改用 SVG 或降低倍数。');
        paper.disabled = svg.disabled = scales.disabled = false;
        refresh();
      }
    }
    svg.addEventListener('click', () => save(true));
    png.addEventListener('click', () => save(false));
    svg.focus();
  }

  /* ============================ 文件：新建 / 示例 / 导入 / 导出 ============================ */

  function setDoc(doc, opts) {
    $('#empty-project').hidden=true;
    closeNodeSearch(); closeContextMenu();
    loadChapterView();
    if (activeDrag) activeDrag.cancel();
    opts = opts || {};
    S.doc = normalizeDoc(doc);
    S.sel = new Set();
    S.selEdgeId = null;
    render();
    initHistory();
    if (opts.fit !== false) fitView();
    updateProjectLabel();
    if (!opts.fromCloud) autosave();
    if (opts.notice) toast(opts.notice);
  }

  /* 重名就自动加序号，免得列表里一堆「未命名剧本」分不清 */
  function uniqueTitle(base) {
    const used = {};
    PROJ.list.forEach(function (p) { if (p && p.title) used[p.title] = true; });
    if (!used[base]) return base;
    let i = 2;
    while (used[base + ' ' + i]) i++;
    return base + ' ' + i;
  }

  /* 新建 / 载入示例 = 开一个新项目，不动当前项目 */
  function newDocument() {
    const d = blankDoc();
    d.title = uniqueTitle(d.title || '未命名剧本');
    createProject(d, '已新建「' + d.title + '」');
  }

  function loadDemo() {
    const d = demoDoc();
    d.title = uniqueTitle(d.title || '示例剧本');
    createProject(d, '已载入「' + d.title + '」');
  }

  function safeFileName(s) {
    return (s || '剧情分支').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
  }

  function blobToBase64(blob) {
    return new Promise(function (res, rej) {
      const fr = new FileReader();
      fr.onload = function () {
        const s = String(fr.result || '');
        res(s.slice(s.indexOf(',') + 1));
      };
      fr.onerror = function () { rej(fr.error || new Error('读不出图片数据')); };
      fr.readAsDataURL(blob);
    });
  }

  async function downloadBlob(blob, name) {
    if (Store.backend === 'host') await HOST.call('setDownloadFolder',{id:PROJ.id,folder:folderName(S.doc.title)}).catch(()=>{});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  async function exportJSON() {
    const text = JSON.stringify(projectFile(S.doc, PROJ.id), null, 2);
    const name = safeFileName(S.doc.title) + '.json';
    try {
      const r = await Store.saveFile(name, { text: text });
      if (r && r.path) {
        toast('已保存到 ' + r.path);
        return;
      }
    } catch (err) {
      toast('存到文件夹失败，改用浏览器下载：' + (err && err.message ? err.message : ''));
    }
    downloadBlob(new Blob([text], { type: 'application/json;charset=utf-8' }), name);
    toast('已导出 ' + name);
  }

  function importJSON(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      let doc = null;
      try {
        doc = normalizeDoc(JSON.parse(String(reader.result)));
      } catch (err) {
        toast('导入失败：' + (err && err.message ? err.message : '文件格式不对'));
        return;
      }
      createProject(doc, '已导入「' + (doc.title || '未命名剧本') + '」');
    };
    reader.onerror = function () { toast('读取文件失败'); };
    reader.readAsText(file, 'utf-8');
  }

  /* ============================ 键盘 ============================ */

  function isTyping() {
    const a = document.activeElement;
    if (!a) return false;
    const tag = a.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || a.isContentEditable;
  }

  function onKeyDown(e) {
    if(!PROJ.id && e.key!=='Escape') {
      if((e.ctrlKey||e.metaKey) && !isTyping() && /^[fvzady0=\-]$/i.test(e.key)) { e.preventDefault(); toast('请新建项目'); }
      return;
    }
    if (updateBusy) { e.preventDefault(); return; }
    if ($('#image-export') && e.key !== 'Escape') return;
    if (activeDrag) {
      if (e.key === 'Escape') { e.preventDefault(); activeDrag.cancel(); }
      return;
    }
    if (e.code === 'Space' && !isTyping()) {
      S.spaceDown = true;
      el.canvas.style.cursor = 'grab';
    }

    if (e.key === 'Escape') {
      closeContextMenu();
      const backs = $$('.modal-backdrop');
      if (backs.length) {
        const top=backs[backs.length-1], close=top.querySelector('.modal-x');
        if(close) close.click(); else top.remove();
        return;
      }
      if (e.target.id === 'vm-search' || e.target.matches?.('.vm-note')) {
        if (e.isComposing) return;
        e.preventDefault();
        if (e.target.id === 'vm-search' && vm.query) { e.target.value = ''; filterVariables(''); }
        else e.target.blur();
        return;
      }
      if (searchState.ref) { e.preventDefault(); closeNodeSearch(); return; }
      if (vm.tracking) { e.preventDefault(); trackVariable(''); return; }
      clearSelection();
      return;
    }

    if ($('.dav-pane,.dav-delete,.vm-impact,.vm-form')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openNodeSearch();
      return;
    }

    if (isTyping()) return;

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); return; }
    if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelected(); return; }
    if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteNodes(viewportCenterWorld()); return; }
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      S.sel = new Set(visibleGraph.nodes.filter(n=>!n.proxyBox).map(n=>n.id));
      S.selEdgeId = null;
      renderNodes(); renderEdges(); renderInspector();
      return;
    }
    if (mod && (e.key === '0' || e.key === ')' || e.key === '=')) {
      e.preventDefault();
      if (e.key === '=' || e.key === ')') zoomCenter(1.2); else fitView();
      return;
    }
    if (mod && (e.key === '-' || e.key === '_')) { e.preventDefault(); zoomCenter(1 / 1.2); return; }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelected();
      return;
    }
    if (e.key === 'Enter' && S.sel.size === 1 && !S.selEdgeId) {
      focusNodeTitle();
    }
  }

  function onKeyUp(e) {
    if (e.code === 'Space') {
      S.spaceDown = false;
      el.canvas.style.cursor = '';
    }
  }

  /* ============================ 初始化 ============================ */

  function cacheEls() {
    el.canvas = $('#canvas');
    el.world = $('#world');
    el.nodes = $('#nodes');
    el.edges = $('#edges');
    el.edgeLayer = $('#edge-layer');
    el.tempEdge = $('#temp-edge');
    el.inspector = $('#inspector');
    el.modalRoot = $('#modal-root');
    el.fileInput = $('#file-input');
    el.zoomLabel = $('#zoom-label');
    el.statNodes = $('#stat-nodes');
    el.statEdges = $('#stat-edges');
    el.statSave = $('#stat-save');
    el.statHint = $('#stat-hint');
    el.btnUndo = $('#btn-undo');
    el.btnRedo = $('#btn-redo');
    el.btnAuto = $('#btn-auto');
    el.layoutMode = $('#layout-mode');
    el.btnPreview = $('#btn-preview');
    el.btnCheck = $('#btn-check');
    el.btnExport = $('#btn-export');
    el.btnExportPng = $('#btn-export-png');
    el.btnHelp = $('#btn-help');
    el.btnProjects = $('#btn-projects');
    el.projName = $('#proj-name');
    el.hint = $('#canvas-hint');
  }

  function bindEvents() {
    bindChapters(); bindMap();
    const legend = $('#vm-legend');
    for (const type of ['pointerdown','dblclick','contextmenu']) legend.addEventListener(type, e => e.stopPropagation());
    legend.onclick = e => {
      if (e.target.closest('[data-clear-refs]')) trackVariable('');
      else if (e.target.closest('[data-show-refs]')) showReferencePanel();
    };
    $('#empty-new').onclick=newDocument;
    $('#trash-settings').onclick=retentionDialog;
    const theme=$('#theme-mode');
    theme.value=appearance;
    theme.onchange=()=>{appearance=theme.value;applyAppearance();rememberAppearance('bs.theme',appearance);};
    $('#empty-open').onclick=()=>openProjects();
    $('#panel-toggle').onclick=function(){
      el.inspector.hidden=!el.inspector.hidden;
      this.title=el.inspector.hidden?'展开右侧面板':'隐藏右侧面板';
      this.textContent=el.inspector.hidden?'‹':'›';
      this.setAttribute('aria-expanded',String(!el.inspector.hidden));
      scheduleEdges();
    };
    $('#empty-import').onclick=()=>el.fileInput.click();
    for(const type of ['mousedown','click','keydown','change','input']) {
      $('.topbar').addEventListener(type,e=>{
        if(PROJ.id || !e.target.closest('.tools,.zoomgroup') || e.target.closest('#btn-projects')) return;
        if(type==='keydown' && ['Tab','Escape'].includes(e.key)) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if(e.target.matches('select')) e.target.selectedIndex=0;
        toast('请新建项目');
      },true);
    }
    el.canvas.addEventListener('pointerdown', onPointerDown);
    el.nodes.addEventListener('click', e => {
      const toggle = e.target.closest('.seq-toggle');
      if (!toggle || S.spaceDown || activeDrag) return;
      const n = nodeById(toggle.closest('.node').dataset.id);
      if (!isSequence(n)) return;
      commitNow();
      n.sequence.expanded = !n.sequence.expanded;
      renderNodes(); renderEdges(); commitNow();
      if (!e.detail) nodeEl(n.id).querySelector('.seq-toggle').focus({preventScroll:true});
    });
    el.nodes.addEventListener('pointerover', e => {
      const cell = e.target.closest('[data-round]');
      if (cell) highlightRound(cell.closest('table'), cell.dataset.round);
    });
    el.nodes.addEventListener('pointerout', e => {
      const cell = e.target.closest('[data-round]');
      if (!cell) return;
      const table = cell.closest('table');
      const next = e.relatedTarget?.closest?.('[data-round]');
      if (!next || !table.contains(next)) highlightRound(table, null);
    });

    el.canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      zoomAt(e.clientX, e.clientY, factor);
    }, { passive: false });

    el.canvas.addEventListener('dblclick', function (e) {
      const summary = e.target.closest('.chapter-proxy');
      if (summary) return toggleChapter(summary.dataset.chapter);
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest('.seq-toggle')) return;
      const nodeElm = e.target.closest ? e.target.closest('.node') : null;
      if (nodeElm) {
        selectNode(nodeElm.getAttribute('data-id'), false);
        focusNodeTitle();
        return;
      }
      const p = screenToWorld(e.clientX, e.clientY);
      addNodeAt('scene', p.x - NODE_W / 2, p.y - 30);
    });

    el.canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      const proxy=e.target.closest('.chapter-proxy');
      if (proxy) return editChapter(chapterById(proxy.dataset.chapter));
      const card=e.target.closest('.node');
      if (card && !S.sel.has(card.dataset.id)) selectNode(card.dataset.id,false);
      openContextMenu(e, screenToWorld(e.clientX, e.clientY));
    });

    document.addEventListener('pointerdown', function (e) {
      if (ctxMenu && !e.target.closest('.ctx-menu')) closeContextMenu();
    }, true);

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);

    el.inspector.addEventListener('pointerdown', dragVariable);
    el.inspector.addEventListener('keydown', moveVariableByKey);
    el.inspector.addEventListener('focusout', e => {
      const t = e.target;
      if (!t.matches('.vm-note') || t.value.trim()) return;
      const add = t.closest('.var-body')?.querySelector('[data-act="add-note"]');
      if (add) { add.hidden = false; t.remove(); }
    });
    el.inspector.addEventListener('input', onInspectorInput);
    el.inspector.addEventListener('change', onInspectorChange);
    el.inspector.addEventListener('click', onInspectorClick);

    el.btnUndo.addEventListener('click', undo);
    el.btnRedo.addEventListener('click', redo);
    $('#direction').onchange = function () {
      if (commitTimer) commitNow();
      S.doc.vertical = this.value === 'down';
      render();
      if (S.doc.nodes.some(n=>!n.fixed)) autoLayout();
      else commitNow();
    };
    $('#connector').onchange = function () {
      if (commitTimer) commitNow();
      S.doc.elbow = this.value === 'elbow'; renderEdges(); commitNow();
    };
    el.layoutMode.onchange = function () {
      if (commitTimer) commitNow();
      S.doc.layoutMode = this.value === 'tree' ? 'tree' : 'smart';
      commitNow();
    };
    el.btnAuto.addEventListener('click', function () { autoLayout(); });
    el.btnPreview.addEventListener('click', openPreview);
    el.btnCheck.addEventListener('click', openCheck);
    el.btnExport.addEventListener('click', exportJSON);
    el.btnExportPng.addEventListener('click', ()=>openImageExport());
    el.btnHelp.addEventListener('click', openHelp);
    if (el.btnProjects) {
      el.btnProjects.addEventListener('click', function () { openProjects(); });
    }

    el.fileInput.addEventListener('change', function () {
      const f = el.fileInput.files && el.fileInput.files[0];
      importJSON(f);
      el.fileInput.value = '';
    });

    $('#btn-zoom-in').addEventListener('click', function () { zoomCenter(1.2); });
    $('#btn-fit').addEventListener('click',fitView);
    $('#btn-zoom-out').addEventListener('click', function () { zoomCenter(1 / 1.2); });

    $('#add-tools').addEventListener('click', function (e) {
      const b = e.target.closest('[data-add]');
      if (!b) return;
      addNodeCentered(b.getAttribute('data-add'));
    });

    window.addEventListener('resize', function () {
      if (activeDrag) activeDrag.refresh();
      scheduleEdges();
    });

    window.addEventListener('beforeunload', function () {
      if(!PROJ.id || PROJ.busy) return;
      try { localStorage.setItem(STORE_KEY, snapshot()); } catch (err) { /* 兜底备份 */ }
      if (PROJ.id) {
        try { Store.write(PROJ.id, S.doc); } catch (err) { /* 已经关了 */ }
      }
    });
  }

  async function boot() {
    cacheEls();
    bindEvents();
    bindNavMenus();

    try {
      await Store.init();
    } catch (e) {
      Store.backend = 'local';
      if (window.__bs) window.__bs.hostError = 'init: ' + String((e && e.message) || e);
      console.error('Store.init 失败', e);
    }

    let doc = null, first=false;
    try {
      setInterval(()=>{if(!PROJ.busy) cleanExpired();},3600000);
      await cleanExpired();
      await refreshProjects();
      first=!PROJ.list.length && !PROJ.trash.length && !await Store.hasHistory();
      if (PROJ.list.length) {
        let last = null;
        try { last = await IDB.get('lastProject'); } catch (e) { last = null; }
        let pick = PROJ.list[0];
        for (let i = 0; i < PROJ.list.length; i++) {
          if (PROJ.list[i].id === last) { pick = PROJ.list[i]; break; }
        }
        PROJ.id = pick.id;
        doc = await Store.read(pick.id);
      }
    } catch (e) {
      doc = null;
    }

    if (!doc && !first) {
      emptyProject(); S.initialized=true; showCompletedUpdate(); latestRelease(); return;
    }
    if (!doc) {
      /* 首次启动才迁移示例 */
      doc = takeLegacyDoc();
      PROJ.id = newProjectId();
      S.doc = doc;
      try {
        await Store.write(PROJ.id, doc);
        await rememberProject();
        await refreshProjects();
      } catch (e) { /* 写不进去也先让人用 */ }
    } else {
      S.doc = doc;
    }

    $('#empty-project').hidden=true;
    loadChapterView();
    render();
    initHistory();
    applyView();
    updateProjectLabel();

    requestAnimationFrame(function () {
      fitView();
      updateProjectLabel();
      if (el.statSave) el.statSave.textContent = '已打开「' + (S.doc.title || '未命名剧本') + '」';
    });
    S.initialized = true;
    showCompletedUpdate();
    latestRelease();
  }

  function startApp() {
    /* 排查用：把存储后端和上次的失败原因挂到 window 上 */
  window.__bs = { backend: 'local', hostError: null };
    boot().then(function () {
      window.__bs.backend = Store.backend;
      window.__bs.hostError = Store.hostError || null;
      window.__bs.info = Store.info || null;
      Cloud.start();
    }).catch(function (err) {
      window.__bs.hostError = 'boot: ' + String((err && err.message) || err);
      console.error(err);
      try {
        S.doc = demoDoc();
        render();
        initHistory();
        applyView();
        fitView();
        updateProjectLabel();
      } catch (e) { /* 真的没救了 */ }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startApp);
  } else {
    startApp();
  }

  /* __CHUNK_MARK__ */

})();
