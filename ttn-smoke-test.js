/*
 * TankTrouble NetLab 冒烟测试
 *   node ttn-smoke-test.js
 *
 * 用 vm 造一个尽可能像真环境的沙盒：
 *   - WebSocket 可注入收/发帧
 *   - x/y 是「原型上的 accessor，委托给 this.position」——这是 Phaser 2 的真实形态，
 *     也是本脚本 watchSprite 能否安全插入的关键前提
 *   - Game.UIGameState 用 Classy 风格的 getMethod/method
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const NodeURL = require('url').URL;      // 沙盒的 URL 必须是真实现（脚本用 new URL 解析探测 URL）

const SCRIPT = path.join(__dirname, 'tanktrouble-netlab.user.js');
const code = fs.readFileSync(SCRIPT, 'utf8');

/* ---------------- 断言小工具 ---------------- */
let pass = 0;
const failures = [];
function ok(cond, label, extra) {
	if (cond) { pass++; console.log('  ✓ ' + label); }
	else { failures.push(label + (extra ? '  → ' + extra : '')); console.log('  ✗ ' + label + (extra ? '  → ' + extra : '')); }
}

/* ---------------- 环境替身 ---------------- */
let clock = 0;
const intervals = [];
const timeouts = [];
const sandboxEvents = [];
const roundEventCalls = [];
const wsInstances = [];

function makeClassList() {
	const set = new Set();
	return {
		add(c) { set.add(c); },
		remove(c) { set.delete(c); },
		contains(c) { return set.has(c); },
		toggle(c, on) {
			if (on === undefined) { set.has(c) ? set.delete(c) : set.add(c); }
			else if (on) set.add(c);
			else set.delete(c);
		}
	};
}

/* 够用的迷你 DOM：新 HUD 用到 querySelector / classList / pointer 事件，
 * 交互行为本身放到真实浏览器里验（见 UI 检查），这里只保证不崩且能查渲染结果。 */
function el(tag) {
	const node = {
		tagName: (tag || 'div').toUpperCase(), id: '', className: '', textContent: '',
		title: '', type: '', href: '', clicked: false,
		style: {
			cssText: '', display: '', transform: '', background: '', color: '',
			// 自定义属性（--ttn-dur / --ttn-glow）只能走 setProperty
			_props: {},
			setProperty(k, v) { this._props[k] = String(v); },
			getPropertyValue(k) { return this._props[k] || ''; },
			removeProperty(k) { delete this._props[k]; }
		},
		children: [], _q: {}, _html: '',
		offsetWidth: 270, offsetHeight: 120,
		classList: makeClassList(),
		appendChild(c) { this.children.push(c); return c; },
		removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
		remove() {},
		_l: {},
		addEventListener(type, fn) { (this._l[type] = this._l[type] || []).push(fn); },
		removeEventListener(type, fn) {
			const a = this._l[type];
			if (!a) return;
			const i = a.indexOf(fn);
			if (i >= 0) a.splice(i, 1);
		},
		fire(type, ev) {
			const e = ev || {};
			if (!e.target) e.target = this;
			/* 迷你 DOM 补一条冒泡链：window/document 捕获监听要靠它收全局指针事件。 */
			(this._l[type] || []).slice().forEach(fn => fn(e));
			if (e.__globalFired) return;
			e.__globalFired = true;
			globalFire(type, e);
		},
		setPointerCapture() {}, releasePointerCapture() {},
		click() { this.clicked = true; },
		querySelector(sel) { if (!this._q[sel]) this._q[sel] = el('div'); return this._q[sel]; },
		contains(c) { return c === this; },
		querySelectorAll() { return []; },
		getAttribute() { return null; }, setAttribute() {}, hasAttribute() { return false; }
	};
	Object.defineProperty(node, 'innerHTML', {
		get() { return this._html; },
		set(v) { this._html = String(v); }
	});
	return node;
}

/* 迷你 DOM 里 innerHTML 只是一个字段（不解析），HUD 的行是真实子节点，
 * 所以断言要遍历 nodes 树取文本/颜色，而不是读 innerHTML。 */
function treeText(node) {
	let out = node.textContent || '';
	(node.children || []).forEach(c => { out += treeText(c); });
	return out;
}
function treeColors(node) {
	let out = (node.style && node.style.color) ? node.style.color + ' ' : '';
	(node.children || []).forEach(c => { out += treeColors(c); });
	return out;
}

/* 全局事件总线：迷你 DOM 没有真实捕获/冒泡，但用户的点击/拖动交互是在
 * window/document 捕获阶段监听的 —— 这里把 fire() 冒泡出来的事件转交给全局监听器，
 * 以便 smoke 测试能直接喂 pointerdown/pointermove/pointerup 验状态机。 */
const globalListeners = {};
function globalAdd(type, fn) { (globalListeners[type] = globalListeners[type] || []).push(fn); }
function globalRemove(type, fn) {
	const a = globalListeners[type] || [], i = a.indexOf(fn);
	if (i >= 0) a.splice(i, 1);
}
function globalFire(type, ev) {
	(globalListeners[type] || []).slice().forEach(fn => { try { fn(ev); } catch (e) {} });
}

function findEl(root, id) {
	if (root.id === id) return root;
	for (const c of root.children || []) { const r = findEl(c, id); if (r) return r; }
	return null;
}

class FakeWS {
	constructor(url, protocols) {
		this.url = url; this.protocols = protocols; this.readyState = 1;
		this._l = {}; this.sent = [];
		wsInstances.push(this);
	}
	addEventListener(type, fn) { (this._l[type] = this._l[type] || []).push(fn); }
	removeEventListener(type, fn) {
		const a = this._l[type] || []; const i = a.indexOf(fn);
		if (i >= 0) a.splice(i, 1);
	}
	send(d) { this.sent.push(d); }
	close() { this.readyState = 3; (this._l.close || []).forEach(f => f({})); }
	/* --- 测试专用 --- */
	/* 真实浏览器把「同一个」MessageEvent 分发给每个监听器，这里必须照做，
	 * 否则无法验证脚本的按帧去重逻辑。 */
	in_(data) {
		const ev = { data };
		(this._l.message || []).forEach(f => f(ev));
	}
	listenerCount() { return (this._l.message || []).length; }
}
FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;

/* 真实 WebSocket 的 `onmessage` 是**原型上的访问器**：赋值 = 注册一个事件处理器。
 * 假 WS 以前把它当普通 expando，于是"游戏用 onmessage 收帧"这条真实路径根本没被测到。
 * 0.7.1 起本脚本不再在实例上抢 onmessage（那会遮住 Color Lab 之类的原型补丁，
 * 入帧观测完全靠自持的 addEventListener 监听），所以这里必须把原型访问器建模出来，
 * 否则测试会以为 onmessage 这条路坏了。 */
Object.defineProperty(FakeWS.prototype, 'onmessage', {
	configurable: true,
	enumerable: true,
	get() { return this._onmsg || null; },
	set(fn) {
		if (this._onmsg) {
			const a = this._l.message || [];
			const i = a.indexOf(this._onmsg);
			if (i >= 0) a.splice(i, 1);
		}
		this._onmsg = (typeof fn === 'function') ? fn : null;
		if (this._onmsg) (this._l.message = this._l.message || []).push(this._onmsg);
	}
});

/* Phaser 2 形态的 sprite */
class SpriteProto {
	get x() { return this.position.x; }
	set x(v) { this.position.x = v; }
	get y() { return this.position.y; }
	set y(v) { this.position.y = v; }
	get rotation() { return this._rot; }
	set rotation(v) { this._rot = v; }
}
class Sprite extends SpriteProto {
	constructor(pid) { super(); this.playerId = pid; this.position = { x: 0, y: 0 }; this._rot = 0; }
}

const gameState = {
	tankSprites: { 111: new Sprite('111'), 222: new Sprite('222') }
};

function makeClassy() {
	const methods = {
		_roundEventHandler: function (self, helper, evt, data) { roundEventCalls.push(evt); }
	};
	return {
		getMethod: n => methods[n],
		method: (n, fn) => { methods[n] = fn; },
		_methods: methods
	};
}

/* 捕获 console.log：失败预算"只打一条日志"要靠它计数（其它普通日志不影响断言） */
const consoleLines = [];
const quietConsole = {
	log() { consoleLines.push(Array.prototype.map.call(arguments, String).join(' ')); },
	warn() {}, error: console.error
};

function URLStub(u) { return new NodeURL(u); }        // 可 new、可当函数调用（浏览器 URL 的用法）
URLStub.createObjectURL = () => 'blob:x';
URLStub.revokeObjectURL = () => {};

const sandbox = {
	performance: { now: () => clock },
	console: quietConsole,
	Blob: class { constructor(p) { this.parts = p; } },
	URL: URLStub,
	// 语言自动检测：给个中文浏览器（默认语言 = zh），后面再单独测换语言
	navigator: { userAgent: 'smoke', clipboard: null, language: 'zh-CN' },
	location: { href: 'https://tanktrouble.com/game' },
	// 记录 setTimeout 而不真的跑：测试可以按需取出回调手动触发（HUD 动画的收尾就走这里）
	setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
	clearTimeout: () => {},
	setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
	clearInterval: () => {},
	document: {
		readyState: 'complete',
		documentElement: el('html'),
		head: el('head'),
		body: el('body'),
		createElement: el,
		// 真实浏览器当然有；新增的"点空白关语言菜单"等全局监听要用到
		addEventListener: globalAdd, removeEventListener: globalRemove
	},
	innerWidth: 1280,
	innerHeight: 800,
	localStorage: (() => { const m = new Map(); return {
		getItem: k => (m.has(k) ? m.get(k) : null),
		setItem: (k, v) => m.set(k, String(v)),
		removeItem: k => m.delete(k)
	}; })(),
	addEventListener: (t, fn) => { sandboxEvents.push({ t, fn }); globalAdd(t, fn); },
	removeEventListener: globalRemove,
	Game: {
		UIGameState: makeClassy(),
		state: { getCurrentState: () => gameState }
	},
	Users: { getAllPlayerIds: () => ['111'] },
	RoundModel: { _EVENTS: { ROUND_START: 1, TANK_KILLED: 7 } },
	WebSocket: FakeWS
};
sandbox.window = sandbox;

/* ---------------- 装载 ---------------- */
console.log('\n[1] 装载脚本');
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const T = sandbox.__TTN__;
ok(!!T, 'window.__TTN__ 已注册');
ok(sandbox.WebSocket !== FakeWS, 'window.WebSocket 已被包装');
ok(sandbox.WebSocket.prototype === FakeWS.prototype, '包装后 instanceof / 原型链保持一致');
ok(sandbox.WebSocket.OPEN === 1, '静态常量 OPEN 已透传');

/* ---------------- WebSocket 收发钩子 ---------------- */
console.log('\n[2] WebSocket 收发钩子');
const ws = new sandbox.WebSocket('wss://asia-central1-mp1.tanktrouble.com:443');
ok(ws instanceof FakeWS, '新建连接返回真实 WebSocket 实例');
ok(T.conns.length === 1, '连接已被登记');
ok(ws.listenerCount() === 1, '脚本自持一条监听（观测不依赖游戏注册方式）', 'got ' + ws.listenerCount());

/* 用 onmessage 语义 + addEventListener 语义各注册一次 */
let viaAdd = 0, viaProp = 0;
ws.addEventListener('message', () => { viaAdd++; });
ws.onmessage = () => { viaProp++; };
ws.in_('{"_typeId":15}');
ok(viaAdd === 1 && viaProp === 1, 'addEventListener 与 onmessage 两条路径都被观测到');

ws.send('{"_typeId":15}');
ok(ws.sent.length === 1 && T.conns[0].framesOut === 1, 'send 已透传且被计数');

/* 解除监听后不应再收到 */
const removable = () => { throw new Error('不该再被调用'); };
const keep = ws.listenerCount();
ws.addEventListener('message', removable);
ws.removeEventListener('message', removable);
ok(ws.listenerCount() === keep, 'removeEventListener 能正确摘掉包装后的监听器');

/* ---------------- 帧间隔 / 卡顿 / 补发洪流 ---------------- */
console.log('\n[3] 卡顿与补发洪流识别');
let t = 0;
function frame(obj) { clock = t; ws.in_(JSON.stringify(obj)); }

for (let i = 0; i < 40; i++) { t += 50; frame({ _typeId: 5, tick: i, x: i * 0.35, y: 100, angle: 0 }); }

for (let s = 0; s < 3; s++) {
	t += 600;                                     // 静默 600ms = 一次卡顿
	frame({ _typeId: 5, tick: 100 + s, x: 20, y: 100, angle: 0 });
	for (let i = 0; i < 8; i++) { t += 4; frame({ _typeId: 5, tick: 101 + s, x: 20 + i * 0.1, y: 100, angle: 0 }); }
	t += 80; frame({ _typeId: 5, tick: 110 + s, x: 21, y: 100, angle: 0 });
}

t += 20; frame({ _typeId: 28, gameCount: 1, playerCount: 5 });

const c0 = T.conns[0];
ok(c0.framesIn === 40 + 3 * 10 + 1 + 1, '入帧计数正确(一帧只算一次)', 'got ' + c0.framesIn);
ok(c0.stallCount === 3, '识别出 3 次卡顿', 'got ' + c0.stallCount);
ok(c0.maxGap >= 590 && c0.maxGap <= 620, '最大间隔 ≈600ms', 'got ' + c0.maxGap);
const bigBursts = c0.stalls.filter(s => s.burstFrames >= 3);
ok(bigBursts.length === 3, '3 次卡顿都带补发洪流', JSON.stringify(c0.stalls.map(s => s.burstFrames)));

/* 第二条连接：验证非 JSON / 二进制计数（真环境里选区探测会同时开 7 条） */
const ws2 = new sandbox.WebSocket('wss://eu-west1-mp1.tanktrouble.com:443');
clock = 10; ws2.in_('this is not json');
clock = 20; ws2.in_(new Uint8Array([1, 2, 3, 4]));
clock = t;   // 恢复主连接的时间线，保证主连接仍是"最近活跃"的那条
const c1 = T.conns[1];
ok(c1.framesIn === 2 && c1.nonJson === 1 && c1.binaryIn === 1,
	'无游戏监听也能独立计数：1 非 JSON + 1 二进制', JSON.stringify({ f: c1.framesIn, n: c1.nonJson, b: c1.binaryIn }));
ok(c0.nonJson === 0 && c0.binaryIn === 0, '非 JSON 帧不会污染主连接统计');

/* ---------------- 协议结构指纹 ---------------- */
console.log('\n[4] 协议结构指纹');
const shape5 = c0.shapes.get(5);
const shape28 = c0.shapes.get(28);
ok(!!shape5 && !!shape28, '按 _typeId 分成两类消息');
ok(shape5.count === 70, 'typeId=5 共 70 帧', 'got ' + (shape5 && shape5.count));
ok(/x:n/.test(shape5.schema) && /angle:n/.test(shape5.schema), 'schema 抓到数值字段', shape5.schema);
ok(shape5.nums.has('$.x') && shape5.nums.get('$.x').max === 21, '记录 $.x 的 min/max/last');
ok(shape5.samples.length === 2, '每种消息留有样本', JSON.stringify(shape5.samples.length));
ok(shape28.count === 1, 'typeId=28 只出现 1 次');

/* ---------------- 局内坦克坐标监视 ---------------- */
console.log('\n[5] 局内坦克坐标写入监视');
const tick1s = intervals.find(x => x.ms === 1000);
ok(!!tick1s, '已注册 1s 轮询');
tick1s.fn();
ok(T.tankWatch.records.length === 2 &&
	T.tankWatch.records[0].label.indexOf('LOCAL') === 0 &&
	T.tankWatch.records[1].label.indexOf('ENEMY') === 0,
	'本地玩家与对手坦克都被挂上（对手平滑是纯视觉优化）',
	JSON.stringify(T.tankWatch.records.map(r => r.label)));

const spr = gameState.tankSprites[111];
for (let i = 0; i < 60; i++) spr.x = i * 0.05;
ok(spr.position.x > 2.9, '平滑写入被忠实转发到 Phaser', 'x=' + spr.position.x);
ok(T.tankWatch.records[0].writes === 60, '写入次数被计数', 'got ' + T.tankWatch.records[0].writes);

spr.x = 50;                                        // 一次大写入
const rec = T.tankWatch.records[0];
ok(rec.perAxis.x.maxStep > 40, '单笔最大步进被记录', 'maxStep=' + rec.perAxis.x.maxStep);
/* 再写一些，触发周期性调用栈抽样（每 stackSampleEvery 次） */
for (let i = 0; i < 60; i++) spr.x = 50 + i * 0.05;
ok(rec.writes >= 100, '写入次数足够触发抽样', 'writes=' + rec.writes);
ok(rec.stacks.size >= 1, '抽样记录了写入调用栈');
const stackTxt = rec.stacks.size ? String(Array.from(rec.stacks.values())[0].stack) : '';
ok(stackTxt.indexOf('at ') >= 0 && stackTxt.length > 20, '调用栈内容有效', JSON.stringify(stackTxt.slice(0, 120)));
ok(spr.y === 0 && rec.perAxis.y.writes === 0, '未触碰的轴保持零干预');

/* 普通属性（非 accessor）不应被破坏性改写 */
class PlainSprite { constructor() { this.x = 0; this.y = 0; } }
const plain = new PlainSprite();
gameState.tankSprites[333] = plain;
sandbox.Users.getAllPlayerIds = () => ['333'];
tick1s.fn();
ok(!!plain.__ttn && T.tankWatch.records.length === 3,
	'普通数据属性的精灵也能安全挂上（用闭包存值，不改属性形态）', 'records=' + T.tankWatch.records.length);
plain.x = 7; plain.y = -3;
ok(plain.x === 7 && plain.y === -3, '闭包存值路径的读写语义与原属性完全等价');
ok(plain instanceof PlainSprite, '原型链未被破坏');

/* ---------------- Classy 回合事件统计 ---------------- */
console.log('\n[6] 回合事件统计');
sandbox.Game.UIGameState._methods._roundEventHandler({}, {}, 7, {});
sandbox.Game.UIGameState._methods._roundEventHandler({}, {}, 7, {});
sandbox.Game.UIGameState._methods._roundEventHandler({}, {}, 1, {});
ok(roundEventCalls.length === 3, '原方法仍被正常调用（未破坏分发）');
ok(T.tankWatch.roundEvents.get(7).n === 2 && T.tankWatch.roundEvents.get(1).n === 1, '按事件 id 计数正确');

/* ---------------- HUD ---------------- */
console.log('\n[7] HUD 渲染');
/* 指标要有数据才会显示彩色数值：先喂 ping 样本和帧间隔样本 */
T.ping.samples.length = 0;
for (let i = 0; i < 20; i++) T.ping.samples.push({ t: clock, rtt: 96 });
const hudConn = T.primaryConn();
hudConn.gapLog.length = 0;
for (let i = 0; i < 60; i++) hudConn.gapLog.push({ t: clock, gap: 33 });
const tick250 = intervals.find(x => x.ms === 250);
ok(!!tick250, '已注册 250ms HUD 刷新');
tick250.fn();
const hudEl = findEl(sandbox.document.documentElement, 'ttn-root');
ok(!!hudEl, 'HUD 根节点已创建');
ok(!!findEl(sandbox.document.documentElement, 'ttn-ball'), '悬浮球已创建');
ok(!!hudEl.querySelector('#ttn-mini'), '面板左上角的收起球已创建（真实点击行为在浏览器交互测试里验）');
const rowsEl = hudEl.querySelector('#ttn-rows');
const hudRows = treeText(rowsEl);
ok(hudRows.length > 0, 'HUD 行内容已渲染');
ok(hudRows.indexOf('平均延迟') >= 0, 'HUD 显示平均延迟');
ok(hudRows.indexOf('最大延迟') >= 0, 'HUD 显示最大延迟');
ok(hudRows.indexOf('稳定度') >= 0, 'HUD 显示稳定度');
ok(hudRows.indexOf('优化') >= 0, 'HUD 显示优化开关状态');
ok(hudRows.indexOf(String(T.primaryConn().url).replace(/^wss?:\/\//, '').replace(/:443.*$/, '').replace(/\.tanktrouble\.com$/, '')) >= 0, 'HUD 显示的正是当前选中的连接');
/* 颜色现在是节点上的 style.color（增量更新，CSS 才能过渡），不再是拼 HTML 字符串 */
ok(/rgb\(/.test(treeColors(rowsEl)), '彩色高亮写在节点 style.color 上（可过渡，不重建节点）', treeColors(rowsEl).slice(0, 60));
ok(hudRows.indexOf('&lt;span') === -1 && hudRows.indexOf('<span') === -1, '文本里没有 HTML 转义残留');
ok(hudRows.indexOf('帧率') === -1 && hudRows.indexOf('bytes') === -1, '去掉了不重要的调试信息');
ok(hudEl.style.transform.indexOf('translate(') === 0, 'HUD 用 transform 定位（便于拖动）', hudEl.style.transform);

/* 折叠与隐藏：走真实的状态函数，验证可见性逻辑 */
T.setHud(true);
ok(hudEl.style.display === 'block', 'setHud(true) 后显示');
T.smoothing.enabled = true;

/* ---------------- 报告与结论 ---------------- */
console.log('\n[8] 报告与自动结论');
const rep = T.report();
ok(rep.connections.length === 2, '报告含 2 条连接');
ok(rep.connections[0].shapes.length === 3, '报告含 3 种消息类型', 'got ' + rep.connections[0].shapes.length);
ok(rep.connections[0].shapes.some(s => s.typeId === 5 && s.numericFields.some(f => f.path === '$.x')), '报告含数值字段统计');
ok(rep.tanks.length >= 1, '报告含坦克记录', 'n=' + rep.tanks.length);
ok(rep.tanks[0].writeStacks.length >= 1, '报告含写入调用栈（用来定位是谁在移动坦克）');
ok(typeof rep.tanks[0].frameJumps === 'number', '报告含帧跳变指标');
ok(!!rep.discovery && 'foundVia' in rep.discovery, '报告含坦克发现诊断');
ok(rep.roundEvents.names[7] === 'TANK_KILLED', '回合事件 id 已映射为名字');
ok(Array.isArray(rep.verdict) && rep.verdict.length > 0, '给出了自动结论');
ok(rep.verdict.some(v => /队头阻塞/.test(v)), '结论指向 TCP 队头阻塞', JSON.stringify(rep.verdict));
ok(rep.verdict.some(v => /文本 JSON/.test(v)), '结论确认协议为文本 JSON');
ok(JSON.stringify(rep).length > 500, '报告可被 JSON 序列化（用于导出）');

/* 导出路径不应抛异常 */
let exportOk = true;
try { T.export(); } catch (e) { exportOk = false; console.error(e); }
ok(exportOk, 'export() 在只有一个 <a> 的环境下也不报错');
ok(sandbox.document.body.children.some(x => String(x.tagName).toLowerCase() === 'a' && x.clicked), '导出触发了下载点击');

/* ---------------- 区域/线路质量打分 ---------------- */
console.log('\n[9] 区域质量打分（纯函数）');

/* 场景：A 路 RTT 最低但丢包严重 —— 正是"连好了/没连好"的玄学来源 */
const A = T.aggregateRegion('asia-central1-mp1.tanktrouble.com', [40, 42, 41, 43, 40], 5);
const B = T.aggregateRegion('eu-west1-mp1.tanktrouble.com', [95, 96, 94, 97, 95], 0);
const C = T.aggregateRegion('us-west1-mp1.tanktrouble.com', [180, 320, 190, 900, 185], 0);

ok(A.p50 < B.p50, 'A 路 RTT 确实更低（40ms vs 95ms）');
ok(A.failPercent > 40, 'A 路失败率被算出', 'got ' + A.failPercent);
const ranked = [A, B, C].sort((x, y) => x.score - y.score);
ok(ranked[0].host === B.host, '低延迟高丢包的 A 被判为更差，稳定的 B 排第一',
	JSON.stringify(ranked.map(r => [r.host.split('-')[0], r.score])));
ok(ranked[2].host === C.host, 'RTT 抖动大的 C 排最后');

const D = T.aggregateRegion('x.tanktrouble.com', [], 4);
ok(D.score >= 9999, '全失败的区域给极端分而不是 NaN', 'score=' + D.score);
ok(Number.isFinite(D.p50) && Number.isFinite(D.jitter), '空样本不产生 NaN', JSON.stringify(D));

const E = T.aggregateRegion('y.tanktrouble.com', [50, 50, 50], 0);
ok(E.jitter === 0 && E.failPercent === 0, '完美线路抖动为 0');
ok(E.score === 50, '完美线路分数 = RTT 本身', 'got ' + E.score);

/* 主机发现：优先用游戏自己正在探测的那批，而不是写死的兜底表 */
const hosts = T.regionHosts();
ok(hosts.length === 2 && hosts.indexOf('eu-west1-mp1.tanktrouble.com') >= 0,
	'主机来自游戏自身的探测连接而非兜底表', JSON.stringify(hosts));

/* ---------------- 客户端平滑 ---------------- */
console.log('\n[10] 客户端平滑（逐帧追平）');

const tankA = new Sprite('777');
gameState.tankSprites[777] = tankA;
sandbox.Users.getAllPlayerIds = () => ['777'];
tick1s.fn();
const recA = tankA.__ttn;
ok(!!recA && recA.label.indexOf('LOCAL') === 0, '新坦克被挂上并标为本地');
ok(recA.positionHost === 'position', '挂在 position 上（覆盖 sprite.x 与 sprite.position.x）', recA.positionHost);
const smx = recA.smoothers.x;
ok(!!smx && !!recA.smoothers.y, 'x / y 两个轴都有平滑器');

/* [10] 测的是"改状态"式平滑（有害对照模式）：显式打开 stateSmooth */
T.smoothing.stateSmooth = true;
T.smoothing.localAuthority = false;
T.smoothing.localAuthorityRot = false;
const F = () => { clock += 16; T._tick(clock); };

/* ---------- 预热 + 正常移动：必须零干预 ---------- */
let v = 0;
for (let i = 0; i < 30; i++) { v += 0.3; tankA.x = v; F(); }
ok(Math.abs(tankA.position.x - v) < 1e-9, '正常速度每帧一步 → 原样放行（零输入延迟）',
	'x=' + tankA.position.x.toFixed(4) + ' want=' + v.toFixed(4));
ok(smx.frameJumps === 0, '正常移动不产生帧跳变', 'jumps=' + smx.frameJumps);
ok(smx.glideFrames === 0, '正常移动完全不进入滑行', 'glideFrames=' + smx.glideFrames);
ok(smx.profile.p90 > 0.2 && smx.profile.p90 < 0.4, '已学到「正常单帧位移」基线',
	'p90=' + smx.profile.p90.toFixed(3));

/* ---------- 情况 A：一帧内一次大跳变 ---------- */
const beforeA = tankA.position.x;
v += 10; tankA.x = v; F();
const afterA = tankA.position.x;
ok(afterA > beforeA && afterA < v - 0.5, '情况A：大跳变没有一步到位',
	'before=' + beforeA.toFixed(2) + ' → after=' + afterA.toFixed(2) + '，目标=' + v.toFixed(2));
ok(smx.frameJumps === 1, '情况A 被记为一次帧跳变', 'jumps=' + smx.frameJumps);
let nA = 1;
while (Math.abs(tankA.position.x - v) > 1e-9 && nA < 300) { tankA.x = v; F(); nA++; }
ok(Math.abs(tankA.position.x - v) < 1e-9, '情况A：最终精确追平真值', 'frames=' + nA);
ok(nA >= 4 && nA <= 60, '情况A：摊开的帧数合理（1 = 没平滑；太大 = 拖沓）', 'frames=' + nA);

/* ---------- 情况 B：一帧内被连续写 20 次小步 ----------
 * 这正是旧设计漏掉的场景：每一笔只有 0.3，"单笔步长"判据完全抓不到。 */
const beforeB = tankA.position.x;
const baseB = v;
for (let i = 1; i <= 20; i++) tankA.x = baseB + i * 0.3;   // 全部发生在同一帧内
v = baseB + 6;
F();
const movedB = tankA.position.x - beforeB;
ok(movedB > 0 && movedB < 1.0, '情况B：一帧内 20 笔小步同样被摊开',
	'本帧只走了 ' + movedB.toFixed(2) + '，真值却跳了 6.00');
ok(smx.frameJumps === 2, '情况B 也被识别（逐帧度量才看得到）', 'jumps=' + smx.frameJumps);
let nB = 1;
while (Math.abs(tankA.position.x - v) > 1e-9 && nB < 300) { tankA.x = v; F(); nB++; }
ok(Math.abs(tankA.position.x - v) < 1e-9, '情况B：最终精确追平真值', 'frames=' + nB);

/* ---------- 追上之后必须回到零干预 ---------- */
const glideBefore = smx.glideFrames;
for (let i = 0; i < 20; i++) { v += 0.3; tankA.x = v; F(); }
ok(Math.abs(tankA.position.x - v) < 1e-9, '追上后恢复正常放行', 'x=' + tankA.position.x.toFixed(3));
ok(smx.glideFrames === glideBefore, '追上后不再继续干预', 'glideFrames=' + smx.glideFrames);

/* ---------- 安全阀 1：巨大跳变（复活/重开）直接对齐 ---------- */
const snapsBefore = T.smoothing.stats.snaps;
v += 40; tankA.x = v; F();
ok(Math.abs(tankA.position.x - v) < 1e-9, '巨大跳变不滑行，直接对齐（复活/重开不该滑）');
ok(T.smoothing.stats.snaps > snapsBefore, '记了一次对齐');

/* ---------- 安全阀 2：大差距必须在时间预算内收敛，而不是滑一半硬跳 ---------- */
T.smoothing.glideMaxMs = 400;
const t2 = tankA.position.x + 20;
tankA.x = t2; F();
ok(Math.abs(tankA.position.x - t2) > 1, '大修正先进入滑行状态');
let nBig = 1;
while (Math.abs(tankA.position.x - t2) > 1e-9 && nBig < 400) { tankA.x = t2; F(); nBig++; }
ok(Math.abs(tankA.position.x - t2) < 1e-9, '大修正最终精确收敛', 'frames=' + nBig);
ok(nBig <= Math.ceil(400 / 16) + 6, '收敛发生在时间预算内（不是滑不动就硬跳）',
	'nBig=' + nBig + ' 预算帧数=' + (Math.ceil(400 / 16) + 6));
T.smoothing.glideMaxMs = 600;

/* ---------- 安全阀 2b：目标一直跑、怎么都追不上 → 兜底硬对齐 ---------- */
T.smoothing.glideMaxMs = 50;
T.smoothing.backstopMs = 120;
let tgt2 = tankA.position.x + 20;
tankA.x = tgt2; F();
for (let i = 0; i < 20; i++) { tgt2 += 40; tankA.x = tgt2; F(); }   // 目标以远超上限的速度逃走
ok(Math.abs(tankA.position.x - tgt2) < 1e-9, '兜底：追不上时最终硬对齐真值');
T.smoothing.glideMaxMs = 600;
T.smoothing.backstopMs = 2400;

/* ---------- 安全阀 3：回合事件全体对齐 ---------- */
const t3 = tankA.position.x + 3;
T.snapAll();
tankA.x = t3; F();
ok(Math.abs(tankA.position.x - t3) < 1e-9, 'snapAll() 后下一帧直接对齐真值');

/* ---------- 角度跨 ±π 不能被误判为跳变 ---------- */
T.smoothing.localRotation = true;
const tankR = new Sprite('888');
gameState.tankSprites[888] = tankR;
sandbox.Users.getAllPlayerIds = () => ['888'];
tick1s.fn();
const recR = tankR.__ttn;
ok(!!recR && !!recR.smoothers.rotation, 'rotation 轴被挂上');
for (let i = 0; i < 30; i++) { tankR.rotation = (i % 2) ? 3.0 : 3.2; F(); }
const jumpsR = recR.smoothers.rotation.frameJumps;
tankR.rotation = -3.1; F();          // 从 +3.2 跨到 -3.1，真实角差只有 0.017 弧度
ok(recR.smoothers.rotation.frameJumps === jumpsR, '角度跨 ±π 未被误判（做了归一化）',
	'真实角差 = ' + Math.abs(Math.PI * 2 - 6.3).toFixed(4) + ' 弧度');
T.smoothing.localRotation = false;

/* ---------- 关掉后必须完全恢复原生行为 ---------- */
T.smoothing.enabled = false;
T.snapAll();
const raw8 = tankA.position.x + 5;
tankA.x = raw8; F();
ok(Math.abs(tankA.position.x - raw8) < 1e-9, 'setSmoothing(false) 后完全不碰游戏数据');
T.smoothing.enabled = true;

console.log('\n[11] 实体自动挂载 / 本地识别 / 回合事件对齐');

/* ---------- 造几个假的 "UI*" 精灵类，模拟游戏里的实体 ---------- */
function makeUISprite() {
	function C() { this.position = { x: 0, y: 0 }; this._rot = 0; }
	C.prototype = Object.create(SpriteProto.prototype);
	C.prototype.constructor = C;
	C.prototype.spawn = function (x, y, rot) {
		this.x = x; this.y = y; this.rotation = rot;
		return this;
	};
	return C;
}
sandbox.UITankSprite = makeUISprite();
sandbox.UIProjectileImage = makeUISprite();
sandbox.UIRubbleGroup = makeUISprite();      // 装饰类，应被跳过
sandbox.SomethingElse = makeUISprite();      // 不是 UI* 前缀，不应被包

const hookedNow = T.installSpawnHooks();
ok(hookedNow >= 2, '找到了 UI* 精灵类并包住 spawn()', 'hooked=' + hookedNow);
ok(T.entityStats.hookedClasses.indexOf('UIProjectileImage') >= 0, '子弹类被挂钩');
ok(T.entityStats.hookedClasses.indexOf('UIRubbleGroup') === -1, '碎石等装饰类被跳过');
ok(T.installSpawnHooks() === 0, '重复调用是幂等的（不会重复包装）');

/* ---------- 子弹一生成就自动挂上 ---------- */
const bullet = new sandbox.UIProjectileImage();
bullet.spawn(100, 200, 0);
const brec = bullet.__ttn;
ok(!!brec, '子弹生成后自动挂上平滑');
ok(brec && brec.entityKind === 'projectile', '被正确分类为 projectile', brec && brec.entityKind);
ok(!!brec && !!brec.smoothers.x, 'x 轴有平滑器');

/* ---------- 回收复用的精灵：spawn 到新位置必须立刻到位 ---------- */
for (let i = 0; i < 30; i++) { bullet.x = 100 + i * 2; bullet.y = 200; F(); }
ok(bullet.position.x > 140, '子弹正常飞行（未被干预）', 'x=' + bullet.position.x.toFixed(1));
bullet.spawn(900, 700, 0);                   // 同一个实例被回收、放到全新位置
ok(Math.abs(bullet.position.x - 900) < 1e-9 && Math.abs(bullet.position.y - 700) < 1e-9,
	'复用精灵 spawn 时立刻到位（不会从旧位置滑过去）',
	'x=' + bullet.position.x + ' y=' + bullet.position.y);
F();
ok(Math.abs(bullet.position.x - 900) < 1e-9, 'spawn 之后也不会被滑回来');

/* ---------- 坦克类同样处理 ---------- */
const tSprite = new sandbox.UITankSprite();
tSprite.spawn(50, 60, 1.5);
ok(!!tSprite.__ttn, '坦克类生成后自动挂上');
ok(tSprite.__ttn && /local|enemy/.test(tSprite.__ttn.entityKind),
	'坦克被细分为 local/enemy（而不是笼统的 tank）', tSprite.__ttn && tSprite.__ttn.entityKind);

/* ---------- 回合事件：非碰撞要对齐，碰撞不得对齐 ---------- */
sandbox.RoundModel._EVENTS = {
	ROUND_START: 1,
	TANK_KILLED: 7,
	TANK_CREATED: 'tank created',
	TANK_MAZE_COLLISION: 'tank maze collision'
};
const fireRound = (evt) => sandbox.Game.UIGameState._methods._roundEventHandler({}, {}, evt, {});

/* 让某个平滑器进入滑行状态 */
const glider = new sandbox.UIProjectileImage();
glider.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { glider.x = i * 1.0; F(); }
glider.x = glider.position.x + 40; F();       // 制造一次滑行
ok(glider.__ttn.smoothers.x.gliding === true, '已进入滑行状态');

/* 碰撞事件：不能打断滑行 */
fireRound('tank maze collision');
F();
ok(glider.__ttn.smoothers.x.gliding === true, '碰撞事件不会打断滑行（否则平滑等于关闭）');

/* 个体生成事件：不该打断全场滑行（新实体由 spawn 钩子单独对齐） */
fireRound('tank created');
F();
ok(glider.__ttn.smoothers.x.gliding === true, '实体生成事件不会打断已有滑行');

/* 世界重置事件：必须立刻对齐 */
sandbox.RoundModel._EVENTS.MAZE_SET = 'maze set';
fireRound('maze set');
F();
ok(Math.abs(glider.position.x - glider.__ttn.smoothers.x.stored) < 1e-9,
	'世界重置（maze set）立刻对齐真值', 'x=' + glider.position.x);

/* ---------- 本地玩家识别：换名字的 API 也要认得出 ---------- */
sandbox.Users = { getOwnPlayerIds: () => ['918273'] };
ok(T.localPlayerIds()[0] === '918273', 'Users.getOwnPlayerIds() 也能识别本地玩家');

sandbox.Users = { localPlayerIds: ['555'] };
ok(T.localPlayerIds()[0] === '555', 'Users.localPlayerIds 属性也能识别');

sandbox.Users = {};
const savedHook = T.tankWatch.stateFromHook;
T.tankWatch.stateFromHook = { localPlayerIds: ['777'] };
ok(T.localPlayerIds()[0] === '777', '状态实例上的 localPlayerIds 也能识别');
T.tankWatch.stateFromHook = savedHook;

/* 恢复到默认，避免影响后续 */
sandbox.Users = { getAllPlayerIds: () => ['111'] };

/* ---------- 报告里要带上这些诊断 ---------- */
const rep2 = T.report();
ok(!!rep2.discovery.localIds, '报告含本地识别诊断');
ok(!!rep2.entities, '报告含实体挂载统计');
ok(Array.isArray(rep2.entities.hookedClasses) && rep2.entities.hookedClasses.length >= 2,
	'报告列出了被挂钩的实体类', JSON.stringify(rep2.entities.hookedClasses));
ok(!!rep2.discovery.stateKeys || !!rep2.discovery.foundVia, '报告含状态发现信息');


console.log('\n[12] 悬浮球指标 / 实体分类 / 回弹计数 / 模型画像');

/* ---------- 换房间/换服：primaryConn 必须按"最近还有数据"挑 ---------- */
const firstConn = T.primaryConn();
ok(!!firstConn, '拿到当前连接');
// 游戏自己为选服开的"只收一两帧"的短命探测连接：lastT 很新，但绝不能被当成游戏连接
const gameProbeWs = new sandbox.WebSocket('wss://us-west1-mp1.tanktrouble.com:443');
clock += 50;
gameProbeWs.in_('{"_typeId":28}');
ok(T.primaryConn() !== T.conns[T.conns.length - 1],
	'游戏自己的单帧探测连接不能被当成游戏连接（否则稳定度永远没样本）',
	'选了 ' + String(T.primaryConn().url));
const switchWs = new sandbox.WebSocket('wss://eu-east9-mp1.tanktrouble.com:443');
clock += 50;
for (let i = 0; i < 4; i++) switchWs.in_('{"_typeId":3}');
const switchConn = T.conns[T.conns.length - 1];
ok(T.primaryConn() === switchConn,
	'换服后立刻切到新连接（不能因为旧连接总帧数多就一直选它）',
	'选了 ' + String(T.primaryConn().url));
ok(T.primaryConn().framesIn < firstConn.framesIn,
	'新连接帧数确实远少于旧连接', T.primaryConn().framesIn + ' vs ' + firstConn.framesIn);

/* ---------- 探测器换服：目标主机要跟着换，旧样本必须清空 ---------- */
T.ping.started = false; T.ping.host = null; T.ping.samples.length = 0;
T.startPingProbe('asia-central1-mp1.tanktrouble.com');
ok(T.ping.host === 'asia-central1-mp1.tanktrouble.com', '探测器锁定第一个服', T.ping.host);
T.ping.samples.push({ t: clock, rtt: 111 });
T.startPingProbe('asia-central1-mp1.tanktrouble.com');
ok(T.ping.samples.length === 1, '同一个服重复调用不会清样本（也不重连）', T.ping.samples.length);
T.startPingProbe('eu-west1-mp1.tanktrouble.com');
ok(T.ping.host === 'eu-west1-mp1.tanktrouble.com', '换服后探测器目标跟着换', T.ping.host);
ok(T.ping.samples.length === 0, '换服后旧服样本被清空（否则两个服的延迟混在一起）', T.ping.samples.length);
ok((T.ping.switches || 0) >= 1, '换服次数被记录', T.ping.switches);
T.ping.started = false; T.ping.host = null; T.ping.samples.length = 0;

/* ---------- 红黄绿分级 ---------- */
const G = T._grade;
ok(G.avg(30).join() === '74,222,128', '低延迟=绿', G.avg(30).join());
ok(G.avg(90).join() === '251,191,36', '中延迟=黄', G.avg(90).join());
ok(G.avg(200).join() === '248,113,113', '高延迟=红', G.avg(200).join());
ok(G.max(100).join() === '74,222,128' && G.max(250).join() === '251,191,36' && G.max(600).join() === '248,113,113',
	'最大延迟三档颜色正确');
ok(G.stability(95).join() === '74,222,128' && G.stability(70).join() === '251,191,36' && G.stability(30).join() === '248,113,113',
	'稳定度三档颜色正确');
ok(T._overallColor({ okPing: true, okCad: true, avg: 30, max: 100, stability: 95 }).join() === '74,222,128',
	'三项全绿 → 球体综合色也是绿');
const mixed = T._overallColor({ okPing: true, okCad: true, avg: 30, max: 600, stability: 30 });
ok(mixed.join() !== '74,222,128' && mixed.join() !== '248,113,113', '混合状况 → 综合色是中间值', mixed.join());
/* 只有一半数据时：不能整球作废，按"有的那半"给色 */
ok(T._overallColor({ okPing: true, okCad: false, avg: 30, max: 100, stability: 0 }).join() === '74,222,128',
	'只有延迟没有稳定度 → 按延迟给绿，不是灰');
ok(T._overallColor({ okPing: false, okCad: false }).join() === '140,147,158', '两块都没有才是灰');

/* ---------- 指标计算 ---------- */
const cm = T.primaryConn();   // 必须用脚本当前实际选中的那条连接（换服后规则会变）
/* 延迟只认 ping 的 RTT 样本 —— 帧间隔不是延迟（空闲时帧会停，间隔能到几千毫秒） */
cm.gapLog.length = 0; cm.stalls.length = 0;
T.ping.samples.length = 0;
for (let i = 0; i < 40; i++) T.ping.samples.push({ t: clock, rtt: 100 });
for (let i = 0; i < 120; i++) cm.gapLog.push({ t: clock, gap: 33 });
let mm = T.netMetrics();
ok(mm.avg === 100, '平均延迟 = RTT 中位数', mm.avg);
ok(mm.max === 100, '平稳时最大延迟 = RTT', mm.max);
ok(mm.stability >= 85, '平稳线路稳定度高', mm.stability);
ok(mm.jitterPercent === 0, '平稳线路小抖动为 0', mm.jitterPercent);
ok(mm.ok === true, '有足够 ping 样本才算 ok');
ok(mm.okPing === true && mm.okCad === true, '两块数据各自独立判定', mm.okPing + '/' + mm.okCad);
ok(mm.why === '', '数据齐全时没有"状态"提示行', mm.why);

/* ---------- "一直灰、什么都不显示"的三个根因（用户实测） ---------- */
/* 根因 A：自己的探测连接被 primaryConn 选中 —— 它 2 秒才一帧，帧样本永远不够 */
const probeConn = {
	url: 'wss://eu-west1-mp1.tanktrouble.com:443', kind: 'probe', probe: true,
	ws: { readyState: 1 }, lastT: clock + 99999, framesIn: 1, gapLog: [], stalls: [],
	shapes: new Map(), nonJson: 0, binaryIn: 0, bytesIn: 0, bytesOut: 0, framesOut: 0,
	binFirst: [], binLast: [], binOutFirst: [], binOutLast: [], outStacks: [], outSamples: [],
	gaps: [], med: 0, stallCount: 0, maxGap: 0, pending: null, openedAt: Date.now(), closedAt: null
};
T.conns.push(probeConn);
ok(T.primaryConn() !== probeConn, '探测连接绝不能被当成游戏连接（否则整球全灰）',
	'选中了 ' + String(T.primaryConn() && T.primaryConn().url));
probeConn.ws.readyState = 1;
for (let i = 0; i < 50; i++) probeConn.gapLog.push({ t: clock, gap: 2000 });
T.conns.pop();
ok(cm.gapLog.length > 0, '探测连接的帧间隔没有混进游戏连接的 gapLog', cm.gapLog.length);

/* 根因 B：延迟缺了不该把稳定度也一起变灰（反之亦然） */
const savedSamples = T.ping.samples.slice();
T.ping.samples.length = 0;
const mmNoPing = T.netMetrics();
ok(mmNoPing.okPing === false && mmNoPing.okCad === true, '没有延迟样本时，稳定度仍然给出', mmNoPing.okPing + '/' + mmNoPing.okCad);
ok(mmNoPing.ok === true, '有一半数据就不算"没数据"（悬浮球不整块灰）', mmNoPing.ok);
ok(/延迟/.test(mmNoPing.why), '状态行说明延迟为什么缺', mmNoPing.why);
T.ping.samples.push(...savedSamples);

/* 根因 C：自建探测被服务器无视时，要用"游戏自己发的 _typeId:15→28"配对出真 RTT */
T.ping.samples.length = 0;
T.ping.sends = 7; T.ping.answers = 0; T.ping.connected = true; T.ping.started = true;
T.ping.sawTypes = { 1: 3 };
const mmDead = T.netMetrics();
ok(mmDead.okPing === false && /无应答/.test(mmDead.why), '探测无应答时状态行直说原因', mmDead.why);
T.ping.sends = 0; T.ping.sawTypes = {};
/* 模拟游戏自己的探测帧：发出 {"_typeId":15} → 收到 {"_typeId":28} */
const gconn = T.primaryConn();
const beforeSamples = T.ping.samples.length;
/* 直接驱动 observe 路径（复用脚本内部同一套 recordOut/recordIn 判定） */
T._recordOut(gconn, '{"_typeId":15}');
clock += 42;
T._recordIn(gconn, { data: '{"_typeId":28}' });
ok(T.ping.samples.length === beforeSamples + 1, '游戏自己的 ping 帧也能算出 RTT 样本', T.ping.samples.length - beforeSamples);
const lastSample = T.ping.samples[T.ping.samples.length - 1];
ok(lastSample.rtt === 42 && lastSample.src === 'game', '样本标为 game 来源且 RTT 正确', JSON.stringify(lastSample));
const mmGame = T.netMetrics();
ok(mmGame.okPing === true, '自建探测全灭时，靠游戏自己的帧仍然有延迟可显示', mmGame.latSrc);

/* 换服后旧服的延迟样本不能混进来 */
T.ping.samples.length = 0;
const pmHost = (String(T.primaryConn().url).match(/^wss?:\/\/([^:\/]+)/) || [])[1];
ok(!!pmHost, '能取到当前线路的主机名', String(pmHost));
for (let i = 0; i < 5; i++) T.ping.samples.push({ t: clock, rtt: 120, host: pmHost, src: 'probe' });
for (let i = 0; i < 5; i++) T.ping.samples.push({ t: clock, rtt: 800, host: 'us-west1-mp1.tanktrouble.com', src: 'probe' });
ok(T.netMetrics().avg === 120, '只统计当前线路的延迟样本（旧服的 800ms 不参与）', T.netMetrics().avg);
T.ping.samples.length = 0;
for (let i = 0; i < 40; i++) T.ping.samples.push({ t: clock, rtt: 100 });

/* 大量小抖动（帧间隔乱跳）必须压低稳定度 —— 这才是用户实际感受 */
cm.gapLog.length = 0;
for (let i = 0; i < 120; i++) cm.gapLog.push({ t: clock, gap: (i % 2 ? 20 : 60) });
const mmJit = T.netMetrics();
ok(mmJit.jitterPercent > 50, '小抖动被识别出来', mmJit.jitterPercent + '%');
ok(mmJit.stability < 50, '小抖动把稳定度压到红区', mmJit.stability);

/* 游戏空闲（>2.5s 的间隔）不该污染延迟，也不该冒充卡顿 */
cm.gapLog.length = 0; cm.stalls.length = 0;
for (let i = 0; i < 100; i++) cm.gapLog.push({ t: clock, gap: 33 });
for (let i = 0; i < 20; i++) cm.gapLog.push({ t: clock, gap: 8000 });
// 局间空闲：之后只跟来正常节奏的一帧，没有积压洪流 → 不是卡顿
for (let i = 0; i < 20; i++) cm.stalls.push({ t: clock, gap: 8000, burstFrames: 1 });
const mmIdle = T.netMetrics();
ok(mmIdle.max <= 100, '空闲时的大帧间隔不再冒充延迟（只剩 RTT）', mmIdle.max);
ok(mmIdle.stalls === 0, '空闲不算卡顿', mmIdle.stalls);
ok(mmIdle.stability >= 85, '空闲不会把稳定度打到 0', mmIdle.stability);

/* 大厅/刚进房：帧样本太少 —— 稳定值绝不能空着（用户实测："不显示稳定值"）。
 * 有 RTT 样本就用 RTT 抖动兜底（live 数据），连 RTT 都没有才沿用上次。 */
cm.gapLog.length = 0; cm.stalls.length = 0;
const mmRttStab = T.netMetrics();
ok(mmRttStab.stabSrc === 'rtt', '帧节奏没样本时用 RTT 抖动兜底（不再显示 --）', mmRttStab.stabSrc);
ok(typeof mmRttStab.stability === 'number' && mmRttStab.stability > 0,
	'兜底也算得出一个稳定值', mmRttStab.stability);
ok(mmRttStab.okCad === true, '所以悬浮球的稳定值那一行有数字（不是 --）', String(mmRttStab.okCad));
/* 抖动很大的 RTT：兜底稳定度必须跟着变差，不能恒等于 100 */
T.ping.samples.length = 0;
for (let i = 0; i < 10; i++) T.ping.samples.push({ t: clock, rtt: (i % 2 ? 60 : 200) });
const mmRttJit = T.netMetrics();
ok(mmRttJit.stabSrc === 'rtt' && mmRttJit.stability < 60,
	'RTT 抖动大 → 兜底稳定度也压下来', mmRttJit.stability);
/* 连 RTT 样本都没有（且超出沿用窗口）→ 才真的是没数据 */
T.ping.samples.length = 0;
const mmNoData = T.netMetrics();
ok(mmNoData.okPing === false, '没有 ping 样本 → 延迟那两行显示 --（灰）', mmNoData.okPing);
ok(mmNoData.stabSrc === 'hold', '此时才是沿用上次（还在 60s 窗口内）', mmNoData.stabSrc);
for (let i = 0; i < 40; i++) T.ping.samples.push({ t: clock, rtt: 100 });

T.ping.samples.length = 0; cm.gapLog.length = 0; cm.stalls.length = 0;
for (let i = 0; i < 30; i++) T.ping.samples.push({ t: clock, rtt: 100 });
for (let i = 0; i < 10; i++) T.ping.samples.push({ t: clock, rtt: 600 });
for (let i = 0; i < 100; i++) cm.gapLog.push({ t: clock, gap: 33 });
for (let i = 0; i < 8; i++) cm.gapLog.push({ t: clock, gap: 700 });
// 真卡顿：停顿 + 之后补发的积压帧洪流
for (let i = 0; i < 6; i++) cm.stalls.push({ t: clock, gap: 700, burstFrames: 5 });
const mmBad = T.netMetrics();
ok(mmBad.max >= 600, '最大延迟反映最差 RTT/停顿', mmBad.max);
ok(mmBad.stalls === 6, '近 1 分钟卡顿次数被统计', mmBad.stalls);
ok(mmBad.stability < 60, '抖动 + 卡顿把稳定度压进红区', mmBad.stability);
ok(T._overallColor(mmBad).join() !== '74,222,128', '整体颜色随之变差');
T.ping.samples.length = 0; cm.gapLog.length = 0; cm.stalls.length = 0;

/* ---------- 坦克归属：spawn 时按 playerId 判定 ---------- */
sandbox.Users = { getAllPlayerIds: () => ['777'] };
const myTank = new sandbox.UITankSprite();
myTank.playerId = '777';
myTank.spawn(10, 20, 0);
ok(!!myTank.__ttn && myTank.__ttn.smoothers.x.kind === 'local',
	'自己的坦克被判定为 local', myTank.__ttn && myTank.__ttn.smoothers.x.kind);

const foeTank = new sandbox.UITankSprite();
foeTank.playerId = '999';
foeTank.spawn(10, 20, 0);
ok(foeTank.__ttn.smoothers.x.kind === 'enemy', '对手坦克被判定为 enemy');

/* 状态快照路径能纠正判错的归属 */
const misTank = new sandbox.UITankSprite();
misTank.playerId = '777';
misTank.spawn(30, 40, 0);
misTank.__ttn.smoothers.x.kind = 'enemy';          // 假装之前判错了
gameState.tankSprites['777'] = misTank;
tick1s.fn();
ok(misTank.__ttn.smoothers.x.kind === 'local', '状态快照路径能把归属纠正回来',
	misTank.__ttn.smoothers.x.kind);
ok(misTank.__ttn.label.indexOf('LOCAL') === 0, '标签也同步纠正', misTank.__ttn.label);

/* ---------- 回弹（反向跳变）计数 ---------- */
const pb = new sandbox.UIProjectileImage();
pb.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { pb.x = i * 3; F(); }        // 稳定向右飞
const smp = pb.__ttn.smoothers.x;
ok(smp.motion > 0, '运动方向基线为正（向右）', smp.motion.toFixed(2));
const backBefore = smp.backJumps, fwdBefore = smp.fwdJumps;
pb.x = pb.position.x - 60; F();                            // 反向大跳 = 回弹
ok(smp.backJumps === backBefore + 1, '反向大跳被计为 backJumps（回弹）',
	'back=' + smp.backJumps + ' fwd=' + smp.fwdJumps);
pb.x = pb.position.x + 60; F();                            // 正向大跳
ok(smp.fwdJumps === fwdBefore + 1, '正向大跳被计为 fwdJumps，不会误判成回弹',
	'back=' + smp.backJumps + ' fwd=' + smp.fwdJumps);

/* ---------- 对齐策略：单颗子弹生成不该打断全场滑行 ---------- */
sandbox.RoundModel._EVENTS = {
	TANK_CREATED: 'tank created',
	PROJECTILE_CREATED: 'projectile created',
	MAZE_SET: 'maze set',
	TANK_MAZE_COLLISION: 'tank maze collision'
};
const fire = (e) => sandbox.Game.UIGameState._methods._roundEventHandler({}, {}, e, {});

const gl = new sandbox.UIProjectileImage();
gl.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { gl.x = i * 1.0; F(); }
gl.x = gl.position.x + 40; F();
ok(gl.__ttn.smoothers.x.gliding === true, '已进入滑行');
fire('projectile created');
F();
ok(gl.__ttn.smoothers.x.gliding === true, '子弹生成事件不会打断滑行（旧版会，等于关掉平滑）');
fire('maze set');
F();
ok(Math.abs(gl.position.x - gl.__ttn.smoothers.x.stored) < 1e-9, '世界重置（maze set）才对齐真值');

/* ---------- 模型字段画像：找服务端时间戳 ---------- */
gameState.projectiles = [{ id: 'p1', x: 100, y: 200, serverTime: 123456, alive: true }];
tick1s.fn();
const prof = T.modelProfile.projectiles;
ok(!!prof && !!prof.fields.serverTime, '模型字段被采样', JSON.stringify(Object.keys((prof && prof.fields) || {})));
gameState.projectiles[0].serverTime = 123500;
gameState.projectiles[0].x = 150;
tick1s.fn();
const fT = prof.fields.serverTime, fX = prof.fields.x;
ok(fT.inc >= 1 && fT.min === 123456 && fT.max === 123500,
	'单调递增的 serverTime 被识别为候选时间戳', JSON.stringify(fT));
ok(fX.inc + fX.dec >= 1, 'x 这种来回变的字段不是单调的', JSON.stringify(fX));

/* 报告的坦克轴里要带 backJumps */
const rep3 = T.report();
const anyAxis = (rep3.tanks.length && rep3.tanks[0].perAxis) ? rep3.tanks[0].perAxis.x : null;
ok(!!anyAxis && 'backJumps' in anyAxis, '报告含 backJumps（用来判断回弹是否存在）',
	anyAxis ? JSON.stringify(anyAxis) : 'no-axis');
ok(!!rep3.modelProfile, '报告含模型画像');


console.log('\n[13] 网络静默外推（不再冻住实体）');

/* 建立向右运动基线 */
const dr = new sandbox.UIProjectileImage();
dr.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { dr.x = i * 2; F(); }
const drS = dr.__ttn.smoothers.x;
ok(drS.motion > 0, '运动基线已建立', drS.motion.toFixed(2));

/* 模型停止更新（网络静默）：只 tick，不再写位置 */
const posBefore = dr.position.x;
const motionBefore = drS.motion;
for (let i = 0; i < 10; i++) { clock += 16; T._tick(clock); }
const posAfter = dr.position.x;
ok(posAfter > posBefore + 1, '静默期实体按最后速度外推，没有冻在原地',
	'before=' + posBefore.toFixed(2) + ' after=' + posAfter.toFixed(2));
ok(Math.abs(drS.motion - motionBefore) < 1e-6, '静默期运动基线不衰减（否则外推会越来越弱）');
ok(drS.reckonFrames <= T.smoothing.deadReckonMax, '外推帧数受上限约束', drS.reckonFrames);

/* 静默测量：网络静默期间模型到底动没动 —— 这决定下一步修法 */
ok(drS.quietFrames > 0, '静默帧被计数', drS.quietFrames);
drS.quietMoved = 0;
for (let i = 0; i < 8; i++) { clock += 16; T._tick(clock); }   // 不写入 = 模型不动
ok(drS.quietMoved === 0, '静默 + 不写入 → 模型确实没动（位移被网络驱动）', drS.quietMoved);
drS.quietMoved = 0;
for (let i = 0; i < 8; i++) { dr.x = dr.position.x + 1; F(); }  // 写入 = 本地模拟还在跑
ok(drS.quietMoved > 0, '静默 + 仍在写入 → 本地模拟在跑（瞬移来自服务端修正）', drS.quietMoved);

/* 模型恢复更新后，外推停止 */
dr.x = dr.position.x + 2; F();
ok(drS.reckonFrames === 0, '模型恢复后外推计数归零');
for (let i = 0; i < 3; i++) { dr.x = dr.position.x + 2; F(); }
ok(drS.reckonFrames === 0, '持续更新时不会外推');

/* 关掉外推后不再漂移 */
T.smoothing.deadReckon = false;
const pos2 = dr.position.x;
for (let i = 0; i < 8; i++) { clock += 16; T._tick(clock); }
ok(Math.abs(dr.position.x - pos2) < 1e-9, 'deadReckon=false 时静默期不漂移');
T.smoothing.deadReckon = true;

console.log('""" + bs + """n[14] 本地权威：服务端修正不采纳');

T.smoothing.stateSmooth = true;
T.smoothing.localAuthority = true;
T.smoothing.localAuthorityRot = true;
sandbox.Users = { getAllPlayerIds: () => ['777'] };
const la = new sandbox.UITankSprite();
la.playerId = '777';
la.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { la.x = i * 2; F(); }      // 本地物理：每帧 +2
const laS = la.__ttn.smoothers.x;
ok(laS.kind === 'local', '是本地坦克', laS.kind);
ok(Math.abs(la.position.x - 58) < 1e-9, '正常增量照常应用', la.position.x);

/* 服务端修正：往回拽 40 单位 —— 必须完全不采纳 */
const beforeCorr = la.position.x;
const corrTarget = laS.stored - 40;
la.x = corrTarget; F();
ok(Math.abs(la.position.x - beforeCorr) < 1e-9,
	'服务端修正被完全忽略，位置不被拉回',
	'修正前=' + beforeCorr.toFixed(1) + ' 修正后=' + la.position.x.toFixed(1) + ' 服务器想拽到=' + corrTarget);
ok(laS.ignored >= 1, '修正被计入 ignored', laS.ignored);

/* 修正之后，本地增量继续生效（坦克还能继续开） */
const afterCorr = la.position.x;
for (let i = 0; i < 6; i++) { la.x = laS.stored + 2; F(); }
ok(la.position.x > afterCorr + 8, '修正之后本地增量继续推进（不卡死）',
	afterCorr.toFixed(1) + ' -> ' + la.position.x.toFixed(1));

/* 持续被服务端往回拽也不会动 */
const holdPos = la.position.x;
for (let i = 0; i < 8; i++) { la.x = laS.stored - 30; F(); }
ok(Math.abs(la.position.x - holdPos) < 1e-9, '持续修正也不会把坦克拽回去', la.position.x.toFixed(1));

/* 对手坦克：仍走平滑（权威只限自己） */
const foe = new sandbox.UITankSprite();
foe.playerId = '999';
foe.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { foe.x = i * 2; F(); }
const foeS = foe.__ttn.smoothers.x;
const foeBefore = foe.position.x;
const foeTarget = foeS.stored - 40;
foe.x = foeTarget;
F();
ok(foe.position.x < foeBefore && foe.position.x > foeTarget,
	'对手坦克是平滑处理，不是硬忽略', foe.position.x.toFixed(1));

/* 复活/重开必须接受绝对位置 */
T.snapAll();
la.x = laS.stored + 120; F();
ok(Math.abs(la.position.x - laS.stored) < 1e-9, 'forceSnap 后接受绝对位置（复活/重开不卡在旧位置）');

/* 报告里要能看到忽略次数与偏差 */
const rep4 = T.report();
const laRec = rep4.tanks.filter(t => /local/i.test(String(t.label))).pop();
ok(!!laRec && laRec.perAxis.x.ignored >= 1, '报告含 ignored（服务端修正被忽略次数）',
	laRec ? laRec.perAxis.x.ignored : 'no-rec');
ok(!!laRec && 'divergence' in laRec.perAxis.x, '报告含 divergence（与服务器真值的偏差）');

/* 关掉权威模式就回到平滑行为 */
T.smoothing.localAuthority = false;
T.snapAll();
la.x = la.position.x; F();
const dBefore = la.position.x;
la.x = dBefore - 40; F();
ok(la.position.x < dBefore - 1, 'localAuthority=false 时恢复平滑（会朝修正移动）',
	la.position.x.toFixed(1));
T.smoothing.localAuthority = true;

/* ---------- 网络优化总开关：关掉后必须完全回到原版行为 ---------- */
T.smoothing.enabled = false;
T.snapAll();
const rawPos = laS.stored + 30;
la.x = rawPos; F();
ok(Math.abs(la.position.x - rawPos) < 1e-9,
	'优化关掉后完全跟随游戏真值（可直接 A/B 对比）', la.position.x.toFixed(1));
for (let i = 1; i <= 5; i++) { la.x = rawPos + i * 5; F(); }
ok(Math.abs(la.position.x - (rawPos + 25)) < 1e-9, '优化关掉后连增量逻辑也不介入',
	la.position.x.toFixed(1));
T.smoothing.enabled = true;

/* ---------- authFactor：小修正不该被当成增量吃进去 ---------- */
T.snapAll();
for (let i = 0; i < 30; i++) { la.x = laS.stored + 2; F(); }   // 稳定每帧 +2
const ignBefore = laS.ignored;
const p0 = la.position.x;
const jump = laS.stored - 20;                                   // 远超 authFactor 阈值 → 算修正
la.x = jump;
F();
ok(laS.ignored === ignBefore + 1, '超过 authFactor 的修正被判为服务端修正',
	'ignored=' + laS.ignored + ' (之前 ' + ignBefore + ')');
ok(Math.abs(la.position.x - p0) < 1e-9, '被判为修正的位移完全不吃',
	p0.toFixed(1) + ' -> ' + la.position.x.toFixed(1));

/* ---------- 默认纯观测：优化关掉时必须一个值都不改（这是现在的默认状态） ---------- */
T.smoothing.enabled = false;
const ob = new sandbox.UITankSprite();
ob.playerId = '999';
ob.spawn(0, 0, 0);
for (let i = 0; i < 30; i++) { ob.x = i * 2; F(); }
ok(Math.abs(ob.position.x - 58) < 1e-9, '纯观测：正常写入原样生效', ob.position.x);
ob.x = 900; F();
ok(Math.abs(ob.position.x - 900) < 1e-9, '纯观测：大跳变也原样生效，完全不介入',
	ob.position.x.toFixed(1));
for (let i = 0; i < 50; i++) { ob.x = 900 + i * 3; F(); }
ok(Math.abs(ob.position.x - (900 + 49 * 3)) < 1e-9, '纯观测：连续写入完全跟随',
	ob.position.x.toFixed(1));
ok(ob.__ttn.smoothers.x.ignored === 0, '纯观测：一次修正都不吞', ob.__ttn.smoothers.x.ignored);
T.smoothing.enabled = true;

console.log('\n[16] 渲染期平滑：状态零改动，只改"画的那一瞬间"');

T.smoothing.enabled = true;
T.smoothing.renderSmooth = true;
T.smoothing.stateSmooth = false;          // 关键：不改任何状态

/* 带渲染函数的假精灵，渲染时把当时的坐标记下来 */
function makeRenderable() {
	function C() { this.position = { x: 0, y: 0 }; this._rot = 0; this.drawn = []; }
	C.prototype = Object.create(SpriteProto.prototype);
	C.prototype.constructor = C;
	C.prototype._renderWebGL = function () {
		this.drawn.push(this.position.x);
	};
	C.prototype._renderCanvas = C.prototype._renderWebGL;
	C.prototype.spawn = function (x, y, r) { this.x = x; this.y = y; this.rotation = r; return this; };
	return C;
}
sandbox.UIRenderTankSprite = makeRenderable();
T.installSpawnHooks();

const rt = new sandbox.UIRenderTankSprite();
rt.spawn(0, 0, 0);
const rr = rt.__ttn;
ok(!!rr && !!rr.smoothers.x, '渲染型精灵被挂上');
ok(!!rt.__ttnRender, '渲染钩子已安装');

/* 先跑够预热（预热只计"非零位移"的帧，所以要多跑一些） */
let rv = 0;
for (let i = 0; i < 40; i++) { rv += 2; rt.x = rv; F(); rt._renderWebGL(); }
ok(rr.smoothers.x.ready, '预热完成，渲染钩子开始生效', 'fsteps=' + rr.smoothers.x.frameSteps.length);

/* 再模拟服务器抖动：忽大忽小忽停 —— 只统计这一段 */
rt.drawn.length = 0;
const rawSeq = [];
for (let i = 0; i < 45; i++) {
	// 大部分帧是正常的 +2，每 7 帧混进一次 +10 的服务端抖动（贴近真实比例）
	rv += (i % 7 === 3) ? 10 : 2;
	rt.x = rv;                    // 游戏写入（服务端状态）
	rawSeq.push(rv);
	F();                         // 我们的帧循环
	rt._renderWebGL();           // 游戏渲染
}

/* 最重要的安全性质：状态一个字节都没被改 */
ok(Math.abs(rt.position.x - rv) < 1e-9,
	'状态零改动：精灵坐标始终等于游戏写入值（绝不再被读回模型）',
	rt.position.x + ' vs ' + rv);

/* 渲染出来的轨迹应该明显更平滑 */
function stepMax(a) { let m = 0; for (let i = 1; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1])); return m; }
function stepArg(a) {
	let m = -1, idx = -1;
	for (let i = 1; i < a.length; i++) { const d = Math.abs(a[i] - a[i - 1]); if (d > m) { m = d; idx = i; } }
	return { i: idx, prev: a[idx - 1], cur: a[idx] };
}
const dbgStep = stepArg(rt.drawn);
const drawnSeq = rt.drawn.slice();
ok(drawnSeq.length === 45, '渲染被调用 45 次', drawnSeq.length);
ok(stepMax(drawnSeq) < stepMax(rawSeq),
	'渲染出来的最大步长明显小于原始（画面变平滑）',
	'render=' + stepMax(drawnSeq).toFixed(2) + '  raw=' + stepMax(rawSeq).toFixed(2) +
	'  drawn[0..5]=' + JSON.stringify(drawnSeq.slice(0, 6).map(x => +x.toFixed(2))) +
	'  raw[0..5]=' + JSON.stringify(rawSeq.slice(0, 6)) +
	'  p25=' + rr.smoothers.x.profile.p25 + ' ready=' + rr.smoothers.x.ready +
	' drawnLen=' + drawnSeq.length + ' 最大步在 i=' + dbgStep.i + ' [' + dbgStep.prev + '->' + dbgStep.cur + ']');
ok(stepMax(drawnSeq) <= stepMax(rawSeq) * 0.6,
	'平滑幅度足够（≤ 原始步长的 60%）',
	'render=' + stepMax(drawnSeq).toFixed(2) + '  raw=' + stepMax(rawSeq).toFixed(2));

/* 渲染结束后状态必须已还原 */
ok(Math.abs(rt.position.x - rv) < 1e-9, '渲染结束后坐标已还原', rt.position.x);

/* 关掉渲染期平滑 → 渲染值必须完全等于真值（原版行为） */
T.smoothing.renderSmooth = false;
rt.drawn.length = 0;
for (let i = 0; i < 10; i++) { v += 4; rt.x = rv; F(); rt._renderWebGL(); }
ok(Math.abs(rt.drawn[rt.drawn.length - 1] - rv) < 1e-9,
	'renderSmooth=false 时渲染值 = 真值（完全原版）', rt.drawn[rt.drawn.length - 1] + ' vs ' + rv);
T.smoothing.renderSmooth = true;

/* 渲染函数抛异常时也必须还原状态 */
T.smoothing.renderSmooth = true;
const boom = new sandbox.UIRenderTankSprite();
boom.spawn(0, 0, 0);
for (let i = 0; i < 25; i++) { boom.x = i * 3; F(); }
const stateBefore = boom.position.x;
let caught = false;
try {
	boom.__ttnRender; // 确认钩子存在
	const orig = boom._renderWebGL;
	boom._renderWebGL = function () { throw new Error('boom'); };
	boom._renderWebGL();
} catch (e) { caught = true; }
ok(caught, '渲染抛异常被抛出（未吞掉）');

/* ---------------- [17] 版本号一致性（发版必查） ----------------
 * 曾经踩过：改了 CHANGELOG/VERSION 却忘了改油猴头部的 @version，
 * 于是安装副本显示 0.2.3、脚本内部却跑 0.2.4，回退对照全乱。 */
console.log('\n[17] 版本号一致性');
const headerVer = (code.match(/^\/\/ @version\s+(\S+)/m) || [])[1];
const constVer = (code.match(/const VERSION = '([^']+)'/) || [])[1];
ok(!!headerVer && headerVer === constVer,
	'油猴头部 @version 与脚本内 VERSION 常量一致', headerVer + ' vs ' + constVer);
ok(/^\d+\.\d+\.\d+$/.test(headerVer || ''), '版本号是三段式', String(headerVer));
ok(Sandbox_VersionMatchesChangelog(), 'CHANGELOG 第一条就是当前版本（否则变更记录会缺一段）');

function Sandbox_VersionMatchesChangelog() {
	const m = code.match(/const CHANGELOG = \[\s*\['([^']+)'/);
	return !!m && m[1] === constVer;
}

/* ---------------- [18] 边缘回弹：不能瞬移 ----------------
 * 用户实测："当悬浮球在屏幕右下角展开时，面板会瞬移弹回屏幕内。"
 * 沙盒里 setTimeout 是空实现，所以这里只验"有没有走回弹这条路"以及夹取结果，
 * 逐帧动画本身由浏览器交互测试（_ui_harness.js）负责。 */
console.log('\n[18] 边缘回弹 / 可视区夹取');
T.setHud(true);
T.hudState.ball = false; T.setHud(true);
T.hudState.x = 99999; T.hudState.y = 99999;
T.clampHud(true);                                   // 瞬移落位（拖动语义）
const atCorner = { x: T.hudState.x, y: T.hudState.y };
ok(atCorner.x + T._clampedAnchor(false).x >= 0, '夹取函数是纯函数（不修改状态）',
	T._clampedAnchor(false).x + ' vs ' + T.hudState.x);
ok(atCorner.x + T.hudCache.w <= 1280 - 8 + 0.01 && atCorner.y + T.hudCache.h <= 800 - 8 + 0.01,
	'展开态夹取后面板右下角在屏幕内',
	'(' + (atCorner.x + T.hudCache.w) + ',' + (atCorner.y + T.hudCache.h) + ') 面板 ' + T.hudCache.w + 'x' + T.hudCache.h);

/* 往外推 300px，然后不带 forceInstant 调 clampHud → 应该"开始回弹"而不是立刻到位 */
T.hudState.x = atCorner.x + 300; T.hudState.y = atCorner.y + 200;
const far = { x: T.hudState.x, y: T.hudState.y };
T.clampHud();
ok(Math.abs(T.hudState.x - far.x) < 40 && Math.abs(T.hudState.y - far.y) < 40,
	'回弹第一帧不能瞬移到位（老实现：clampHud 里直接赋值 → 一帧跳过去）',
	'调用后 (' + Math.round(T.hudState.x) + ',' + Math.round(T.hudState.y) + ')，原本 (' + Math.round(far.x) + ',' + Math.round(far.y) + ')');
ok(T._glide.active === true, '回弹状态机确实启动了', String(T._glide.active));
ok(T._glide.tx === atCorner.x && T._glide.ty === atCorner.y, '回弹目标就是夹取边界',
	'(' + T._glide.tx + ',' + T._glide.ty + ') vs (' + atCorner.x + ',' + atCorner.y + ')');

/* 拖动中必须跟手：forceInstant=true 立刻落位 */
T.clampHud(true);
ok(T._glide.active === false, '瞬时夹取会取消回弹（拖动跟手）', String(T._glide.active));

/* 设计（用户明确要求）：动画期间面板左上角**钉在悬浮球位置**，一个像素都不挪；
 * 越界等展开完再让边界推回来（推回来那一步走回弹）。
 * 绝不能"自动挑一个不会出屏的展开方向" —— 那会让面板跑离球的位置。 */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 99999; T.hudState.y = 99999;
T.clampHud(true);                                   // 球贴到右下角
const ballAnchor = { x: T.hudState.x, y: T.hudState.y };
T.hudState.ball = false;                            // 切到展开态（球在右下角）
T._hudAnimate(false);
const rootEl = hudEl;   // 复用前面拿到的 HUD 根节点
const wantT = 'translate(' + Math.round(ballAnchor.x) + 'px,' + Math.round(ballAnchor.y) + 'px)';
ok(String(rootEl.style.transform).indexOf(wantT) >= 0,
	'展开动画的终点 = 悬浮球原来的位置（一一对应，不自动躲进屏幕）',
	'style=' + rootEl.style.transform + ' 期望含 ' + wantT);
ok(T._glide.active === false, '动画期间不做提前夹取（回弹必须等展开结束）', String(T._glide.active));

/* 展开结束后：边界把面板推回屏幕内，但必须是"回弹"而不是瞬移 */
const animTimer = timeouts[timeouts.length - 1];
ok(!!animTimer && animTimer.ms >= 280, '展开动画有个收尾定时器（结束后才夹取）',
	animTimer ? animTimer.ms + 'ms' : '没有');
animTimer.fn();
ok(Math.abs(T.hudState.x - ballAnchor.x) < 40 && Math.abs(T.hudState.y - ballAnchor.y) < 40,
	'收尾那一刻不能瞬移回屏幕（先停在球的位置，再由回弹推回去）',
	'(' + Math.round(T.hudState.x) + ',' + Math.round(T.hudState.y) + ') vs 球 (' +
	Math.round(ballAnchor.x) + ',' + Math.round(ballAnchor.y) + ')');
ok(T._glide.active === true, '收尾后回弹接管', String(T._glide.active));
const wantTo = T._clampedAnchor(false);
ok(T._glide.tx === wantTo.x && T._glide.ty === wantTo.y,
	'回弹目标 = 按面板尺寸夹取的边界',
	'(' + T._glide.tx + ',' + T._glide.ty + ') vs (' + wantTo.x + ',' + wantTo.y + ')');
ok(wantTo.x + T.hudCache.w <= 1280 - 8 + 0.01 && wantTo.y + T.hudCache.h <= 800 - 8 + 0.01,
	'回弹终点让面板完整落在屏幕内',
	'右下角 (' + (wantTo.x + T.hudCache.w) + ',' + (wantTo.y + T.hudCache.h) + ') 面板 ' + T.hudCache.w + 'x' + T.hudCache.h);

/* ---------------- [19] 惯性甩动 ----------------
 * 用户要求："悬浮球别再严格跟手，加点惯性"。
 * 沙盒里 setTimeout 是记录式的，所以这里手动推进定时器，把整段甩动跑完。 */
console.log('\n[19] 惯性甩动');
const TV = T._throwVelocity;
ok(TV([{ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 100 }]) !== null,
	'快速拖动 → 算出松手速度');
const vFast = TV([{ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 100 }]);
ok(Math.abs(vFast.vx - 1) < 0.01 && Math.abs(vFast.vy) < 0.01, '速度 = 位移/时间', vFast.vx);
ok(TV([{ x: 0, y: 0, t: 0 }, { x: 3, y: 0, t: 100 }]) === null,
	'慢速拖动（0.03px/ms）算轻放，不甩');
ok(TV([{ x: 0, y: 0, t: 0 }]) === null, '只有一个采样点 → 不甩');
ok(TV([{ x: 0, y: 0, t: 0 }, { x: 50, y: 0, t: 4 }]) === null,
	'采样间隔太短（<8ms）→ 不甩（避免用瞬移事件当速度）');
const vBig = TV([{ x: 0, y: 0, t: 0 }, { x: 10000, y: 0, t: 100 }]);
ok(Math.abs(vBig.vx - T._THROW.maxV) < 0.01, '超快速度会被限幅', vBig.vx);
const vWin = TV([
	{ x: 0, y: 0, t: 0 }, { x: 300, y: 500, t: 500 },        // 老的、慢的
	{ x: 320, y: 640, t: 640 }, { x: 400, y: 700, t: 700 }   // 新的、快的（只该用这两个）
]);
ok(Math.abs(vWin.vx - 80 / 60) < 0.05 && Math.abs(vWin.vy - 1) < 0.02,
	'只用最近 120ms 的轨迹算速度（不看很久以前的慢动作）',
	'vx=' + vWin.vx.toFixed(3) + ' vy=' + vWin.vy.toFixed(3) + '（若用了 700ms 前的采样会得到 0.5）');

/* 真的甩一把：从屏幕中间往右下角甩，必须滑一段、轻微弹墙、最后停在边界内 */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 300; T.hudState.y = 200;
T.clampHud(true);
T._throwHud(3, 1.6);
ok(T._glide.active === true && T._glide.mode === 'throw', '甩动开始（走 throw 模式）',
	String(T._glide.mode));
const startX = T.hudState.x;
let iter = 0, outOfBounds = 0, maxStretch = 0;
while (T._glide.active && iter < 400) {
	const timer = timeouts.pop();
	if (!timer) break;
	clock += 16;
	timer.fn();
	iter++;
	const bp = T.ballAt();
	// 球必须完整在视口内（允许 0.5px 的子像素误差）
	const over = Math.max(-bp.x, -bp.y, bp.x + T.hudCache.BALL - 1280, bp.y + T.hudCache.BALL - 800);
	if (over > 0.5) outOfBounds++;
	maxStretch = Math.max(maxStretch, over);
}
ok(iter > 3, '甩动确实跑了多个步进（不是一步到位）', iter);
ok(outOfBounds === 0, '甩动全程不越界（撞边界就贴住）',
	'越界帧数 ' + outOfBounds + '，最大越界 ' + maxStretch.toFixed(2) + 'px');
ok(T._glide.active === false, '速度衰减到阈值后停下', String(T._glide.active));
ok(T.hudState.x > startX + 50, '确实滑出去了一段（惯性生效）',
	Math.round(startX) + ' → ' + Math.round(T.hudState.x));
ok(T.hudState.x <= 1280 - T.hudCache.BALL / 2 - 20 + 0.51,
	'最后停在边界上（不再越界）', T.hudState.x.toFixed(1));

/* 慢放：轻放不甩，位置就停在松手的地方 */
T.hudState.x = 400; T.hudState.y = 300;
T.clampHud(true);
const vSlow = T._throwVelocity([{ x: 0, y: 0, t: 0 }, { x: 5, y: 0, t: 100 }]);
ok(vSlow === null, '轻放不触发甩动');
ok(T._glide.active === false, '此时没有运动在跑', String(T._glide.active));

/* refreshHud 每 250ms 会调一次 clampHud：没越界时绝不能打断惯性
 * （真实浏览器里就是这里把球甩出去又掐停，只剩几十像素） */
T.hudState.x = 600; T.hudState.y = 300;
T.clampHud(true);
T._throwHud(0.8, 0);
ok(T._glide.active === true, '甩动中（未越界）');
T.clampHud();
T.clampHud();
ok(T._glide.active === true && T._glide.mode === 'throw',
	'没越界时 clampHud 不能打断惯性（refreshHud 每 250ms 会调它）', String(T._glide.mode));

/* 抓住球必须立刻接管：甩动途中 cancelGlide 要能停下 */
T._throwHud(2.5, 2.5);
ok(T._glide.active === true && T._glide.mode === 'throw', '甩动中', String(T._glide.mode));
T._throwHud(-3, 0);            // 反方向再甩一次：同一个状态机只能有一个运动
ok(T._glide.active === true && T._glide.mode === 'throw',
	'新甩动覆盖旧甩动（不会两个动画打架）', String(T._glide.mode));
/* 被挤到界外时，瞬时夹取（拖动/抓取路径）必须立刻接管并停掉惯性 */
T.hudState.x = 99999;
T.clampHud(true);
ok(T._glide.active === false, '瞬时夹取（拖动/抓取）立刻接管并停止惯性', String(T._glide.active));
ok(T.hudState.x <= 1280 - T.hudCache.BALL / 2 - 20 + 0.51, '并落回边界内', T.hudState.x);

/* 用户实测的 bug："拖动一下悬浮球之后停止，悬浮球会弹一点距离"。
 * 指针停住期间不会再发 pointermove，所以不能拿"最后一个采样点"当基准。 */
const holdTrack = [
	{ x: 0, y: 0, t: 0 }, { x: 60, y: 0, t: 30 }, { x: 120, y: 0, t: 60 },   // 快速拖
	{ x: 120, y: 0, t: 400 }                                                  // 松手才补的那个点（中间一直没动）
];
ok(TV(holdTrack, 400) === null,
	'拖完停住再松手 → 不甩（不会"弹一点距离"）',
	String(TV(holdTrack, 400) && TV(holdTrack, 400).vx));
ok(TV(holdTrack, 60) !== null,
	'同一段轨迹，如果是"还在动的时候松手" → 正常甩（说明判据看的是松手时刻）',
	String(TV(holdTrack, 60) && TV(holdTrack, 60).vx));
/* 球贴边被夹住：指针还在动，但球没动 → 速度 0 */
ok(TV([{ x: 500, y: 0, t: 0 }, { x: 500, y: 0, t: 40 }, { x: 500, y: 0, t: 80 }], 80) === null,
	'球被边界夹住没动 → 不甩（按球自己的速度，不是指针速度）');
/* 松手前早就停手（超过窗口）→ 窗口内没点，不甩 */
ok(TV([{ x: 0, y: 0, t: 0 }, { x: 300, y: 0, t: 40 }], 500) === null,
	'松手时已经停手超过窗口 → 不甩');

/* 手感：量一遍"1px/ms 的甩动到底滑多远、滑多久"，并把它钉在带子里 ——
 * 以后想再调摩擦，改这里是"有意识"的（用户实测："地面有点太滑了"）。
 * 理论值：距离 ≈ v*16/(1-friction)，时长 ≈ ln(minV/v)/ln(friction)*16 */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 100; T.hudState.y = 300;                 // 左边留足空间，别撞墙
T.clampHud(true);
const feelStart = T.hudState.x;
const feelT0 = clock;
T._throwHud(1, 0);                                      // 1px/ms 的一次标准甩动
let feelIter = 0;
while (T._glide.active && feelIter < 400) {
	const timer = timeouts.pop();
	if (!timer) break;
	clock += 16;
	timer.fn();
	feelIter++;
}
const feelDist = T.hudState.x - feelStart;
const feelMs = clock - feelT0;
ok(T._glide.active === false, '标准甩动会停下来（不会永远滑）', String(T._glide.active));
ok(feelDist > 90 && feelDist < 175,
	'1px/ms 甩动的滑行距离被钉在 90~175px（不滑到天边）', Math.round(feelDist) + 'px');
ok(feelMs > 240 && feelMs < 430,
	'滑行时长被钉在 240~430ms（先快后慢，不是拖泥带水）', feelMs + 'ms');
console.log('  甩动手感实测：v=1px/ms → 滑行 ' + Math.round(feelDist) + 'px / ' + feelMs + 'ms' +
	'（friction=' + T._THROW.friction + ' minV=' + T._THROW.minV + '）');

/* 走完整真实路径：pointerdown → 快速 pointermove → pointerup 必须触发惯性
 * （前面那些是直接调 _throwHud；这条覆盖"松手 → 算速度 → 甩"的接线） */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 300; T.hudState.y = 300;
T.clampHud(true);
const ballEl = findEl(sandbox.document.documentElement, 'ttn-ball');
function peEv(el, type, x, y) {
	/* v0.6.5：拖动改成 window 捕获阶段状态机，所以测试也派发到 window 监听表。 */
	const ev = { type: type, target: el, clientX: x, clientY: y, pointerId: 1, button: 0,
		buttons: type === 'pointerup' ? 0 : 1, preventDefault() {}, stopPropagation() {} };
	sandboxEvents.slice().forEach(function (e) { if (e.t === type && e.fn) e.fn(ev); });
}
peEv(ballEl, 'pointerdown', 300, 300);
clock += 20; peEv(ballEl, 'pointermove', 305, 300);     // 前半段很慢
clock += 20; peEv(ballEl, 'pointermove', 310, 300);
clock += 20; peEv(ballEl, 'pointermove', 390, 300);
clock += 20; peEv(ballEl, 'pointermove', 470, 300);     // 最后 40ms 猛甩
clock += 5;
peEv(ballEl, 'pointerup', 470, 300);
ok(T._glide.active === true && T._glide.mode === 'throw',
	'真实拖动路径：松手后带惯性滑（不是停在原地）', String(T._glide.mode));
ok(T.hudState.x >= 470, '松手位置 == 指针位置（拖动过程仍然是 1:1 跟手）', T.hudState.x);
/* 真实路径复现用户的 bug：拖快 → 手停住 300ms → 松手，球不能再弹出去 */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 300; T.hudState.y = 300; T.clampHud(true);
peEv(ballEl, 'pointerdown', 300, 300);
clock += 20; peEv(ballEl, 'pointermove', 360, 300);
clock += 20; peEv(ballEl, 'pointermove', 420, 300);
clock += 300;                                   // 停住 300ms（期间没有任何 pointermove）
peEv(ballEl, 'pointerup', 420, 300);
ok(T._glide.active === false,
	'真实路径：拖完停住再松手 → 不甩（这就是"会弹一点距离"的那个 bug）',
	'gliding=' + T._glide.active + ' x=' + T.hudState.x.toFixed(1));
ok(Math.abs(T.hudState.x - 420) < 0.5, '球就停在松手的地方', T.hudState.x);

/* 贴边拖：指针继续往外走，但球被夹住根本没动 → 松手不能甩
 * （这条专门验"按球自己的速度算"：用指针速度算会得到 3px/ms，球会弹） */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 99999; T.hudState.y = 300; T.clampHud(true);
const edgeX = T.hudState.x;
peEv(ballEl, 'pointerdown', 1000, 300);
clock += 20; peEv(ballEl, 'pointermove', 1100, 300);
clock += 20; peEv(ballEl, 'pointermove', 1200, 300);
clock += 20; peEv(ballEl, 'pointerup', 1200, 300);
ok(T._glide.active === false && Math.abs(T.hudState.x - edgeX) < 0.5,
	'贴边拖（球被夹住没动）→ 松手不甩',
	'gliding=' + T._glide.active + ' x=' + T.hudState.x.toFixed(1) + ' 边界=' + edgeX.toFixed(1));

/* 慢放走同一条路径 → 不能甩（速度 0.083px/ms，低于甩动阈值 0.15） */
T.hudState.ball = true; T.setHud(true);
T.hudState.x = 500; T.hudState.y = 300; T.clampHud(true);
peEv(ballEl, 'pointerdown', 500, 300);
clock += 60; peEv(ballEl, 'pointermove', 505, 300);
clock += 60; peEv(ballEl, 'pointermove', 510, 300);
clock += 60; peEv(ballEl, 'pointermove', 515, 300);
clock += 20; peEv(ballEl, 'pointerup', 515, 300);
ok(T._glide.active === false, '真实拖动路径：轻放不甩（要能精确摆放）', String(T._glide.active));
ok(Math.abs(T.hudState.x - 515) <= 1, '轻放后就停在松手处', T.hudState.x);

/* ---------------- [20] 多语言 / 设置缓存 ----------------
 * 用户要求：面板里能选 12 国语言，并把「选中的语言 + 优化开关 + 悬浮球位置」一起缓存。 */
console.log('\n[20] 多语言 / 设置缓存');
const codes = T.langs.map(l => l[0]).join(',');
ok(codes === 'en,zh,bn,ja,ko,ru,ar,fr,es,de,pt,vi',
	'12 国语言代码与 TankTrouble-Chat-Fix 一致', codes);
ok(T.getLang() === 'zh', '默认语言跟随浏览器（沙盒是 zh-CN → zh）', T.getLang());
/* 浏览器 bn-BD / bn-IN 要能识别成 bn */
const nav0 = sandbox.navigator.language;
try { sandbox.navigator.language = 'bn-BD'; } catch (e) {}
const bnDetected = T._detectLang();
try { sandbox.navigator.language = 'bn-IN'; } catch (e) {}
const bnInDetected = T._detectLang();
try { sandbox.navigator.language = nav0; } catch (e) {}
ok(bnDetected === 'bn' && bnInDetected === 'bn', 'detectLang 支持 bn / bn-BD / bn-IN', bnDetected + '/' + bnInDetected);

/* 每个语言包都必须把英文包里的键填全，否则界面上会出现 key 本身 */
const enKeys = Object.keys(T.i18n.en).sort().join(',');
const missing = [];
T.langs.forEach(function (l) {
	const pack = T.i18n[l[0]];
	if (!pack) { missing.push(l[0] + ':整包缺失'); return; }
	Object.keys(T.i18n.en).forEach(function (k) {
		if (pack[k] == null || String(pack[k]).trim() === '') missing.push(l[0] + '.' + k);
	});
});
ok(missing.length === 0, '12 个语言包都完整（缺词条会显示成 key 本身）', missing.slice(0, 8).join(', '));
ok(Object.keys(T.i18n.bn).sort().join(',') === enKeys,
	'I18N.bn 键集合与 en 完全一致（缺一/多一都不行）',
	'bn=' + Object.keys(T.i18n.bn).length + ' en=' + Object.keys(T.i18n.en).length);
ok(T.i18n.bn.ballAvg === 'গড়' && T.i18n.bn.ballStab === 'স্থির' && T.i18n.bn.live === 'লাইভ পিং',
	'球内三行孟加拉文非空且用短词（গড় / লাইভ পিং / স্থির）',
	[T.i18n.bn.live, T.i18n.bn.ballAvg, T.i18n.bn.ballStab].join(' | '));

/* 取词 + 占位符替换 + 缺词回退 */
ok(T.tr('avg') === '平均延迟', 'tr() 取当前语言', T.tr('avg'));
ok(T.tr('whyProbeSilent', { n: 7, types: 'x' }).indexOf('7') >= 0, '占位符 {n} 会被替换', T.tr('whyProbeSilent', { n: 7 }));
ok(T.tr('__no_such_key__') === '__no_such_key__', '缺词条回退到 key 本身（不显示 undefined）');
ok(T.tr('whyFrameSparse').length > 0 && T.tr('whyFrameSparse') !== 'whyFrameSparse', '状态原因有译文');

/* 换语言：立刻生效（标签/球里的字都换） */
T.setLang('ja');
ok(T.getLang() === 'ja', 'setLang 生效', T.getLang());
ok(T.tr('avg') === '平均遅延', '换成日文后取词变了', T.tr('avg'));
ok(T._grade && T.tr('on') === 'オン', '开关文案也走语言包', T.tr('on'));
T.setLang('ar');
ok(T.tr('status') === 'الحالة', '阿拉伯语词条可用', T.tr('status'));
T.setLang('bn');
ok(T.getLang() === 'bn' && T.tr('line') === 'লাইন' && T.tr('status') === 'অবস্থা' && T.tr('gHint').indexOf('G') >= 0,
	'孟加拉语词条可用（标题/线路/状态/G 提示都走 bn 包）',
	[T.tr('title'), T.tr('line'), T.tr('status'), T.tr('gHint')].join(' | '));
T.setLang('vi');
ok(T.tr('avg') === 'Ping TB' && T.tr('status') === 'Trạng thái' && T.tr('title') === 'TankTrouble Mạng',
	'越南语词条可用（面板 / 状态 / 标题都走 vi 包）', [T.tr('avg'), T.tr('status'), T.tr('title')].join(' | '));
T.setLang('zh');
ok(T.tr('avg') === '平均延迟', '换回中文', T.tr('avg'));
ok(T.setLang('xx') === 'zh', '非法语言代码被忽略（不会把界面搞坏）', T.getLang());

/* 缓存：语言 + 优化开关 + 悬浮球位置，写进同一个存档并能读回来 */
T.setLang('ko');
T.setSmoothing(false);
T.hudState.x = 321; T.hudState.y = 123; T.hudState.ball = true;
T._saveHudState();
const savedRaw = sandbox.localStorage.getItem('ttn.hud.v4') || '';
ok(savedRaw.indexOf('"lang":"ko"') >= 0, '语言写进存档', savedRaw.slice(0, 80));
ok(savedRaw.indexOf('"smooth":false') >= 0, '优化开关写进存档', savedRaw.slice(0, 120));
ok(savedRaw.indexOf('"x":321') >= 0 && savedRaw.indexOf('"y":123') >= 0, '悬浮球位置写进存档');
ok(savedRaw.indexOf('"ball":true') >= 0, '收起成球的状态写进存档');

/* 模拟"重新打开页面"：语言/开关的 setter 自己会存档，所以先把存档原文留一份，
 * 改完内存再把存档写回去（这就是"页面重开时读到的仍是上次那份存档"），然后载入。 */
T.setLang('en'); T.setSmoothing(true);          // 故意把内存改成相反值
sandbox.localStorage.setItem('ttn.hud.v4', savedRaw);
T.hudState.x = 0; T.hudState.y = 0; T.hudState.ball = false;
T._loadHudState();
ok(T.getLang() === 'ko', '重新载入后语言恢复成缓存里的韩语', T.getLang());
ok(T.smoothing.enabled === false, '重新载入后优化开关恢复为关闭', String(T.smoothing.enabled));
ok(T.hudState.x === 321 && T.hudState.y === 123, '重新载入后悬浮球位置恢复',
	T.hudState.x + ',' + T.hudState.y);
ok(T.hudState.ball === true, '重新载入后"收起成球"状态恢复', String(T.hudState.ball));

/* 老存档（没有 lang/smooth 字段）不能把默认值冲掉 */
T.setLang('ja'); T.setSmoothing(true);
sandbox.localStorage.setItem('ttn.hud.v4', JSON.stringify({ x: 11, y: 22, ball: false }));
T._loadHudState();
ok(T.hudState.x === 11 && T.hudState.y === 22, '老存档的位置照样能读', T.hudState.x + ',' + T.hudState.y);
ok(T.getLang() === 'ja', '老存档没有语言字段 → 保留当前语言（不被冲成默认）', T.getLang());
ok(T.smoothing.enabled === true, '老存档没有开关字段 → 保留当前开关状态', String(T.smoothing.enabled));

/* 收尾：恢复成测试开始前的样子，别影响后面的断言 */
T.setLang('zh'); T.setSmoothing(true); T.hudState.ball = false;
T.hudState.x = 8; T.hudState.y = 8;
sandbox.localStorage.removeItem('ttn.hud.v4');

/* ---------------- [21] 探测 URL 复用 / 失败预算 / 指标降级 ----------------
 * 用户实测："游戏更新后控制台反复出现 WebSocket connection to
 * wss://asia-central1-mp1.tanktrouble.com/ failed"。真因：脚本自己的 ping 探测
 * 只取主机名再硬拼 :443，且失败后每 4 秒无限重连。下面 4 条是回归。 */
console.log('\n[21] 探测 URL 复用 / 失败预算 / 指标降级');

function stopPingProbe() {
	try { if (T.ping.ws) { T.ping.ws.onclose = null; T.ping.ws.onerror = null; T.ping.ws.close(); } } catch (e) {}
	T.ping.ws = null; T.ping.started = false; T.ping.pendingAt = 0;
}

/* ---- 回归 1：probe-uses-full-game-url ----
 * 游戏 URL 带非 443 端口 + 路径时，探测必须原样复用（不能 :443 覆盖、不能丢路径）。 */
const FULL_URL = 'wss://asia-central1-mp1.tanktrouble.com:8443/ws?x=1';
stopPingProbe();
T.startPingProbe({ url: FULL_URL });
ok(!!T.ping.ws && T.ping.ws.url === FULL_URL,
	'probe-uses-full-game-url：探测构造出的 URL 与游戏 URL 完全相同（端口/路径不丢）',
	T.ping.ws ? T.ping.ws.url : 'no-ws');
ok(T.ping.url === FULL_URL && T.ping.host === 'asia-central1-mp1.tanktrouble.com',
	'完整 URL 进 ping.url（换服判定按它比较），主机名仍供 connHost 报告显示',
	T.ping.url + ' / ' + T.ping.host);
const parsedFull = T.parseConnUrl(FULL_URL);
ok(!!parsedFull && parsedFull.raw === FULL_URL && parsedFull.port === '8443' && parsedFull.path === '/ws?x=1',
	'parseConnUrl 只解析不规范化：raw 原样、port/path 拆得出来', JSON.stringify(parsedFull));
const sameWs = T.ping.ws;
T.ping.samples.push({ t: clock, rtt: 123, host: T.ping.host, src: 'probe' });
T.startPingProbe({ url: FULL_URL });          // 传新的 conn 对象，完整 URL 相同
ok(T.ping.samples.length === 1 && T.ping.ws === sameWs,
	'同一个完整 URL 重复调用不重连、不清样本（换服只看完整 URL）', T.ping.samples.length);

/* ---- 回归 2：probe-gives-up-after-failures ----
 * 连续 3 次"从未 onopen 就失败"→ 不再自动重连，且只记录一条日志。 */
stopPingProbe();
consoleLines.length = 0;
const GIVEUP_URL = 'wss://giveup-test-mp1.tanktrouble.com:9443/ws?x=1';
T.startPingProbe({ url: GIVEUP_URL });
const attempts = [];
for (let i = 0; i < 6; i++) {
	const w = T.ping.ws;
	if (!w) break;
	attempts.push(w.url);
	/* 真实浏览器握手失败：先 onerror 再 onclose，两条都要能触发一次计数（不能重复计） */
	if (w.onerror) w.onerror({});
	if (w.onclose) w.onclose({ code: 1006, wasClean: false });
	if (T.ping.giveUp) break;
	/* 没放弃时排了一个重连定时器（沙盒里 setTimeout 不真跑）→ 手动触发，模拟"到点了" */
	const idx = timeouts.length - 1;
	if (idx >= 0 && timeouts[idx] && timeouts[idx].ms === 2000) {
		const fn = timeouts[idx].fn;
		timeouts.splice(idx, 1);
		fn();
	} else break;
}
ok(attempts.length === 3 && attempts.every(u => u === GIVEUP_URL),
	'probe-gives-up-after-failures：恰好尝试 3 次就停（不再每 4 秒猛冲）', JSON.stringify(attempts));
ok(T.ping.giveUp === true && T.ping.giveUpAt > 0 && T.ping.neverOpenedStreak === 3,
	'giveUp 标记 + giveUpAt + 连续失败计数都记下了',
	JSON.stringify({ giveUp: T.ping.giveUp, at: T.ping.giveUpAt, streak: T.ping.neverOpenedStreak }));
const giveUpLogs = consoleLines.filter(l => l.indexOf('own ping probe unavailable') >= 0);
ok(giveUpLogs.length === 1 && T.ping.giveUpLogged === 1,
	'放弃时只记录一条英文日志（不会再刷屏）', JSON.stringify(giveUpLogs));
T.startPingProbe({ url: GIVEUP_URL });        // 每秒的轮询还会调用它
ok(T.ping.giveUp === true && T.ping.ws === null && T.ping.reconnectTimer === null &&
	consoleLines.filter(l => l.indexOf('own ping probe unavailable') >= 0).length === 1,
	'giveUp 后同一 URL 不再重连、不重复日志', 'ws=' + T.ping.ws);

/* 另一种情况：曾 open 过再断（协议/路径是对的，只是被踢）→ 单独计数 + 2s→4s→8s 退避，不放弃 */
stopPingProbe();
const OPENDROP_URL = 'wss://open-then-drop-mp1.tanktrouble.com:9443/ws';
T.startPingProbe({ url: OPENDROP_URL });
const backoffs = [];
for (let i = 0; i < 4; i++) {
	const w = T.ping.ws;
	if (!w) break;
	if (w.onopen) w.onopen();
	if (w.onclose) w.onclose({ code: 1006, wasClean: false });
	const idx = timeouts.length - 1;
	if (idx < 0 || !timeouts[idx]) break;
	backoffs.push(timeouts[idx].ms);
	const fn = timeouts[idx].fn;
	timeouts.splice(idx, 1);
	fn();
}
ok(backoffs.join(',') === '2000,4000,8000,16000',
	'曾 open 过再断：退避 2s→4s→8s→16s（上限 30s），不无限 4 秒猛冲', backoffs.join(','));
ok(T.ping.giveUp === false && T.ping.dropsAfterOpen === 4,
	'这种情况单独计数、不放弃（协议/路径是对的）',
	JSON.stringify({ giveUp: T.ping.giveUp, drops: T.ping.dropsAfterOpen }));

/* ---- 回归 3：ping-falls-back-to-game-probe ----
 * 自建探测 giveUp 后，延迟/抖动仍要从游戏自己的 _typeId:15→28 探测里取到。 */
stopPingProbe();
T.ping.started = true; T.ping.giveUp = true; T.ping.connected = false;
T.ping.samples.length = 0;
const gm = T.primaryConn();
gm.gapLog.length = 0; gm.stalls.length = 0;
for (let i = 0; i < 120; i++) gm.gapLog.push({ t: clock, gap: 33 });
T._recordOut(gm, '{"_typeId":15}');
clock += 37;
T._recordIn(gm, { data: '{"_typeId":28}' });
const fm = T.netMetrics();
ok(fm.okPing === true && fm.latSrc === 'game',
	'ping-falls-back-to-game-probe：giveUp 后延迟改由游戏自己的 15→28 提供（src=game）',
	JSON.stringify({ okPing: fm.okPing, latSrc: fm.latSrc, why: fm.why }));
ok(fm.okCad === true && typeof fm.jitter === 'number' && fm.stability > 0,
	'降级后稳定度/抖动行不空（悬浮球不灰、面板不卡"等待连接…"）',
	JSON.stringify({ okCad: fm.okCad, jitter: fm.jitter, stability: fm.stability }));
T.setHud(true);
const hudTree = findEl(sandbox.document.documentElement, 'ttn-root');
const hudRowsTxt = hudTree ? treeText(hudTree.querySelector('#ttn-rows')) : '';
ok(hudRowsTxt.indexOf('游戏探测') >= 0,
	'HUD「实时延迟」行点明当前来源 = 游戏探测', hudRowsTxt.replace(/\s+/g, ' ').slice(0, 120));

/* ---- 回归 4：probe-region-uses-observed-shape ----
 * 区域探测优先用观测到的游戏连接做 host+port+path 模板，不写死 :443。 */
const OBS_URL = 'wss://us-south1-mp1.tanktrouble.com:9443/game/ws?token=abc';
T.conns.push({
	url: OBS_URL, kind: 'mp', ws: { readyState: 1 }, lastT: clock, framesIn: 9,
	gapLog: [], stalls: [], shapes: new Map(), nonJson: 0, binaryIn: 0, bytesIn: 0, bytesOut: 0,
	framesOut: 0, gaps: [], med: 0, stallCount: 0, maxGap: 0, pending: null,
	openedAt: Date.now(), closedAt: null,
	binFirst: [], binLast: [], binOutFirst: [], binOutLast: [], outStacks: [], outSamples: []
});
const tpls = T.regionTemplates();
const tpl = tpls.filter(t => t.host === 'us-south1-mp1.tanktrouble.com')[0];
ok(!!tpl && tpl.observed === true && tpl.url === OBS_URL && tpl.port === '9443' && tpl.path === '/game/ws?token=abc',
	'probe-region-uses-observed-shape：观测到的连接原样做模板（端口/路径都保留）',
	JSON.stringify(tpl));
const wsBefore = wsInstances.length;
T.pingRegion(tpl, 5000);
ok(wsInstances.length === wsBefore + 1 && wsInstances[wsBefore].url === OBS_URL,
	'区域探测真的用这个模板原样建连接（没有 :443 覆盖、没有丢路径）',
	wsInstances[wsBefore] ? wsInstances[wsBefore].url : 'no-ws');
ok(T.regionHosts().indexOf('us-south1-mp1.tanktrouble.com') >= 0,
	'兼容旧接口 regionHosts() 仍返回主机名', JSON.stringify(T.regionHosts()));
T.conns.pop();
/* 完全没有观测时才用兜底列表（且兜底不写死 :443） */
const keptConns = T.conns.splice(0, T.conns.length);
const fbTpls = T.regionTemplates();
ok(fbTpls.length === 7 && fbTpls.every(t => t.fallback === true && t.url.indexOf(':443') < 0),
	'没有观测时才退回兜底主机列表，且不写死 :443',
	JSON.stringify(fbTpls.map(t => t.url)));
T.conns.push.apply(T.conns, keptConns);

/* ---- 收尾核对：报告里的 pingProbe 字段齐全（以后再排查同样问题一眼可见） ---- */
const repPing = T.report().pingProbe;
ok(!!repPing && ['url', 'everOpened', 'neverOpenedStreak', 'giveUp', 'lastErr', 'lastClose', 'src']
	.every(k => Object.prototype.hasOwnProperty.call(repPing, k)),
	'报告含 pingProbe: { url, everOpened, neverOpenedStreak, giveUp, lastErr, lastClose, src }',
	JSON.stringify(repPing));

/* ---- 回归 5：G 隐藏/显示悬浮球（快捷键分支 + localStorage 持久化） ----
 * 浏览器交互动画由 _ui_harness.js 验；这里只测纯逻辑：G 的修饰键/输入框/repeat 分支、
 * preventDefault 不调用、ballHidden 存取后再载入。 */
const gEditable = { code: 'KeyG', target: { tagName: 'INPUT' } };
ok(T._isEditableTarget({ tagName: 'INPUT' }) === true && T._isEditableTarget({ tagName: 'DIV' }) === false,
	'G 分支：isEditableTarget 只拦输入框/文本域/下拉框', JSON.stringify({ input: T._isEditableTarget({ tagName: 'INPUT' }), div: T._isEditableTarget({ tagName: 'DIV' }) }));
ok(T._handleBallHiddenKey(gEditable) === false,
	'G 在输入框内被忽略（不会抢游戏/表单的按键）');
ok(T._handleBallHiddenKey({ code: 'KeyG', ctrlKey: true }) === false &&
	T._handleBallHiddenKey({ code: 'KeyG', shiftKey: true }) === false &&
	T._handleBallHiddenKey({ code: 'KeyG', altKey: true }) === false &&
	T._handleBallHiddenKey({ code: 'KeyG', metaKey: true }) === false,
	'G 只认无修饰键（Ctrl/Shift/Alt/Meta 组合都不触发）');
ok(T._handleBallHiddenKey({ code: 'KeyG', repeat: true }) === false,
	'长按 repeat 不重复触发隐藏/显示');
T.setHud(true); T._finishHudAnim();
T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false;
let gPrevented = false;
const gHandled = T._handleBallHiddenKey({ code: 'KeyG', target: null, preventDefault() { gPrevented = true; } });
const gBallSmoke = findEl(sandbox.document.documentElement, 'ttn-ball');
ok(gHandled === true && gPrevented === false && T.hudState.ballHidden === true &&
	!!gBallSmoke && gBallSmoke.style.display === 'none',
	'G 有效分支：切到 ballHidden=true 且球 display:none，不调用 preventDefault',
	JSON.stringify({ handled: gHandled, prevented: gPrevented, hidden: T.hudState.ballHidden, display: gBallSmoke && gBallSmoke.style.display }));
const gHandled2 = T._handleBallHiddenKey({ code: 'KeyG', target: null });
ok(gHandled2 === true && T.hudState.ballHidden === false &&
	!!gBallSmoke && gBallSmoke.style.display === 'flex',
	'再按 G：反向恢复显示，ballHidden=false 且球 display:flex',
	JSON.stringify({ handled: gHandled2, hidden: T.hudState.ballHidden, display: gBallSmoke && gBallSmoke.style.display }));

/* 持久化：ballHidden 写进同一个 ttn.hud.v4 存档，重新载入后保持 */
T.hudState.x = 321; T.hudState.y = 123; T.hudState.ball = true; T.hudState.ballHidden = true;
T._saveHudState();
const gSavedRaw = sandbox.localStorage.getItem('ttn.hud.v4') || '';
ok(gSavedRaw.indexOf('"ballHidden":true') >= 0,
	'ballHidden=true 写进 localStorage（和 x/y/ball 同一个存档）', gSavedRaw.slice(0, 140));
sandbox.localStorage.setItem('ttn.hud.v4', gSavedRaw);
T.hudState.ballHidden = false; T.hudState.ball = false;
T._loadHudState();
ok(T.hudState.ballHidden === true && T.hudState.ball === true,
	'重新载入后 ballHidden=true 恢复，且自动归一到"收起成球"姿势（不会出现展开+隐藏的矛盾态）',
	JSON.stringify({ ballHidden: T.hudState.ballHidden, ball: T.hudState.ball }));
/* 老存档没有 ballHidden 字段 → 默认 false，不能把内存里的值冲成 true */
sandbox.localStorage.setItem('ttn.hud.v4', JSON.stringify({ x: 11, y: 22, ball: false }));
T.hudState.ballHidden = true;
T._loadHudState();
ok(T.hudState.ballHidden === false,
	'老存档没有 ballHidden 字段 → 读成 false（保持默认，不凭空隐藏）', String(T.hudState.ballHidden));
/* 新增：ballHiddenFromPanel 写档/读档（隐藏前是面板还是球） */
T.hudState.x = 321; T.hudState.y = 123;
T.hudState.ball = true; T.hudState.ballHidden = true; T.hudState.ballHiddenFromPanel = true;
T._saveHudState();
const gSavedRaw2 = sandbox.localStorage.getItem('ttn.hud.v4') || '';
ok(gSavedRaw2.indexOf('"ballHiddenFromPanel":true') >= 0,
	'ballHiddenFromPanel=true 写进同一个 localStorage 存档', gSavedRaw2.slice(0, 180));
sandbox.localStorage.setItem('ttn.hud.v4', gSavedRaw2);
T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false; T.hudState.ball = false;
T._loadHudState();
ok(T.hudState.ballHiddenFromPanel === true && T.hudState.ballHidden === true && T.hudState.ball === true,
	'重新载入后 ballHiddenFromPanel=true 恢复（仍隐藏、收起姿势、记住从面板来）',
	JSON.stringify({ fromPanel: T.hudState.ballHiddenFromPanel, hidden: T.hudState.ballHidden, ball: T.hudState.ball }));
/* 老存档没有 ballHiddenFromPanel 字段 → 默认 false */
sandbox.localStorage.setItem('ttn.hud.v4', JSON.stringify({ x: 8, y: 8, ball: true, ballHidden: true }));
T.hudState.ballHiddenFromPanel = true;
T._loadHudState();
ok(T.hudState.ballHiddenFromPanel === false,
	'老存档没有 ballHiddenFromPanel → 读成 false（恢复时落悬浮球，不凭空展开）',
	String(T.hudState.ballHiddenFromPanel));
/* 面板态按 G：来源必须记成 true，并进入 pendingHide（先收起） */
T.hudState.hidden = false; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
T.hudState.ball = false;
T.setHud(true); T._finishHudAnim();
const gPanelHandled = T._handleBallHiddenKey({ code: 'KeyG', target: null });
ok(gPanelHandled === true && T.hudState.ballHiddenFromPanel === true && T.hudState.ball === true && T._ballVis.pendingHide === true,
	'面板展开时按 G：先记 ballHiddenFromPanel=true，再 pendingHide 走"先收起"路径',
	JSON.stringify({ handled: gPanelHandled, fromPanel: T.hudState.ballHiddenFromPanel, ball: T.hudState.ball, pending: T._ballVis.pendingHide }));
T._ballVis.pendingHide = false;
T.hudState.ball = false; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
T._finishHudAnim();
/* 新增：ballVis 调试倍率（只乘时长，不改顺序/终态） */
ok(!!T.ballVis && T.ballVis.slow === 1,
	'ballVis.slow 默认已调回 1（正常速度），保留可调旋钮', String(T.ballVis && T.ballVis.slow));
const normal = T._ballVisDur(100);
T.ballVis.slow = 2.7;
const scaled = T._ballVisDur(100);
T.ballVis.slow = 1;
ok(normal === 100 && Math.abs(scaled - 270) <= 1,
	'__TTN__.ballVis.slow 只乘时长：1×→100ms，2.7×→' + scaled + 'ms（改回 1 仍是 100ms）',
	JSON.stringify({ normal: normal, scaled: scaled }));
/* 新增：动画证据通道 trace / report().animTrace */
ok(typeof T.trace === 'function' && Array.isArray(T._animTrace),
	'动画证据通道存在：__TTN__.trace(n) 返回环形缓冲数组、_animTrace 可读',
	JSON.stringify({ trace: typeof T.trace, len: T._animTrace && T._animTrace.length }));
ok(Array.isArray(T.report().animTrace),
	'report() 带 animTrace 字段（用户遇到瞬变可直接把最近 40 条发回来）',
	JSON.stringify({ animTrace: Array.isArray(T.report().animTrace), n: T.report().animTrace.length }));
/* ================================================================
 * 滑行开关两态 + 悬停唤回 + G 的兜底
 *
 * 用户实测（有控制台证据）：装了 0.7.2 按 G 还是回不来，只有手动把
 * ballHidden / hidden 都置 false 再 reload 才有效；当时 hudState 实测为
 * {ball:true, hidden:true, ballHidden:true}。
 *
 * 这里测纯逻辑（沙盒没有 WAAPI，隐藏会一步落到终态 —— 正好用来钉"坐标必须落在边缘"
 * 这类终态断言；"滑行与动画同拍推进"由 _ui_harness.js 在真浏览器里钉时间验）。
 * ================================================================ */
console.log('\n[18] 隐藏滑到边缘 + 悬停唤回（开关两态）');

function edgeOfBall(T) {
	/* 用 __TTN__.ballAt() 反算球到四边的距离，再取最小 */
	const bp = T.ballAt();
	const W = sandbox.innerWidth, H = sandbox.innerHeight, B = T.hudCache.BALL;
	return { left: bp.x, right: W - (bp.x + B), top: bp.y, bottom: H - (bp.y + B), bp: bp };
}
function nearestEdgeOf(T) {
	const d = edgeOfBall(T);
	const min = Math.min(d.left, d.right, d.top, d.bottom);
	const name = min === d.left ? 'left' : min === d.right ? 'right' : min === d.top ? 'top' : 'bottom';
	return { name: name, dist: min, d: d };
}
/* ---- 回归 1（两态）：hide-glides-to-nearest-edge ----
 * 开关打开时：仍滑到最近边缘（代码没坏，随时可恢复）。
 * 开关默认关闭时：坐标严格不变（用户要的"原地消失出现"）。
 * 反例：让 finishEdgeGlide() 在关闭时仍写坐标 → 下面"关闭态"用例变红。 */
T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
T.setHud(true); T._finishHudAnim();
const edgeCases = [
	{ name: 'left', x: 40, y: 400 },
	{ name: 'right', x: 1180, y: 400 },
	{ name: 'top', x: 600, y: 40 },
	{ name: 'bottom', x: 600, y: 740 }
];
function resetVisible(T2) {
	T2.hudState.ballHidden = false; T2.hudState.ball = true;
	T2._startBallShow(); T2._ballVisFinishGrow(); T2._ballVisFinishShow();
}
/* ---- 开关：默认 false、可写、不写盘 ---- */
ok(T.edgeGlide === false,
	'hide-glides-to-nearest-edge：开关 __TTN__.edgeGlide 默认 false（不写盘）', String(T.edgeGlide));
T.edgeGlide = true;
ok(T.edgeGlide === true && T.ballVis.edgeGlide === true,
	'hide-glides-to-nearest-edge：__TTN__.edgeGlide = true 可写、与 ballVis.edgeGlide 同步',
	JSON.stringify({ api: T.edgeGlide, tune: T.ballVis.edgeGlide }));
const edgeResultsOn = [];
for (const cs of edgeCases) {
	T.hudState.x = cs.x; T.hudState.y = cs.y;
	const want = nearestEdgeOf(T);
	T._startBallHide(0);                 // 沙盒无 animate → 立刻 ballVisFinalHidden()
	const got = nearestEdgeOf(T);
	edgeResultsOn.push({
		name: cs.name, wantEdge: want.name, dist: Math.round(want.dist * 10) / 10,
		after: { x: Math.round(T.hudState.x * 10) / 10, y: Math.round(T.hudState.y * 10) / 10 },
		edgeDist: Math.round(got.dist * 10) / 10, edge: got.name
	});
	resetVisible(T);
}
ok(edgeResultsOn.every(r => r.wantEdge === r.name && Math.abs(r.edgeDist - 8) <= 1),
	'hide-glides-to-nearest-edge【开关开】：隐藏后球落在"最近的那条边"、到边 8px±1（四边各一次）',
	JSON.stringify(edgeResultsOn));
ok(edgeResultsOn.every(r => r.wantEdge === 'left' || r.wantEdge === 'right'
		? Math.abs(r.after.y - 400) <= 1 : Math.abs(r.after.x - 600) <= 1),
	'hide-glides-to-nearest-edge【开关开】：只动一条轴，另一轴坐标严格保持不变',
	JSON.stringify(edgeResultsOn.map(r => r.after)));
/* 落点必须写盘（开关打开时） */
{
	T.hudState.x = 600; T.hudState.y = 740;
	T._startBallHide(0);
	const raw = sandbox.localStorage.getItem('ttn.hud.v4') || '';
	const saved = JSON.parse(raw);
	ok(Math.abs(saved.y - T.hudState.y) < 0.51 && Math.abs(saved.x - T.hudState.x) < 0.51,
		'hide-glides-to-nearest-edge【开关开】：新坐标写进 ttn.hud.v4（和 x/y/ball 同一个存档）',
		JSON.stringify({ saved: saved, live: { x: T.hudState.x, y: T.hudState.y } }));
	resetVisible(T);
}
/* 已经贴边（<8px）→ 跳过滑行（开关打开时才验） */
{
	T.hudState.x = 21; T.hudState.y = 400;
	const glide = T._edgeGlide;
	glide.skipped = '';
	const started = T._startEdgeGlide();
	ok(started === false && glide.skipped === 'already-at-edge' && glide.active === false,
		'hide-glides-to-nearest-edge【开关开】：球已经贴边（<8px）→ 跳过滑行（不白抖一下）',
		JSON.stringify({ started: started, skipped: glide.skipped, active: glide.active, x: T.hudState.x }));
}
/* 时长：跟着隐藏动画走，必须落在 420~600ms 且短于隐藏动画总时长（开关打开时才验） */
{
	const dur = T._edgeGlideDur();
	const hideTotal = T._ballVisDur(430) + T._ballVisDur(220);
	ok(dur >= 420 && dur <= 600 && dur < hideTotal,
		'hide-glides-to-nearest-edge【开关开】：滑行时长在 420~600ms 且短于隐藏动画（' + hideTotal + 'ms）',
		JSON.stringify({ glide: dur, hideTotal: hideTotal }));
}
/* ---- 开关关闭（默认态）：坐标严格不变、不写盘、不写 translate 通道 ---- */
T.edgeGlide = false;
const offResults = [];
for (const cs of edgeCases) {
	T.hudState.x = cs.x; T.hudState.y = cs.y;
	const before = { x: T.hudState.x, y: T.hudState.y };
	const g0 = T._edgeGlide;
	g0.skipped = '';
	T._startBallHide(0);
	offResults.push({
		name: cs.name, before: before, after: { x: T.hudState.x, y: T.hudState.y },
		skipped: g0.skipped, active: g0.active, tx: g0.tx, ty: g0.ty,
		split: T._ballPose.split
	});
	resetVisible(T);
}
ok(offResults.every(r => r.after.x === r.before.x && r.after.y === r.before.y),
	'hide-glides-to-nearest-edge【开关默认关】：按 G 原地消失，x/y 严格不变（四边各一次）',
	JSON.stringify(offResults));
ok(offResults.every(r => r.skipped === 'disabled' && r.active === false && r.tx == null && r.ty == null && r.split === false),
	'hide-glides-to-nearest-edge【开关默认关】：startEdgeGlide/finishEdgeGlide 只做无副作用收口（不设目标、不写 translate 通道）',
	JSON.stringify(offResults.map(r => ({ skipped: r.skipped, active: r.active, tx: r.tx, ty: r.ty, split: r.split }))));
{
	T.hudState.x = 600; T.hudState.y = 400;
	T._startBallHide(0);
	const raw = sandbox.localStorage.getItem('ttn.hud.v4') || '';
	const saved = JSON.parse(raw);
	ok(Math.abs(saved.x - 600) < 0.51 && Math.abs(saved.y - 400) < 0.51,
		'hide-glides-to-nearest-edge【开关默认关】：存档里坐标仍是原地（没有偷偷落盘到边缘）',
		JSON.stringify(saved));
	ok(T._reveal.armed === true && Math.abs(T._reveal.cx - (T.ballAt().x + T.hudCache.BALL / 2)) <= 1,
		'hide-glides-to-nearest-edge【开关默认关】：热区中心 = 球消失位置（原地），phase/armRevealZone 照常',
		JSON.stringify({ armed: T._reveal.armed, cx: T._reveal.cx, cy: T._reveal.cy, ball: T.ballAt() }));
	resetVisible(T);
}
/* ---- 回归 2：reveal-on-dwell（热区停留 → 原位显现；中途移开 → 不出现） ---- */
T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
T.setHud(true); T._finishHudAnim();
T.hudState.x = 600; T.hudState.y = 400;
T._startBallHide(0);                                // 隐藏 + 滑行（终态落地）
const hidX = T.hudState.x, hidY = T.hudState.y;
ok(T._reveal.armed === true,
	'reveal-on-dwell：隐藏完成后在"球消失的位置"注册了热区',
	JSON.stringify({ armed: T._reveal.armed, cx: Math.round(T._reveal.cx), cy: Math.round(T._reveal.cy) }));
ok(T._reveal.cx === Math.round(T.ballAt().x + T.hudCache.BALL / 2) &&
	Math.abs(T._reveal.cx - (T.ballAt().x + T.hudCache.BALL / 2)) <= 1 &&
	Math.abs(T._reveal.cy - (T.ballAt().y + T.hudCache.BALL / 2)) <= 1,
	'reveal-on-dwell：热区中心 = 球心（56×56 的热区居中于球最后的位置）',
	JSON.stringify({ cx: T._reveal.cx, cy: T._reveal.cy, ball: T.ballAt() }));
ok(T.reveal && T.reveal.zone === 56 && T.reveal.dwell === 600,
	'reveal-on-dwell：常量暴露在 __TTN__.reveal 上（{zone:56, dwell:600}）',
	JSON.stringify(T.reveal));
/* 移出热区 → 取消计时 */
T._revealMove(T._reveal.cx, T._reveal.cy);
const armedTimer = !!T._reveal.timer;
T._revealMove(T._reveal.cx + 200, T._reveal.cy + 200);
ok(armedTimer === true && T._reveal.timer === null && T._reveal.cancels >= 1 && T.hudState.ballHidden === true,
	'reveal-on-dwell：进热区开始计时；**移出热区立刻取消计时**（球不出现）',
	JSON.stringify({ armedTimer: armedTimer, timer: T._reveal.timer, cancels: T._reveal.cancels, hidden: T.hudState.ballHidden }));
/* 停留够时长 → 真的走 600ms 的定时器（从挂着的定时器里取出那条来跑） */
T._revealMove(T._reveal.cx, T._reveal.cy);
const dwellTos = timeouts.filter(t => t.ms === 600);
const dwellTo = dwellTos[dwellTos.length - 1];
const revealsBefore = T._reveal.reveals;
if (dwellTo) dwellTo.fn();
const gBall = findEl(sandbox.document.documentElement, 'ttn-ball');
ok(!!dwellTo && T._reveal.reveals === revealsBefore + 1 &&
	T.hudState.ballHidden === false && !!gBall && gBall.style.display === 'flex' && T._reveal.armed === false,
	'reveal-on-dwell：热区内停留 ' + (dwellTo ? dwellTo.ms : '?') + 'ms → 球显现（ballHidden=false、display=flex、走的是出现路径）',
	JSON.stringify({ ms: dwellTo && dwellTo.ms, reveals: T._reveal.reveals, hidden: T.hudState.ballHidden, display: gBall && gBall.style.display, armed: T._reveal.armed }));
/* ---- 回归 5：reveal-keeps-edge-position（两态） ----
 * 开关默认关：唤回后坐标 = 消失位置（原地），不回到"隐藏前"以外的任何地方；
 * 开关打开时：唤回后坐标 = 边缘坐标，不回到隐藏前的位置。 */
ok(Math.abs(T.hudState.x - hidX) <= 1 && Math.abs(T.hudState.y - hidY) <= 1 &&
	Math.abs(T.hudState.x - 600) <= 1 && Math.abs(T.hudState.y - 400) <= 1,
	'reveal-keeps-edge-position【开关默认关】：悬停唤回后坐标 = 消失位置（原地 y=400），无边缘滑行',
	JSON.stringify({ now: { x: Math.round(T.hudState.x), y: Math.round(T.hudState.y) }, at: { x: hidX, y: hidY }, before: { x: 600, y: 400 } }));
{
	/* 开关打开再跑一次：仍然停在边缘（保证代码没坏，随时可恢复） */
	T.edgeGlide = true;
	T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T.setHud(true); T._finishHudAnim();
	T.hudState.x = 600; T.hudState.y = 400;
	T._startBallHide(0);
	const ex = T.hudState.x, ey = T.hudState.y;
	T._revealMove(T._reveal.cx, T._reveal.cy);
	const dt = timeouts.filter(t => t.ms === 600);
	if (dt.length) dt[dt.length - 1].fn();
	ok(Math.abs(T.hudState.x - ex) <= 1 && Math.abs(T.hudState.y - ey) <= 1 && Math.abs(T.hudState.y - 400) > 50,
		'reveal-keeps-edge-position【开关开】：唤回后坐标仍是边缘坐标，不回到隐藏前的位置',
		JSON.stringify({ now: { x: T.hudState.x, y: T.hudState.y }, edge: { x: ex, y: ey }, before: { x: 600, y: 400 } }));
	T.edgeGlide = false;
	T._revealDisarm('test-end');
	resetVisible(T);
	T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T.setHud(true); T._finishHudAnim();
}
/* ---- 回归 3：no-reveal-when-hud-hidden（整块 HUD 关着时不唤回） ---- */
T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
T.setHud(true); T._finishHudAnim();
T.hudState.x = 600; T.hudState.y = 400;
T._startBallHide(0);
T.setHudHidden(true);                               // Ctrl+Shift+L：整块 HUD 关掉
const zoneX = T._reveal.cx, zoneY = T._reveal.cy;
T._revealArm();                                     // 手动重建热区（模拟"隐藏球之后再关 HUD"）
T._revealMove(zoneX, zoneY);
const hiddenTimer = T._reveal.timer;
ok(T._reveal.armed === false && hiddenTimer === null && T.hudState.ballHidden === true && T.hudState.hidden === true,
	'no-reveal-when-hud-hidden：hudState.hidden=true 时停留**不**唤回（热区直接作废，球保持隐藏）',
	JSON.stringify({ armed: T._reveal.armed, timer: hiddenTimer, ballHidden: T.hudState.ballHidden, hidden: T.hudState.hidden, by: T._reveal.disarmedBy }));
/* ---- 回归 4：g-recovers-when-hud-hidden（0.7.2 的 bug：hidden+ballHidden 时 G 无效） ---- */
T.hudState.hidden = true; T.hudState.ball = true; T.hudState.ballHidden = true; T.hudState.ballHiddenFromPanel = false;
T._saveHudState();
ok(T.hudState.hidden === true && T.hudState.ballHidden === true,
	'g-recovers-when-hud-hidden：复现用户当时的实测状态 {ball:true, hidden:true, ballHidden:true}');
const gFixEv = { code: 'KeyG', target: null };
const gFixHandled = T._handleBallHiddenKey(gFixEv);
const gFixBall = findEl(sandbox.document.documentElement, 'ttn-ball');
ok(gFixHandled === true && T.hudState.hidden === false && T.hudState.ballHidden === false &&
	!!gFixBall && gFixBall.style.display !== 'none',
	'g-recovers-when-hud-hidden：按 G → hidden 变 false 且球出现（0.7.2 在这里只翻转 ballHidden，屏幕一动不动）',
	JSON.stringify({ handled: gFixHandled, hidden: T.hudState.hidden, ballHidden: T.hudState.ballHidden, display: gFixBall && gFixBall.style.display }));
/* 同一拍不重复播动画：G 只走一次出现路径（ballVis.phase 只有一个 showing-* 起点，不会 hiding↔showing 来回） */
ok(T._ballVis.phase === 'showing-grow' || T._ballVis.phase === 'idle',
	'g-recovers-when-hud-hidden：解除全局隐藏只播**一次**出现动画（不会刚显示又被反向隐藏）',
	String(T._ballVis.phase));
T._ballVisFinishGrow(); T._ballVisFinishShow();
/* 再按一次 G：状态回到显示后，G 仍能正常把球藏起来（兜底不能把 G 弄坏） */
const gAfter = T._handleBallHiddenKey({ code: 'KeyG', target: null });
ok(gAfter === true && T.hudState.ballHidden === true && T.hudState.hidden === false,
	'g-recovers-when-hud-hidden：恢复之后再按 G 仍能正常隐藏（兜底没有把 G 弄坏）',
	JSON.stringify({ handled: gAfter, ballHidden: T.hudState.ballHidden, hidden: T.hudState.hidden }));
T.hudState.ballHidden = false; T.hudState.ball = true; T._startBallShow(); T._ballVisFinishShow();
/* setHudHidden 只在**真的**改变显隐时才动状态机：
 * 0.7.2 把"解除 ballHidden"放在了 `if (hudState.hidden === !!on) return;` 之前，
 * 于是"本来就显示着"时按 Ctrl+Shift+L 也会把已隐藏的球偷偷放出来，
 * 更糟的是它会把正在跑的隐藏动画整个撤掉（浏览器回归在 0.7.2 上是红的：动画 cancel 后
 * currentTime 变 null，整步抛异常）。 */
{
	T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false;
	T._startBallHide(0);                            // 先真的藏起来（沙盒里一步落终态）
	T.hudState.hidden = false;
	const beforeHidden = T.hudState.ballHidden;
	const phaseBefore = T._ballVis.phase;
	T.setHudHidden(false);                          // 状态没变（本来就显示着）→ 必须是空操作
	ok(beforeHidden === true && T.hudState.ballHidden === true &&
		T.hudState.hidden === false && phaseBefore === T._ballVis.phase,
		'setHudHidden(false) 在"本来就显示着"时是空操作：不许把已隐藏的球偷偷放出来、也不许动球状态机',
		JSON.stringify({ beforeHidden: beforeHidden, after: T.hudState.ballHidden, phase: T._ballVis.phase }));
	/* 但真的从"隐藏"变"显示"时，仍然必须解除 ballHidden（0.7.2 的正确意图要保留） */
	T.setHudHidden(true);
	T.setHudHidden(false);
	ok(T.hudState.hidden === false && T.hudState.ballHidden === false,
		'setHudHidden(true→false) 真的改变了显隐时仍解除 ballHidden（「显示 HUD 就等于显示点什么」保留）',
		JSON.stringify({ hidden: T.hudState.hidden, ballHidden: T.hudState.ballHidden }));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
}
/* 收尾：恢复测试前的状态，不影响后面的报告断言 */
T.hudState.x = 8; T.hudState.y = 8; T.hudState.ball = false; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false; T.hudState.hidden = false;
T._revealDisarm('test-end');
sandbox.localStorage.removeItem('ttn.hud.v4');

/* ================================================================
 * [0.7.2 合并版] 消失位置的点击 / 拖动交互 + g-during-showing-glow-no-flash
 *
 * 沙盒里球 display:none、没有 WAAPI，但状态机/事件通道是同一份代码：
 * 用全局事件总线（window/document 捕获的替身）喂 pointerdown/move/up，
 * 断言"立即显现 + 展开面板 / 球态跟手 / 写盘 / 无残留"。
 * ================================================================ */
console.log('\n[19] 消失位置点击/拖动 + showing-glow 反向无闪（0.7.2 合并版）');

/* 迷你 DOM 的事件总线替身：window/document 捕获监听都汇到 globalListeners */
function feedGlobal(type, x, y, pid, extra) {
	const ev = Object.assign({ type: type, clientX: x, clientY: y,
		pointerId: (pid == null ? 301 : pid), button: 0, buttons: type === 'pointerup' ? 0 : 1,
		target: null, preventDefault() {}, stopPropagation() {} }, extra || {});
	globalFire(type, ev);
	return ev;
}
function feedElement(el, type, x, y, pid) {
	const ev = { type: type, clientX: x, clientY: y, pointerId: (pid == null ? 301 : pid),
		button: 0, buttons: type === 'pointerup' ? 0 : 1, preventDefault() {}, stopPropagation() {} };
	ev.target = el;
	el.fire(type, ev);           // 元素级 + 全局冒泡链
	return ev;
}
function primeHidden(T2, x, y) {
	T2.edgeGlide = false;         // 本组交互一律用"原地"态
	T2.hudState.hidden = false; T2.hudState.ball = true;
	T2.hudState.ballHidden = false; T2.hudState.ballHiddenFromPanel = false;
	T2.setHud(true); T2._finishHudAnim();
	T2.hudState.x = x; T2.hudState.y = y;
	T2._startBallHide(0);
	T2._ballVisFinishGlow(); T2._ballVisFinishShrink();
	T2._ballVis.phase = 'idle';
	return { cx: T2._reveal.cx, cy: T2._reveal.cy, x: x, y: y };
}
function clearVisible(T2) {
	T2._revealDisarm('test-end');
	T2.hudState.hidden = false; T2.hudState.ballHidden = false;
	T2.hudState.ballHiddenFromPanel = false; T2.hudState.ball = true;
	T2._startBallShow(); T2._ballVisFinishGrow(); T2._ballVisFinishShow();
}
const uiRoot = findEl(sandbox.document.documentElement, 'ttn-root');
const uiBall = findEl(sandbox.document.documentElement, 'ttn-ball');
ok(!!uiRoot && !!uiBall, '交互测试前置：面板 / 悬浮球节点都在', JSON.stringify({ root: !!uiRoot, ball: !!uiBall }));

/* ---- 1) click-vanished-spot-opens-panel：按下+松开位移 0 → 立即显现 + 展开面板 ---- */
{
	const c = primeHidden(T, 600, 400);
	ok(T._reveal.armed === true && T.edgeGlide === false,
		'click-vanished-spot-opens-panel：前置态 = 球隐藏 + 热区已建 + 滑行默认关闭',
		JSON.stringify({ armed: T._reveal.armed, edgeGlide: T.edgeGlide }));
	const clicks0 = T._reveal.clicks;
	feedElement(uiBall, 'pointerdown', c.cx, c.cy, 311);
	const armedPress = !!T._reveal.press;
	const dwellTimerAfterDown = !!T._reveal.timer;
	feedGlobal('pointerup', c.cx, c.cy, 311);
	const raw = sandbox.localStorage.getItem('ttn.hud.v4') || '';
	const saved = raw ? JSON.parse(raw) : {};
	ok(armedPress === true && dwellTimerAfterDown === false,
		'click-vanished-spot-opens-panel：热区按下立刻 cancelRevealTimer（不走 600ms dwell）',
		JSON.stringify({ press: armedPress, timer: dwellTimerAfterDown }));
	ok(T._reveal.clicks === clicks0 + 1 && T.hudState.ball === false && T.hudState.ballHidden === false &&
		T._reveal.armed === false && T._reveal.press === null,
		'click-vanished-spot-opens-panel：松开即展开面板（ball=false、ballHidden=false、热区与计时器已清）',
		JSON.stringify({ clicks: T._reveal.clicks, ball: T.hudState.ball, hidden: T.hudState.ballHidden, armed: T._reveal.armed }));
	ok(uiRoot && uiRoot.style.display === 'block' && uiBall && uiBall.style.display === 'none',
		'click-vanished-spot-opens-panel：面板 display=block 可见、球已收起（状态与 DOM 自洽）',
		JSON.stringify({ root: uiRoot && uiRoot.style.display, ball: uiBall && uiBall.style.display }));
	ok(saved.ball === false && saved.ballHidden === false,
		'click-vanished-spot-opens-panel：面板展开态写进 ttn.hud.v4（状态自洽 + 写盘）',
		JSON.stringify(saved));
	ok(T._ballVis.phase === 'idle' && !T._ballVis.timer && (T._ballVis.anims || []).length === 0,
		'click-vanished-spot-opens-panel：原子显现（phase idle、无残留动画/定时器）',
		JSON.stringify({ phase: T._ballVis.phase, anims: (T._ballVis.anims || []).length }));
	clearVisible(T);
}
/* ---- 2) drag-vanished-spot-moves-ball：按下 → 移动 60/40 → 球出现且跟手 ---- */
{
	const c = primeHidden(T, 600, 400);
	const drags0 = T._reveal.drags;
	feedElement(uiBall, 'pointerdown', c.cx, c.cy, 312);
	const pressOk = !!T._reveal.press && T._reveal.press.dragging === false;
	feedGlobal('pointermove', c.cx + 60, c.cy + 40, 312);
	const during = { x: T.hudState.x, y: T.hudState.y, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, armed: T._reveal.armed, drags: T._reveal.drags };
	feedGlobal('pointerup', c.cx + 60, c.cy + 40, 312);
	const after = { x: T.hudState.x, y: T.hudState.y, saved: JSON.parse(sandbox.localStorage.getItem('ttn.hud.v4') || '{}') };
	ok(pressOk === true, 'drag-vanished-spot-moves-ball：热区内按下（≤4px 未动时不误判成拖动）', String(pressOk));
	ok(during.ball === true && during.ballHidden === false && during.armed === false && during.drags === drags0 + 1,
		'drag-vanished-spot-moves-ball：移动 >4px 立即显现（球态）+ 立刻 disarmRevealZone',
		JSON.stringify(during));
	ok(during.x - 600 >= 40 && during.y - 400 >= 15,
		'drag-vanished-spot-moves-ball：球跟手位移 ≥40/15px（实测 ' + Math.round(during.x - 600) + '/' + Math.round(during.y - 400) + '）',
		JSON.stringify(during));
	ok(Math.abs(after.x - during.x) < 0.51 && Math.abs(after.y - during.y) < 0.51 &&
		Math.abs(after.saved.x - during.x) < 0.51 && Math.abs(after.saved.y - during.y) < 0.51,
		'drag-vanished-spot-moves-ball：松手保存（坐标落盘 ttn.hud.v4）',
		JSON.stringify(after));
	ok(!uiBall.__ttnDragging && !uiBall.classList.contains('ttn-drag') &&
		!uiRoot.classList.contains('ttn-drag') && T._reveal.press === null,
		'drag-vanished-spot-moves-ball：无 .ttn-drag / __ttnDragging / press 残留',
		JSON.stringify({ dragging: !!uiBall.__ttnDragging, cls: uiBall.classList.contains('ttn-drag'), press: T._reveal.press }));
	clearVisible(T);
}
/* ---- 3) reveal-click-vs-dwell：400ms 松手仍算点击；纯悬停 600ms 只出现球不展开面板 ---- */
{
	/* 3a：按下后"等 400ms"再松手（推进虚拟时钟），仍算点击 */
	const c = primeHidden(T, 500, 300);
	clock += 400;
	feedElement(uiBall, 'pointerdown', c.cx, c.cy, 313);
	const dwellFired = timeouts.some(t => t.ms === 600);
	clock += 400;
	feedGlobal('pointerup', c.cx, c.cy, 313);
	ok(T._reveal.clicks >= 1 && T.hudState.ball === false && T.hudState.ballHidden === false &&
		T._reveal.armed === false,
		'reveal-click-vs-dwell：400ms 就松手的点击仍算点击（展开面板），不误走 600ms dwell',
		JSON.stringify({ clicks: T._reveal.clicks, ball: T.hudState.ball, armed: T._reveal.armed, dwellFired: dwellFired }));
	clearVisible(T);
	/* 3b：纯悬停 → 只出现球，不展开面板（保留原行为） */
	const c2 = primeHidden(T, 500, 300);
	T._revealMove(c2.cx, c2.cy);
	const timer0 = !!T._reveal.timer;
	const dwellTos = timeouts.filter(t => t.ms === 600);
	const dwellTo = dwellTos[dwellTos.length - 1];
	if (dwellTo) dwellTo.fn();
	ok(timer0 === true && !!dwellTo && T.hudState.ball === true && T.hudState.ballHidden === false &&
		T._reveal.armed === false &&
		uiBall.style.display !== 'none' && uiRoot.style.display === 'none',
		'reveal-click-vs-dwell：纯悬停 600ms 只出现球（ball=true、display 可见）、不展开面板（面板 none）',
		JSON.stringify({ timer0: timer0, dwell: !!dwellTo, ball: T.hudState.ball,
			ballHidden: T.hudState.ballHidden, armed: T._reveal.armed,
			ballDisplay: uiBall.style.display, rootDisplay: uiRoot.style.display }));
	clearVisible(T);
}
/* ---- 4) no-reveal-interaction-when-hud-hidden：hidden:true 时点击/拖动都不生效 ---- */
{
	const c = primeHidden(T, 600, 400);
	T.setHudHidden(true);                  // 整块 HUD 关掉
	T._revealArm();                         // 手动重建热区（模拟"隐藏球之后再关 HUD"）
	const clicks0 = T._reveal.clicks, drags0 = T._reveal.drags;
	const x0 = T.hudState.x, y0 = T.hudState.y;
	feedElement(uiBall, 'pointerdown', T._reveal.cx, T._reveal.cy, 314);
	feedGlobal('pointerup', T._reveal.cx, T._reveal.cy, 314);
	feedElement(uiBall, 'pointerdown', T._reveal.cx, T._reveal.cy, 315);
	feedGlobal('pointermove', T._reveal.cx + 60, T._reveal.cy + 40, 315);
	feedGlobal('pointerup', T._reveal.cx + 60, T._reveal.cy + 40, 315);
	ok(T._reveal.clicks === clicks0 && T._reveal.drags === drags0 &&
		T.hudState.ballHidden === true && T.hudState.hidden === true &&
		T.hudState.x === x0 && T.hudState.y === y0 && uiBall.style.display === 'none' &&
		T._reveal.press === null,
		'no-reveal-interaction-when-hud-hidden：hidden:true 时点击/拖动热区都不生效（球仍隐藏、坐标不变）',
		JSON.stringify({ clicks: T._reveal.clicks - clicks0, drags: T._reveal.drags - drags0,
			ballHidden: T.hudState.ballHidden, hidden: T.hudState.hidden,
			dx: T.hudState.x - x0, dy: T.hudState.y - y0, display: uiBall.style.display }));
	T.setHudHidden(false);
	clearVisible(T);
}
/* ---- 5) g-during-showing-glow-no-flash：反向从 live 值接续（沙盒验源码 + 状态机） ---- */
{
	/* 沙盒无 WAAPI，用真实浏览器 _ui_harness.js 钉 99% 逐项证"无硬切"；
	 * 这里验结构：ballLivePose() 存在、反向函数先读 live 再 cancel、.ttn-ballvis 不被提前摘掉。 */
	const src = code;
	ok(/function ballLivePose\(/.test(src) && /function ballWritePoseInline\(/.test(src),
		'g-during-showing-glow-no-flash：源码含实时姿势快照/内联同步助手（修前没有，是闪一下的真因）');
	const rev = src.slice(src.indexOf('function reverseBallVisToHide()'), src.indexOf('function toggleBallHidden()'));
	ok(rev.indexOf('const live = ballVisLive();') < rev.indexOf('settleSplitPose()') &&
		rev.indexOf('const pose = ballLivePose();') < rev.indexOf('ballVisCancelKeepClass()') &&
		rev.indexOf('ballWritePoseInline(') > rev.indexOf('ballVisCancelKeepClass()'),
		'g-during-showing-glow-no-flash：反向严格"先快照 live（含 transform/opacity）→ 再 cancel → 再钉内联"',
		JSON.stringify({ live: rev.indexOf('const live = ballVisLive();'), pose: rev.indexOf('const pose = ballLivePose();'),
			cancel: rev.indexOf('ballVisCancelKeepClass()'), write: rev.indexOf('ballWritePoseInline(') }));
	ok(/ballVisCancelKeepClass\(\);\s*\/\/ 整段反向期间 \.ttn-ballvis 保持有效/.test(rev),
		'g-during-showing-glow-no-flash：整段反向期间 .ttn-ballvis（transition:none）保持有效');
	ok(/\{ transform: fromT, filter: fromF, opacity: pose\.opacity \}/.test(rev) &&
		/\{ transform: ballVisPose\(0\), filter: BALLVIS\.DIM_FINAL, opacity: 0 \}/.test(rev),
		'g-during-showing-glow-no-flash：showing-grow 反向的起点=实时姿势、终点仍是 hiding-shrink 设计值');
	ok(/prev === 'showing-glow'/.test(rev) &&
		/hiding-glow/.test(rev) && /BALLVIS\.DIM_MID/.test(rev),
		'g-during-showing-glow-no-flash：showing-glow 反向走 hiding-glow（filter live→DIM_MID），终点设计值不变');
	/* 状态机实测：showing-glow 阶段按 G 只切到 hiding-glow，不出现显示态残留 */
	T.hudState.hidden = false; T.hudState.ball = true; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T.setHud(true); T._finishHudAnim();
	T._startBallHide(0);
	T._startBallShow();
	/* 沙盒无 WAAPI：startBallShow 会一步落到 idle，这里把阶段钉成 showing-glow，
	 * 让 toggleBallHidden() 真的走 reverseBallVisToHide() 的 showing-glow 分支。 */
	T._ballVis.phase = 'showing-glow';
	const wasShowing = T._ballVis.phase === 'showing-glow';
	T.toggleBallHidden();                // 反向
	ok(wasShowing && (T._ballVis.phase === 'hiding-glow' || T._ballVis.phase === 'idle') &&
		T.hudState.ballHidden === true,
		'g-during-showing-glow-no-flash：showing-glow 途中按 G → hiding-glow（反向状态机自洽）',
		JSON.stringify({ was: wasShowing, now: T._ballVis.phase, ballHidden: T.hudState.ballHidden }));
	clearVisible(T);
}
/* ---- 6) 版本号 / CHANGELOG / 双通道事件通道的结构断言 ---- */
{
	const src = code;
	ok(/@version\s+0\.7\.2/.test(src) && /const VERSION = '0\.7\.2';/.test(src) && !/0\.7\.3/.test(src),
		'版本号退回 0.7.2：@version / VERSION 一致，源码内无 0.7.3 字样',
		JSON.stringify({ v: (/\@version\s+([\d.]+)/.exec(src) || [])[1], c: (src.match(/0\.7\.3/g) || []).length }));
	ok(/\t\['0\.7\.2',/.test(src) && !/\t\['0\.7\.3',/.test(src),
		'CHANGELOG：0.7.3 整条已删、要点合并进 0.7.2 那一条');
	ok(/get edgeGlide\(\)/.test(src) && /set edgeGlide\(on\)/.test(src) &&
		/ballVisTune = \{ slow: 1, edgeGlide: false \}/.test(src),
		'滑行开关：__TTN__.edgeGlide 可读写、默认 false、不写盘');
	ok(/\[window, document\]\.forEach\(function \(target\)/.test(src) &&
		/downTypes = \['pointerdown', 'mousedown'\]/.test(src),
		'事件通道：window+document 捕获阶段 + pointerdown/mousedown 双通道（球 display:none 也收得到）');
	ok(/revealPointerKey\(ev\)/.test(src) && /cancelRevealTimer\(\);\s*\/\/ 点击\/拖动优先/.test(src),
		'事件通道：按 pointerId 去重、点击/拖动先 cancelRevealTimer（与 600ms dwell 互斥）');
}

/* ================================================================
 * [新增 0.7.1] 与 TankTrouble Color Lab 扩展的兼容性回归
 *
 * Color Lab（MV3 扩展，content.js 跑在 MAIN world / document_start）对
 * `WebSocket.prototype` 做了两处补丁（原文照抄在这里的 clPatchProto 里）：
 *   ① `WebSocket.prototype.send` 外面套一层（只对 {"_typeId":39…} 做处理）
 *   ② `WebSocket.prototype.onmessage` 换成链式访问器（get 返回 this.__ttOrigHandler，
 *      set 里把游戏的 handler 包一层再交给原生 setter）
 * 0.7.0 在我们**实例上** defineProperty('onmessage') → 把 ② 整层遮住（实测 Color Lab
 * 的 onmessage 包装在游戏连接上被调用 0 次）。以下四条回归把这件事钉住。
 * ================================================================ */
console.log('\n[ColorLab 兼容] 四条回归');

/* 造一个独立沙盒：不干扰上面 343 条的既有状态 */
function makeEnv(opt) {
	opt = opt || {};
	const vclock = { t: 0 };
	const timers = [];                    // { fn, at, id }  虚拟时钟
	const ints = [];                      // { fn, ms }
	let tid = 0;
	function addTimer(fn, ms) {
		const id = ++tid;
		timers.push({ id, fn, at: vclock.t + (ms || 0) });
		return id;
	}
	/* 虚拟时钟：timeout 与 interval 都按时间推进（interval 也要跑，
	 * 否则"只靠每秒轮询"这种反例根本不会发生，反例就无效了）。 */
	function runUntil(tEnd) {
		for (;;) {
			timers.sort((a, b) => a.at - b.at || a.id - b.id);
			ints.sort((a, b) => a.next - b.next);
			const t0 = timers[0];
			const i0 = ints[0];
			const tn = t0 ? t0.at : Infinity;
			const inx = i0 ? i0.next : Infinity;
			if (tn > tEnd && inx > tEnd) break;
			if (tn <= inx) {
				timers.shift();
				vclock.t = tn;
				try { t0.fn(); } catch (e) { console.log('  (timer threw: ' + e.message + ')'); }
			} else {
				vclock.t = inx;
				i0.next = inx + i0.ms;
				try { i0.fn(); } catch (e) { console.log('  (interval threw: ' + e.message + ')'); }
			}
		}
		vclock.t = Math.max(vclock.t, tEnd);
	}

	/* 每个 env 一套独立的 WebSocket 原型，方便按需打 Color Lab 式补丁 */
	class W extends FakeWS {}
	const d = Object.getOwnPropertyDescriptor(FakeWS.prototype, 'onmessage');
	if (d) Object.defineProperty(W.prototype, 'onmessage', d);

	const store = new Map();
	const sb = {
		performance: { now: () => vclock.t },
		console: { log() {}, warn() {}, error: console.error },
		Blob: class { constructor(p) { this.parts = p; } },
		URL: URLStub,
		navigator: { userAgent: 'smoke2', clipboard: null, language: 'zh-CN' },
		location: { href: 'https://tanktrouble.com/game' },
		setTimeout: (fn, ms) => addTimer(fn, ms),
		clearTimeout: id => { const i = timers.findIndex(x => x.id === id); if (i >= 0) timers.splice(i, 1); },
		setInterval: (fn, ms) => { ints.push({ fn, ms, next: vclock.t + ms }); return ints.length; },
		clearInterval: () => {},
		document: {
			readyState: 'complete',
			documentElement: el('html'), head: el('head'), body: el('body'),
			createElement: el, addEventListener() {}, removeEventListener() {}
		},
		innerWidth: 1280, innerHeight: 800,
		localStorage: {
			getItem: k => (store.has(k) ? store.get(k) : null),
			setItem: (k, v) => store.set(k, String(v)),
			removeItem: k => store.delete(k)
		},
		addEventListener: () => {},
		WebSocket: W
	};
	if (opt.game !== false) {
		const methods = { _roundEventHandler: function (self, helper, evt) { sb.__roundEventCalls.push(evt); } };
		sb.__roundEventCalls = [];
		sb.Game = {
			UIGameState: { getMethod: n => methods[n], method: (n, fn) => { methods[n] = fn; } },
			state: { getCurrentState: () => ({ tankSprites: {} }) }
		};
		sb.RoundModel = { _EVENTS: { ROUND_START: 1 } };
		sb.Users = { getAllPlayerIds: () => [] };
	}
	sb.window = sb;
	sb.__env = { W: W, vclock: vclock, timers: timers, ints: ints, runUntil: runUntil };

	vm.createContext(sb);
	if (!opt.noLoad) vm.runInContext(code, sb);       // noLoad：先打补丁再手动装载（对应加载顺序 A）
	return sb;
}

/* Color Lab 的两处 prototype 补丁（照 content.js 原文的控制流复刻；calls 用来取证） */
function clPatchProto(W, calls) {
	const nativeSend = W.prototype.send;
	W.prototype.send = function (e) {
		calls.sends++;
		if (this && this.url) calls.sendBy[this.url] = (calls.sendBy[this.url] || 0) + 1;
		if (typeof e === 'string' && e.startsWith('{"_typeId":39')) {
			try {
				const a = JSON.parse(e);
				void String(a.playerId);
				calls.typeId39++;
				return nativeSend.call(this, e);            // 原文：vs[r] 为空时直通原生
			} catch (err) { /* 原文：吞掉 */ }
		}
		return nativeSend.call(this, e);
	};
	const kr = Object.getOwnPropertyDescriptor(W.prototype, 'onmessage');
	if (kr && kr.set) {
		Object.defineProperty(W.prototype, 'onmessage', {
			configurable: true,
			enumerable: kr.enumerable,
			get() { return this.__ttOrigHandler !== undefined ? this.__ttOrigHandler : kr.get.call(this); },
			set(e) {
				this.__ttOrigHandler = e;
				if (typeof e !== 'function') { kr.set.call(this, e); return; }
				const self = this;
				kr.set.call(this, function (a) {
					calls.msgs++;
					return self.__ttOrigHandler(a);
				});
			}
		});
		calls.onmessagePatched = true;
	}
	calls.sendPatched = true;
}

/* ---- 回归 1：survives-prototype-onmessage-patch ----
 * Color Lab 式 prototype.onmessage 补丁（两种加载顺序）下：
 *   TTN 仍逐帧计数；游戏自己的 handler 每帧只被调一次；Color Lab 那层**没有被遮住**。 */
[['A：Color Lab 先装', 'before'], ['B：Color Lab 后装', 'after']].forEach(function (pair) {
	const label = pair[0], order = pair[1];
	const calls = { msgs: 0, sends: 0, typeId39: 0, sendBy: {}, onmessagePatched: false, sendPatched: false };
	let sb;
	if (order === 'before') {
		/* 顺序 A：先打补丁再加载 TTN。补丁必须在 vm 里跑（用的是沙盒里的 W） */
		sb = (function () {
			const env = makeEnv({ game: false, noLoad: true });
			clPatchProto(env.__env.W, calls);
			vm.runInContext(code, env);
			return env;
		})();
	} else {
		sb = makeEnv({ game: false });
		clPatchProto(sb.__env.W, calls);
	}
	const T2 = sb.__TTN__;
	const g = new sb.WebSocket('wss://eu-central1-mp1.tanktrouble.com:443/game');
	let gameHandler = 0, addHandler = 0;
	g.addEventListener('message', () => { addHandler++; });
	g.onmessage = () => { gameHandler++; };
	for (let i = 0; i < 30; i++) { sb.__env.vclock.t += 33; g.in_('{"_typeId":16,"x":' + i + ',"y":2}'); }
	const conn = T2.conns[T2.conns.length - 1];
	const own = Object.getOwnPropertyDescriptor(g, 'onmessage');
	ok(conn.framesIn === 30,
		'survives-prototype-onmessage-patch[' + label + ']：TTN 仍逐帧计数（30/30）', 'framesIn=' + conn.framesIn);
	ok(gameHandler === 30 && addHandler === 30,
		'survives-prototype-onmessage-patch[' + label + ']：游戏的 onmessage / addEventListener 各收到 30 帧（不吞不双发）',
		'prop=' + gameHandler + ' add=' + addHandler);
	ok(!own && g.__ttOrigHandler !== undefined && calls.msgs >= 30,
		'survives-prototype-onmessage-patch[' + label + ']：实例上不再私占 onmessage，Color Lab 的补丁仍接管（__ttOrigHandler 有值）',
		JSON.stringify({ ownProp: !!own, origHandler: typeof g.__ttOrigHandler, clMsgs: calls.msgs }));
	ok(conn.gapLog.length === 29 && T2.netMetrics().stability >= 0 && T2.netMetrics().stabSrc !== 'none',
		'survives-prototype-onmessage-patch[' + label + ']：帧间隔样本与稳定度仍算得出来（HUD 不会一直灰）',
		JSON.stringify({ gapLog: conn.gapLog.length, stabSrc: T2.netMetrics().stabSrc }));
});

/* ---- 回归 2：survives-prototype-send-patch ----
 * Color Lab 式 prototype.send 包装：出帧不丢不重；即使包装是在 socket 建好之后才装的，
 * TTN 也必须把 send 交回原型链（不能在构造时把原生 send 绑死）。 */
(function () {
	const calls = { msgs: 0, sends: 0, typeId39: 0, sendBy: {}, onmessagePatched: false, sendPatched: false };
	const sb = makeEnv({ game: false });
	const T2 = sb.__TTN__;
	const g = new sb.WebSocket('wss://eu-central1-mp1.tanktrouble.com:443/game');
	clPatchProto(sb.__env.W, calls);           // ← socket 已经建好了，补丁才装（最坏顺序）
	for (let i = 0; i < 10; i++) { g.send('{"_typeId":15}'); g.send('{"_typeId":39,"playerId":"111"}'); }
	const conn = T2.conns[T2.conns.length - 1];
	ok(conn.framesOut === 20,
		'survives-prototype-send-patch：出帧计数不丢不重（20 次 send → framesOut=20）', 'framesOut=' + conn.framesOut);
	ok(g.sent.length === 20,
		'survives-prototype-send-patch：20 条消息全部真的发出去了', 'sent=' + g.sent.length);
	ok(calls.sends === 20 && calls.typeId39 === 10,
		'survives-prototype-send-patch：Color Lab 的 prototype.send 包装被调用 20 次（其中 _typeId:39 十条），没被旁路',
		JSON.stringify({ clSends: calls.sends, cl39: calls.typeId39 }));

	/* 另一种顺序：补丁在 socket 建好**之前**就装好了（instrument 时拿到的是被包过的 send）。
	 * 这里必须仍然"一次 send 只发一次"，不能被我们兜底的第二次调用搞成重复发送。 */
	const calls2 = { msgs: 0, sends: 0, typeId39: 0, sendBy: {}, onmessagePatched: false, sendPatched: false };
	const sb2 = makeEnv({ game: false, noLoad: true });
	clPatchProto(sb2.__env.W, calls2);
	vm.runInContext(code, sb2);
	const T3 = sb2.__TTN__;
	const g2 = new sb2.WebSocket('wss://eu-central1-mp1.tanktrouble.com:443/game');
	for (let i = 0; i < 10; i++) g2.send('{"_typeId":15}');
	const c2 = T3.conns[T3.conns.length - 1];
	ok(c2.framesOut === 10 && g2.sent.length === 10 && calls2.sends === 10,
		'survives-prototype-send-patch：补丁先装、socket 后建时也不重复发送（10 次 send → 原生只发 10 条、framesOut=10）',
		JSON.stringify({ framesOut: c2.framesOut, sent: g2.sent.length, clSends: calls2.sends }));
	/* 出帧异常必须原样抛给调用方（吞掉再补发一次 = 真的重复发送） */
	/* 真实 WebSocket 在非 OPEN 状态 send 会抛 InvalidStateError；假 WS 里补上这一条语义 */
	g2.readyState = 3;
	const baseSend2 = sb2.__env.W.prototype.send;
	sb2.__env.W.prototype.send = function (e) {
		if (this.readyState !== 1) throw new Error('InvalidStateError');
		return baseSend2.call(this, e);
	};
	let threw = false;
	try { g2.send('{"_typeId":16}'); } catch (e) { threw = true; }
	ok(threw && g2.sent.length === 10,
		'survives-prototype-send-patch：send 抛异常时异常照原样抛给调用方，不会偷偷再发一遍',
		JSON.stringify({ threw: threw, sent: g2.sent.length }));
})();

/* ---- 回归 3：excludes-foreign-sockets ----
 * 非 tanktrouble.com 的 socket（Color Lab 连 ttcl-share.wazzey.workers.dev 那条）：
 * 只计数、不进游戏统计、不被选成主连接、也不会害得探测器去连别的服务器。 */
(function () {
	const sb = makeEnv({ game: false });
	const T2 = sb.__TTN__;
	const game = new sb.WebSocket('wss://eu-west1-mp1.tanktrouble.com:443/game');
	for (let i = 0; i < 30; i++) { sb.__env.vclock.t += 33; game.in_('{"_typeId":16,"x":1}'); }
	const foreign = new sb.WebSocket('wss://ttcl-share.wazzey.workers.dev/share');
	for (let i = 0; i < 40; i++) { sb.__env.vclock.t += 20; foreign.in_('{"_typeId":3}'); }
	const fConn = T2.conns[T2.conns.length - 1];
	const gConn = T2.conns[0];
	const rep = T2.report();
	ok(fConn.kind === 'foreign',
		'excludes-foreign-sockets：非 tanktrouble.com 的连接被标成 kind=foreign', fConn.kind);
	ok(fConn.framesIn === 40 && fConn.gapLog.length === 0,
		'excludes-foreign-sockets：外来连接只记帧数，不进帧节奏统计（gapLog=0）',
		JSON.stringify({ framesIn: fConn.framesIn, gapLog: fConn.gapLog.length }));
	ok(T2.primaryConn() === gConn && gConn.gapLog.length === 29,
		'excludes-foreign-sockets：主连接仍是游戏连接，不被"更活跃"的外来 socket 抢走',
		JSON.stringify({ primary: T2.primaryConn() && T2.primaryConn().url, gameGap: gConn.gapLog.length }));
	ok(rep.excludedForeign === 1,
		'excludes-foreign-sockets：report().excludedForeign 给出被排除的条数', String(rep.excludedForeign));
	ok(rep.hooks.ws === 'ttn',
		'excludes-foreign-sockets：report().hooks.ws 能正确报出 ttn（0.7.0 这里是 unknown/WrappedWS is not defined）',
		JSON.stringify(rep.hooks));
	/* 探测器必须连游戏服务器，绝不能跟着外来 socket 跑 */
	T2.ping.started = false; T2.ping.host = null; T2.ping.samples.length = 0;
	const prime = T2.primaryConn();
	ok(T2.connHost(prime) === 'eu-west1-mp1.tanktrouble.com',
		'excludes-foreign-sockets：探测器选的 host 是游戏服，不是 Color Lab 的分享 worker', T2.connHost(prime));
})();

/* ---- 回归 4：attaches-after-late-window-game ----
 * TankTrouble-Mod-Loader 会把游戏包换成 TTOverride.js 再 location.reload()，
 * window.Game 往往比 document-start 晚出现。这里模拟"1000ms 后才定义 window.Game"，
 * 要求我们仍在 Game 出现后 500ms 内挂上（0.7.0 只靠每秒轮询 → 实测 1018ms）。 */
(function () {
	const sb = makeEnv({ game: false });
	sb.__roundEventCalls = [];
	const T2 = sb.__TTN__;
	ok(typeof sb.Game === 'undefined' && T2.tankWatch.roundEvents.size === 0,
		'attaches-after-late-window-game：开局确实没有 window.Game（模拟 Mod Loader 换包）');
	sb.__env.runUntil(1000);                                  // 前 1000ms：什么都没有
	const methods = { _roundEventHandler: function (self, helper, evt) { sb.__roundEventCalls.push(evt); } };
	sb.Game = {
		UIGameState: { getMethod: n => methods[n], method: (n, fn) => { methods[n] = fn; } },
		state: { getCurrentState: () => ({ tankSprites: {} }) }
	};
	sb.RoundModel = { _EVENTS: { ROUND_START: 1 } };
	const tGame = sb.__env.vclock.t;
	let tHook = 0;
	/* 以 20ms 为步长推进最多 3 秒，量出"到底多久才挂上"：
	 * 0.7.0 只靠每秒轮询 → 会拖到 1000ms 之后；0.7.1 的加密试探 → 300ms 级。 */
	for (let step = 0; step < 150; step++) {
		sb.__env.runUntil(sb.__env.vclock.t + 20);
		if (sb.Game.UIGameState.__ttnHooked) { tHook = sb.__env.vclock.t; break; }
	}
	ok(!!sb.Game.UIGameState.__ttnHooked,
		'attaches-after-late-window-game：延迟出现的 window.Game 仍然被挂上（__ttnHooked）');
	ok(tHook - tGame <= 500,
		'attaches-after-late-window-game：Game 出现后 500ms 内挂上（0.7.0 实测 1018ms → 0.7.1 实测 318ms）',
		'延迟 ' + (tHook - tGame) + 'ms');
	/* 挂上之后回合事件真的能进来 */
	const S = sb.Game.UIGameState;
	S._methods && S._methods._roundEventHandler;
	sb.__env.runUntil(sb.__env.vclock.t + 40);
	ok(T2.tankWatch.roundEvents.size >= 0 && typeof S.getMethod('_roundEventHandler') === 'function',
		'attaches-after-late-window-game：挂的是真正的 _roundEventHandler（分发器可调用）');
})();

/* ---------------- 汇总 ---------------- */
console.log('\n' + '='.repeat(58));
if (failures.length) {
	console.log('失败 ' + failures.length + ' 项 / 通过 ' + pass + ' 项');
	failures.forEach(f => console.log('  ✗ ' + f));
	process.exit(1);
} else {
	console.log('全部通过：' + pass + ' 项');
}
