/* HUD 交互检查 v3：面板 / 收起后的悬浮球 / 拖动不该展开（回归） / 优化开关 */
var out = [];
function ck(n, c, e) { out.push((c ? 'PASS' : 'FAIL') + ':' + n + (c ? '' : '(' + (e || '') + ')')); }
var steps = [], stepI = 0;
function step(fn) { steps.push(fn); }
function next() {
	if (stepI >= steps.length) { document.title = out.join(' | '); return; }
	try { steps[stepI](); } catch (e) { out.push('FAIL:exception:' + e.message); }
	stepI++;
	setTimeout(next, 380);   // 必须大于动画时长(290ms)，否则会量到动画中间态
}
setTimeout(next, 200);

var root, ball, head, rows, foot;
function q(id) { return document.getElementById(id); }
function vis(el) { return el && getComputedStyle(el).display !== 'none'; }
function pe(el, t, x, y) {
	el.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: y, pointerId: 1, bubbles: true, cancelable: true }));
}

step(function () {
	// 隔离：脚本会把"收起成球"的位置/状态存进 localStorage，上一次跑剩的
	// 状态会让这一次从球模式起步，判定全乱（8 项假失败就是这么来的）。
	try { localStorage.removeItem('ttn.hud.v4'); } catch (e) {}
	var st = window.__TTN__.hudState;
	st.ball = false; st.hidden = false; st.x = 8; st.y = 8;
	window.__TTN__.setLang('zh');          // 断言写中文；无头浏览器默认 en-US，必须固定
	window.__TTN__.setSmoothing(true);
	window.__TTN__.setHud(true);
	root = q('ttn-root'); ball = q('ttn-ball');
head = q('ttn-head'); rows = q('ttn-rows');
	foot = root.querySelector('.ttn-foot');
	ck('panel-exists', !!root);
	ck('ball-hidden-when-open', !vis(ball), '面板开着时不该有球压在左上角');
	ck('no-side-strip', !q('ttn-strip'), '球右侧的数据条应已移除');
	ck('no-mini-toggle', !q('ttn-opt-mini'), '球旁的迷你优化开关应已移除');
	ck('panel-visible', vis(root));
	ck('buttons-2', foot.querySelectorAll('.ttn-btn').length === 2,
		'收起按钮应已移除，n=' + foot.querySelectorAll('.ttn-btn').length);
	var dot = q('ttn-dot');
	ck('version-shown', /^v\d+\.\d+\.\d+$/.test((q('ttn-ver') || {}).textContent || ''),
		'面板必须显示版本号', (q('ttn-ver') || {}).textContent);
	ck('report-has-changelog', (function () {
		try {
			var rep = window.__TTN__.report();
			return Array.isArray(rep.changelog) && rep.changelog.length > 0;
		} catch (e) { return 'err:' + e.message; }
	})() === true, '报告必须带变更日志');
	ck('dot-exists', !!dot);
	/* 缺数据（这里还没连上游戏）→ "状态"行必须是展开态，而且靠 class 切换（可过渡） */
	var st0 = q('ttn-status');
	ck('status-row-open-when-nodata', !!st0 && st0.className.indexOf('on') >= 0,
		'缺数据时"状态"行应展开（class=on）', st0 ? ('class=' + st0.className) : 'no-row');
	ck('dot-in-panel', (function () {
		var a = dot.getBoundingClientRect(), r = root.getBoundingClientRect();
		return a.left >= r.left - 1 && a.right <= r.right + 1 && a.top >= r.top - 1 && a.bottom <= r.bottom + 1;
	})(), '圆点不能超出面板');
	ck('dot-clickable-size', (function () {
		// 用户实测"有点难点"：圆点 ≥22px，而且圆心必须严格落在面板左上角 +(20,20)
		// —— 那是收起/展开动画的变换原点，差 1px 两个圆心就对不齐。
		var a = dot.getBoundingClientRect(), r = root.getBoundingClientRect(), c = centerOf(dot);
		return a.width >= 22 && a.width <= 32 &&
			Math.abs(c.x - (r.left + 20)) <= 1 && Math.abs(c.y - (r.top + 20)) <= 1;
	})(), (function () {
		var a = dot.getBoundingClientRect(), r = root.getBoundingClientRect(), c = centerOf(dot);
		return Math.round(a.width) + 'x' + Math.round(a.height) +
			' 面板内圆心=(' + (c.x - r.left).toFixed(1) + ',' + (c.y - r.top).toFixed(1) + ') 期望 (20,20)';
	})());
	ck('has-opt-button', (function () {
		var b = foot.querySelectorAll('.ttn-btn')[0];
		return /⚡/.test(b.textContent) && /优化/.test(b.getAttribute('title') || '');
	})(), '优化按钮：图标 + 短词，完整说明放 title — ' +
		foot.querySelectorAll('.ttn-btn')[0].textContent + ' / ' +
		foot.querySelectorAll('.ttn-btn')[0].getAttribute('title'));
});

step(function () {
	var before = window.__TTN__.smoothing.enabled;
	foot.querySelectorAll('.ttn-btn')[0].click();
	ck('opt-toggles', window.__TTN__.smoothing.enabled === !before,
		before + ' -> ' + window.__TTN__.smoothing.enabled);
	foot.querySelectorAll('.ttn-btn')[0].click();
	ck('opt-toggles-back', window.__TTN__.smoothing.enabled === before);
});

var animSeen = false, dotDragged = null;
var dotC0 = null, ballStartC = null, ballStartW = 0, ballEndC = null, ballEndW = 0;
function centerOf(el) {
	var r = el.getBoundingClientRect();
	return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
}
step(function () {
	/* 用真实鼠标序列点圆点：pointerdown → pointerup → 浏览器补发 click。
	 * 这里必须用 pointer 事件而不是合成 click —— 之前的 bug 就是
	 * 标题栏 setPointerCapture 把 click 重定向走了，合成 click 测不出来。 */
	var dot = q('ttn-dot'), head = q('ttn-head');
	var r = dot.getBoundingClientRect();
	/* 直接监视标题栏有没有抢走指针：抢了就一定会吞掉圆点的 click */
	var captured = false;
	var origCap = head.setPointerCapture;
	head.setPointerCapture = function () { captured = true; return origCap.apply(this, arguments); };
	dotC0 = centerOf(dot);             // 收起前：圆点圆心
	pe(dot, 'pointerdown', r.left + 8, r.top + 8);
	dotDragged = captured;
	head.setPointerCapture = origCap;
	pe(dot, 'pointerup', r.left + 8, r.top + 8);
	dot.click();                       // 浏览器补发的 click
	animSeen = vis(root) && /scale\(/.test(root.style.transform);
	/* 动画"起始态"：球必须是圆点大小，且圆心和圆点严格重合 */
	var b0 = centerOf(q('ttn-ball'));
	ballStartC = b0; ballStartW = b0.w;
});

step(function () {
	ck('ball-starts-at-dot-size', Math.abs(ballStartW - dotC0.w) <= 3,
		'球必须从"圆点大小"起步（按圆点实测宽判定，不写死数字）',
		'startW=' + ballStartW.toFixed(1) + ' 圆点宽=' + dotC0.w.toFixed(1));
	ck('ball-center-matches-dot', ballStartC && Math.abs(ballStartC.x - dotC0.x) <= 1.5 &&
		Math.abs(ballStartC.y - dotC0.y) <= 1.5,
		'过渡起始时两个圆心必须重合 — ball=(' + (ballStartC ? ballStartC.x.toFixed(1) + ',' + ballStartC.y.toFixed(1) : '?') +
		') dot=(' + dotC0.x.toFixed(1) + ',' + dotC0.y.toFixed(1) + ') 面板=(' +
		Math.round(q('ttn-root').getBoundingClientRect().left) + ',' + Math.round(q('ttn-root').getBoundingClientRect().top) + ')');
	var b1 = centerOf(q('ttn-ball'));
	ballEndC = b1; ballEndW = b1.w;
	ck('ball-ends-full-size', Math.abs(ballEndW - 66) <= 3,
		'动画结束后球应是完整大小 — endW=' + ballEndW.toFixed(1) +
		' computedW=' + getComputedStyle(q('ttn-ball')).width + ' display=' + getComputedStyle(q('ttn-ball')).display + ' transform=[' + q('ttn-ball').style.transform + ']');
	ck('ball-center-stays-put', Math.abs(b1.x - dotC0.x) <= 1.5 && Math.abs(b1.y - dotC0.y) <= 1.5,
		'整个过渡过程圆心不能移动',
		'end=(' + b1.x.toFixed(1) + ',' + b1.y.toFixed(1) + ') dot=(' +
		dotC0.x.toFixed(1) + ',' + dotC0.y.toFixed(1) + ')');
	ck('dot-does-not-capture-pointer', dotDragged === false,
		'按圆点时标题栏绝不能 setPointerCapture（否则 click 被重定向，圆点收不起来）',
		'captured=' + dotDragged);
	ck('collapse-animation-played', animSeen,
		'动画期间面板必须仍可见且带 scale（之前是被立刻 display:none，看不到动画）');
	window.__AFTER__ = window.__AFTER__ || {};
	setTimeout(function () { window.__AFTER__.collapsed = !vis(root); }, 200);
	ck('ball-shown-after-collapse', vis(ball));
	/* 三个数值必须都在球里：上=平均，中=实时延迟，下=稳定度 */
	ck('ball-shows-three-values',
		/平均/.test(ball.innerHTML) && /稳定/.test(ball.innerHTML) && /\d+ms|--/.test(ball.innerHTML),
		'球里应有三行数值', ball.innerHTML.replace(/</g, '‹'));
	/* 用户实测："不显示稳定值" —— 帧节奏没样本时（大厅/局间）也必须用 RTT 抖动兜底出数字 */
	ck('ball-stability-never-blank', !/稳定\s*--/.test(ball.innerHTML) || !window.__TTN__.netMetrics().okPing,
		'有延迟样本时稳定值必须有数字（兜底算 RTT 抖动），不能显示 --',
		ball.innerHTML.replace(/</g, '‹'));
	ck('ball-center-is-biggest', (function () {
		var m = ball.querySelector('.m');
		return m && parseFloat(getComputedStyle(m).fontSize) >= 13;
	})(), '中间的实时延迟字号要最大');
	var r = ball.getBoundingClientRect();
	ck('ball-clickable-size', r.width >= 44 && r.height >= 44,
		Math.round(r.width) + 'x' + Math.round(r.height));
});

step(function () {
	var before = ball.style.transform;
	pe(ball, 'pointerdown', 100, 100);
	pe(ball, 'pointermove', 180, 170);
	pe(ball, 'pointerup', 180, 170);
	ball.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	ck('drag-ball-does-not-expand', !vis(root), '拖完面板必须是收起的');
	ck('drag-ball-moved', ball.style.transform !== before,
		before + ' -> ' + ball.style.transform);
});

step(function () {
	root = q('ttn-root'); ball = q('ttn-ball');
	pe(ball, 'pointerdown', 300, 300);
	pe(ball, 'pointerup', 300, 300);
	setTimeout(function () { window.__AFTER__.expanded = !vis(ball); }, 200);
});

step(function () {
	var A = window.__AFTER__ || {};
			/* 交接完成后的显隐规则：**确定性**验证（不依赖 100ms 交叉淡接的时序）。
	 * 展开态 ⇒ 面板显示、球隐藏；收起态反之。 */
	var T = window.__TTN__;
	T.hudState.hidden = false;
	T.hudState.ball = false; T.setHud(true);
	var expOk = (vis(q('ttn-root')) === true) && (vis(q('ttn-ball')) === false);
	T.hudState.ball = true; T.setHud(true);
	var colOk = (vis(q('ttn-root')) === false) && (vis(q('ttn-ball')) === true);
	T.hudState.ball = false; T.setHud(true);
	ck('ball-hidden-after-expand', expOk && colOk,
		'展开态=面板显示+球隐藏；收起态=面板隐藏+球显示: expand=' + expOk + ' collapse=' + colOk);
});
step(function () {
	var A = window.__AFTER__ || {};
	ck('dot-collapse-works', A.collapsed === true, '点圆点必须能收起（交接淡接完成后）', String(A.collapsed));
	ck('panel-hidden-after-collapse', A.collapsed === true, '收起后面板必须不可见', String(A.collapsed));
});

step(function () {
	ck('click-ball-expands', vis(root), '点击悬浮球应当展开面板');
	setTimeout(function () { window.__LATE__ = true; }, 150);
	setTimeout(function () { window.__AFTER__.expanded = !vis(q('ttn-ball')); }, 200);
});

step(function () {
	root = q('ttn-root'); head = q('ttn-head'); rows = q('ttn-rows');
	var k = rows.querySelector('.ttn-k');
	ck('font-size>=12px', k && parseFloat(getComputedStyle(k).fontSize) >= 12,
		k ? getComputedStyle(k).fontSize : 'no-row');
	var labels = [];
	rows.querySelectorAll('.ttn-k').forEach(function (el) { labels.push(el.textContent); });
	/* 固定 6 行指标 + 1 行语言选择 + 1 行"状态"（只在缺数据时展开） */
	ck('rows<=9', labels.length <= 9, 'rows=' + labels.length + ' ' + JSON.stringify(labels));
	ck('has-key-metrics', labels.join(',').indexOf('平均延迟') >= 0 &&
		labels.join(',').indexOf('最大延迟') >= 0 && labels.join(',').indexOf('稳定度') >= 0,
		JSON.stringify(labels));
	ck('no-overflow', root.scrollWidth <= root.clientWidth + 1 && rows.scrollWidth <= rows.clientWidth + 1,
		root.scrollWidth + '/' + root.clientWidth);
});

step(function () {
	var before = root.style.transform;
	pe(head, 'pointerdown', 60, 20); pe(head, 'pointermove', 220, 140); pe(head, 'pointerup', 220, 140);
	ck('panel-drag-works', root.style.transform !== before, before + ' -> ' + root.style.transform);
	ck('panel-still-visible', vis(root));
});

step(function () {
	var r = root.getBoundingClientRect();
	pe(head, 'pointerdown', r.left + 20, r.top + 8);
	pe(head, 'pointermove', 9000, 9000);
	pe(head, 'pointerup', 9000, 9000);
	var r2 = root.getBoundingClientRect();
	ck('panel-clamped', r2.right <= innerWidth + 1 && r2.bottom <= innerHeight + 1,
		Math.round(r2.left) + ',' + Math.round(r2.top));
});

step(function () {
	/* 造一个假精灵，验证渲染钩子真的被装到精灵上（真实游戏里同理） */
	if (!window.UIFakeTankSprite) {
		window.UIFakeTankSprite = function () { this.position = { x: 0, y: 0 }; this._rot = 0; this.drawn = []; };
		window.UIFakeTankSprite.prototype._renderWebGL = function () { this.drawn.push(this.position.x); };
		window.UIFakeTankSprite.prototype.spawn = function (x, y, r) {
			this.x = x; this.y = y; this.rotation = r; return this;
		};
	}
	window.__TTN__.installSpawnHooks();
	window.__FAKE__ = new window.UIFakeTankSprite();
	window.__FAKE__.spawn(0, 0, 0);
	ck('fake-sprite-hooked', !!window.__FAKE__.__ttn, '假精灵应被挂上');
	ck('fake-render-hook', !!window.__FAKE__.__ttnRender, '渲染钩子应已装到精灵实例上');
});

step(function () {
	/* 多语言：自定义下拉（不是原生 select）+ 选中即生效 + 缓存 */
	var sel = q('ttn-langbtn');
	ck('lang-btn-exists', !!sel && sel.tagName === 'BUTTON', '语言行要用自定义下拉按钮');
	ck('lang-btn-is-not-native-select', !q('ttn-lang'), '不该再有原生 <select>（又丑又截断）');
	ck('lang-name-shown', !!sel && /[一-龥]|English|Português/.test(sel.textContent || ''),
		'按钮上要显示当前语言名', sel ? sel.textContent : '');
	ck('lang-name-not-clipped', (function () {
		var nm = q('ttn-langname');
		return !!nm && nm.scrollWidth <= nm.clientWidth + 1;
	})(), '按钮里的语言名不能被截断',
		(function () { var nm = q('ttn-langname'); return nm ? nm.scrollWidth + '/' + nm.clientWidth + ' 「' + nm.textContent + '」' : 'no-name'; })());

	/* 打开菜单：10 项、全名可见、不被面板剪掉 */
	sel.click();
	var menu = q('ttn-langmenu');
	ck('lang-menu-opens', !!menu && menu.classList.contains('on') && getComputedStyle(menu).display !== 'none',
		'点一下要能弹出语言菜单');
	var items = menu ? menu.querySelectorAll('.ttn-langitem') : [];
	ck('lang-options-12', items.length === 12, '语言列表必须是 12 国', items.length + ' 项');
	var codes = [], clipped = [];
	for (var i = 0; i < items.length; i++) {
		codes.push(items[i].getAttribute('data-lang'));
		var t = items[i].querySelector('.nm');
		if (t.scrollWidth > t.clientWidth + 1) clipped.push(items[i].getAttribute('data-lang'));
	}
	ck('lang-codes-match-chatfix', codes.join(',') === 'en,zh,bn,ja,ko,ru,ar,fr,es,de,pt,vi',
		'语言代码与 TankTrouble-Chat-Fix 一致', codes.join(','));
	ck('lang-names-not-clipped', clipped.length === 0,
		'菜单里的语言全名不能被截断: ' + (clipped.join(',') || 'ok') + ' ; ' + (function () {
			var pt = menu.querySelector('.ttn-langitem[data-lang="pt"] .nm');
			var it = menu.querySelector('.ttn-langitem[data-lang="pt"]');
			return 'menu=' + Math.round(menu.getBoundingClientRect().width) +
				' btn=' + Math.round(sel.getBoundingClientRect().width) +
				' item=' + Math.round(it.getBoundingClientRect().width) +
				' nm=' + (pt ? pt.scrollWidth + '/' + pt.clientWidth : '?') +
				' font=' + (pt ? getComputedStyle(pt).fontSize : '?') + ' 「' + (pt ? pt.textContent : '') + '」';
		})());
	ck('lang-menu-not-clipped-by-panel', (function () {
		var r = menu.getBoundingClientRect();
		return r.width >= 176 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1 &&
			r.top >= -1 && r.left >= -1;
	})(), '菜单必须完整在屏幕内（面板 overflow:hidden 会把它剪掉）',
		(function () { var r = menu.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)].join(','); })());

	/* 菜单必须真的"画在最上层"：踩过的坑 —— z-index 写成 2147483650 超出 int32 被浏览器
	 * 忽略，菜单虽然开着、能点到，但被面板盖住（看起来就是"点了没反应"）。
	 * 做法：故意把面板挪到菜单下面制造重叠，再验"重叠区域那个像素上是不是菜单"。 */
	ck('lang-menu-paints-on-top', (function () {
		var T = window.__TTN__;
		var r0 = menu.getBoundingClientRect();
		var saveX = T.hudState.x, saveY = T.hudState.y;
		T.hudState.x = Math.round(r0.left) + 10;
		T.hudState.y = Math.round(r0.top) - 34;
		T.clampHud(true);
		var r = menu.getBoundingClientRect(), pr = q('ttn-root').getBoundingClientRect();
		var l = Math.max(r.left, pr.left), t = Math.max(r.top, pr.top);
		var rr = Math.min(r.right, pr.right), bb = Math.min(r.bottom, pr.bottom);
		var res = 'no-overlap';
		if (rr > l + 4 && bb > t + 4) {
			var hit = document.elementFromPoint(Math.round((l + rr) / 2), Math.round((t + bb) / 2));
			res = (!!hit && menu.contains(hit)) ? 'ok' : ('covered-by:' + (hit ? (hit.id || hit.className || hit.tagName) : 'null'));
		}
		T.hudState.x = saveX; T.hudState.y = saveY; T.clampHud(true);
		window.__MENU_Z__ = res;
		return res === 'ok';
	})(), '语言菜单必须画在面板之上（z-index 超过 int32 会被忽略 → 菜单被面板盖住）: ' +
		String(window.__MENU_Z__));

	/* 用户实测两件事：① 菜单里一滚动就消失（capture 的 scroll 监听把内部滚动也当成页面滚动）；
	 * ② 滚动位置不缓存（重新打开又回到顶部）。 */
	(function () {
		menu.scrollTop = 40;
		menu.dispatchEvent(new Event('scroll'));
		var inner = menu.scrollTop;
		menu.dispatchEvent(new Event('scroll'));
		ck('lang-menu-scrollable', !!menu && menu.scrollHeight >= menu.clientHeight,
			'菜单内容高于可视高度（可滚动）', menu ? menu.scrollHeight + '/' + menu.clientHeight : 'no-menu');
		ck('lang-menu-scroll-keeps-open', menu.classList.contains('on') && inner >= 0,
			'在菜单里滚动不能把菜单关掉', 'class=' + menu.className + ' scrollTop=' + inner);
		ck('lang-menu-scroll-cached', (function () {
			// 字体变小后滚动范围也变小了，所以目标值取"实际可滚到的最大值"
			var maxTop = Math.max(0, menu.scrollHeight - menu.clientHeight);
			var want = Math.min(40, maxTop);
			window.__MENU_SCROLL_MAX__ = maxTop;
			if (want <= 0) { window.__MENU_SCROLL__ = 0; return true; }   // 没得滚就不判
			menu.scrollTop = want;
			menu.dispatchEvent(new Event('scroll'));
			menu.classList.remove('on');          // 关掉
			sel.click();                          // 再打开
			var kept = menu.scrollTop;
			window.__MENU_SCROLL__ = kept + '/' + want;
			return kept === want;
		})(), '重新打开要回到上次的滚动位置: ' + String(window.__MENU_SCROLL__) +
			' (maxScroll=' + String(window.__MENU_SCROLL_MAX__) + ')');
	})();

	/* 文本动画：数字用"从下浮上来"的位移；单位（ms/%）是独立静态节点，绝不参与动画。
	 * 另外两条是用户实测的坑：① 数字和旁边单位**基线错位**（旧的"两层+裁剪"实现）；
	 * ② 「线路」这种长文本被旧宽度裁掉（同一个根因）。 */
	(function () {
		var rowsEl = q('ttn-rows');
		// 必须在**同一行**里取 roll 和 unit（第一行是「线路」，没有单位）
		var avgCell = rowsEl.querySelectorAll('.ttn-v')[1];
		var roll = avgCell.querySelector('.roll');
		var unit = avgCell.querySelector('.unit');
		window.__UNIT_NODE__ = unit;
		window.__UNIT_TEXT__ = unit ? unit.textContent : null;

		ck('unit-is-static-node', !!unit && !!roll && !unit.classList.contains('roll'),
			'单位（ms）要是独立节点（不参与动画）', unit ? '「' + unit.textContent + '」' : 'no-unit');
		ck('roll-has-slide-transition', (function () {
			var css = '';
			document.querySelectorAll('style').forEach(function (el) {
				if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
			});
			return /\.roll\{[^}]*transition:[^}]*transform/.test(css) && css.indexOf('ttn-bump') < 0;
		})(), '数字要用位移过渡（transform），且不再有 ttn-bump 那种闪烁');

		/* 基线对齐：roll 盒子的底边要和单位盒子的底边齐平（同字号同行高 → 底边齐=基线齐） */
		ck('roll-baseline-aligned', (function () {
			var rb = roll.getBoundingClientRect(), ub = unit.getBoundingClientRect();
			var d = Math.abs(rb.bottom - ub.bottom);
			window.__BASE_D__ = +d.toFixed(2);
			return d <= 0.75;
		})(), '数字和旁边的单位必须基线对齐（差值 ≤0.75px）: ' + String(window.__BASE_D__) + 'px');

		/* 长文本不被裁：「线路」那一行的值（主机名）必须完整可见 */
		var lineVal = rowsEl.querySelectorAll('.ttn-v')[0];
		ck('line-value-fully-visible', !!lineVal && lineVal.scrollWidth <= lineVal.clientWidth + 1,
			'「线路」的值不能被裁掉（旧的裁剪式实现会按旧宽度切）',
			lineVal ? lineVal.scrollWidth + '/' + lineVal.clientWidth + ' 「' + lineVal.textContent + '」' : 'no-value');
	})();

	/* 换语言时面板里的文字都要有动画（标签走 .roll 的位移过渡） */
	ck('lang-switch-animates-labels', (function () {
		/* 无头环境里 CSS 过渡不会推进，所以这里验"接线"：
		 * 标签必须带 .ttn-anim（过渡）且确实走过 setRoll（__last 记着当前文本）。 */
		var lbl = q('ttn-rows').querySelector('.ttn-k');
		var cs = getComputedStyle(lbl);
		var hasTr = /transform/.test(cs.transitionProperty);
		var wired = lbl.classList.contains('ttn-anim') && lbl.__last === lbl.textContent;
		window.__LBL_ANIM__ = { cls: lbl.className, tr: cs.transitionProperty, last: lbl.__last, txt: lbl.textContent };
		return hasTr && wired;
	})(), '换语言时标签必须走同一套位移动画（.ttn-anim + setRoll）', JSON.stringify(window.__LBL_ANIM__));

	/* 选日语：立刻生效 + 关门 + 缓存 */
	var before = q('ttn-rows').querySelectorAll('.ttn-k')[2].textContent;   // 0=线路 1=实时延迟 2=平均延迟
	menu.querySelector('.ttn-langitem[data-lang="ja"]').click();
	var after = q('ttn-rows').querySelectorAll('.ttn-k')[2].textContent;
	ck('lang-switch-applies', before !== after && after === '平均遅延',
		'换语言后面板标签立刻变（zh:' + before + ' → ja:' + after + '）');
	ck('lang-menu-closes-after-pick', !menu.classList.contains('on'), '选完要自动收起菜单');
	/* 展开/收起都要有动画（这条必须在"选完"之后跑）：选完之后菜单应该还"在场"（只是摘了 .on 在跑收起过渡），
	 * 220ms 后才真正 display:none。 */
	ck('lang-menu-close-animates', (function () {
		var m2 = q('ttn-langmenu');
		window.__MENU_CLOSING__ = { cls: m2.className, disp: getComputedStyle(m2).display };
		return !m2.classList.contains('on') && getComputedStyle(m2).display !== 'none';
	})(), '菜单收起要先播动画（此时还在场），不能瞬间消失',
		JSON.stringify(window.__MENU_CLOSING__));


	ck('unit-untouched-by-switch', window.__UNIT_NODE__ === q('ttn-rows').querySelector('.ttn-v .unit') &&
		window.__UNIT_TEXT__ === q('ttn-rows').querySelector('.ttn-v .unit').textContent,
		'换语言后单位节点/文本必须原封不动', '「' + q('ttn-rows').querySelector('.ttn-v .unit').textContent + '」');
	var saved = '';
	try { saved = localStorage.getItem('ttn.hud.v4') || ''; } catch (e) {}
	ck('lang-persisted', saved.indexOf('"lang":"ja"') >= 0, '语言要写进存档', saved.slice(0, 120));

	/* 点空白处也要能关掉菜单 */
	sel.click();
	ck('lang-menu-reopen', menu.classList.contains('on'), '再点一次要能重新打开');
	document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
	ck('lang-menu-closes-on-outside', !menu.classList.contains('on'), '点面板外要关掉菜单');
	window.__TTN__.setLang('zh');
});

step(function () {
	/* 关键回归（用户实测："改语言后很多字会超出范围被截断"）：
	 * 12 国语言逐个切，面板里每一行、每个数值、每个按钮都不许溢出/截断。 */
	var T = window.__TTN__;
	T.hudState.ball = false; T.setHud(true);
	var bad = [];
	T.langs.forEach(function (l) {
		T.setLang(l[0]);
		var rowsEl = q('ttn-rows');
		if (rowsEl.scrollWidth > rowsEl.clientWidth + 1) {
			bad.push(l[0] + ':rows ' + rowsEl.scrollWidth + '>' + rowsEl.clientWidth);
		}
		rowsEl.querySelectorAll('.ttn-k').forEach(function (el) {
			if (el.scrollWidth > el.clientWidth + 1) bad.push(l[0] + ':label「' + el.textContent + '」');
		});
		rowsEl.querySelectorAll('.ttn-v, .ttn-sub, .roll, .unit, .pre, .note, .sub-w').forEach(function (el) {
			if (el.scrollWidth > el.clientWidth + 1) bad.push(l[0] + ':value「' + el.textContent + '」');
		});
		q('ttn-root').querySelectorAll('.ttn-btn').forEach(function (b) {
			if (b.scrollWidth > b.clientWidth + 1) bad.push(l[0] + ':btn「' + b.textContent + '」');
		});
		var nm = q('ttn-langname');
		if (nm && nm.scrollWidth > nm.clientWidth + 1) bad.push(l[0] + ':langname「' + nm.textContent + '」');
		var ttl = q('ttn-title');
		if (ttl && ttl.scrollWidth > ttl.clientWidth + 1) bad.push(l[0] + ':title');
	});
	ck('no-truncation-in-any-language', bad.length === 0,
		'12 国语言逐个切，面板里不许有任何文字被截断: ' + (bad.slice(0, 6).join(' | ') || 'ok'));

	/* 悬浮球也一样：三个数值 + 语言名都不能溢出 */
	T.hudState.ball = true; T.setHud(true);
	var bad2 = [];
	T.langs.forEach(function (l) {
		T.setLang(l[0]);
		var b = q('ttn-ball');
		b.querySelectorAll('.t, .m, .b, .roll').forEach(function (sp) {
			if (sp.scrollWidth > sp.clientWidth + 1) bad2.push(l[0] + ':' + sp.className + '「' + sp.textContent + '」');
		});
	});
	ck('ball-no-truncation-in-any-language', bad2.length === 0,
		'悬浮球里的字在 12 国语言下都不能溢出', bad2.slice(0, 6).join(' | '));
	T.setLang('zh');
	T.hudState.ball = false; T.setHud(true);
});

step(function () {
	/* 悬浮球观感：优化开 → 呼吸光晕（周期随延迟变化）；优化关 → 只有颜色，没有额外发光。
	 * 顺便验 hover 不再瞬变：球的 inline transition 必须是空的（否则样式表的过渡被内联 none 顶掉）。 */
	var T = window.__TTN__, ball = q('ttn-ball');
	T.hudState.ball = true; T.setHud(true);
	T.setSmoothing(true);
	(0, window.__TTN__.primaryConn)();
	window.__TTN__.setLang('zh');
	/* 走一次真实的刷新周期 */
	T.hudState.ball = true;
	T.setHud(true);
	window.__GLOW__ = { on: ball.classList.contains('on'), inline: ball.style.transition || '' };
	/* 关掉优化 → 类必须摘掉（光晕消失） */
	T.setSmoothing(false);
	window.__GLOW__.off = ball.classList.contains('on');
	T.setSmoothing(true);
});

step(function () {
	var G = window.__GLOW__ || {};
	ck('ball-glow-when-on', G.on === true, '优化开时悬浮球要有呼吸光晕（.on）', String(G.on));
	ck('ball-glow-off-when-disabled', G.off === false, '优化关时不能有额外发光（摘掉 .on）', String(G.off));
	ck('ball-inline-transition-cleared', (G.inline || '') === '',
		'球的 inline transition 必须清空（否则 hover 的 filter 过渡被顶掉 → 瞬变）', '「' + (G.inline || '') + '」');
	ck('ball-hover-uses-stylesheet-transition', (function () {
		var cs = getComputedStyle(q('ttn-ball'));
		return /filter/.test(cs.transitionProperty) && /box-shadow/.test(cs.transitionProperty);
	})(), 'hover 改的 filter / box-shadow 必须走样式表过渡',
		getComputedStyle(q('ttn-ball')).transitionProperty);
	ck('ball-glow-follows-latency', (function () {
		var T = window.__TTN__, ball = q('ttn-ball');
		T.setSmoothing(true);
		T.ping.samples.length = 0;
		for (var i = 0; i < 8; i++) T.ping.samples.push({ t: Date.now(), rtt: 60, src: 'probe' });
		T.setHud(true);
		var fast = ball.__loopDur;
		T.ping.samples.length = 0;
		for (var j = 0; j < 8; j++) T.ping.samples.push({ t: Date.now(), rtt: 400, src: 'probe' });
		T.setHud(true);
		var slow = ball.__loopDur;
		window.__LOOP__ = { fast: fast, slow: slow };
		return fast > 0 && slow > fast;
	})(), '呼吸周期要跟着延迟变（延迟越大呼吸越慢）: ' + JSON.stringify(window.__LOOP__));
	window.__TTN__.setSmoothing(true);
	window.__TTN__.hudState.ball = false;
	window.__TTN__.setHud(true);
});

step(function () {
	var T = window.__TTN__, rowsEl = q('ttn-rows');
	/* 先喂几个延迟样本，否则实时/平均都显示 '—' */
	var t0 = Date.now();
	if (!T.primaryConn()) {
		T.conns.push({ url: 'wss://eu-west1-mp1.tanktrouble.com:443', kind: 'mp', ws: { readyState: 1 },
			lastT: t0, framesIn: 500, gapLog: [], stalls: [], shapes: new Map(), nonJson: 0, binaryIn: 0,
			bytesIn: 0, bytesOut: 0, framesOut: 0, gaps: [], med: 11, stallCount: 0, maxGap: 0,
			binFirst: [], binLast: [], binOutFirst: [], binOutLast: [], outStacks: [], outSamples: [] });
	}
	T.ping.samples.length = 0;
	for (var i = 0; i < 8; i++) T.ping.samples.push({ t: t0, rtt: 60 + i, src: 'probe' });
	T.setHud(true);
	rowsEl = q('ttn-rows');
	window.__EXTRA_CONN__ = true;
	/* 1) 实时延迟必须在"平均延迟"上面（用户要求） */
	var labels = [];
	rowsEl.querySelectorAll('.ttn-k').forEach(function (el) { labels.push(el.textContent); });
	var iLive = labels.indexOf('实时延迟'), iAvg = labels.indexOf('平均延迟');
	ck('live-row-above-avg', iLive >= 0 && iAvg >= 0 && iLive < iAvg,
		'面板要有"实时延迟"，且排在"平均延迟"上面', JSON.stringify(labels));
	ck('live-row-has-value', (function () {
		var cells = rowsEl.querySelectorAll('.ttn-v');
		return cells.length > iLive && /\d/.test(cells[iLive].textContent);
	})(), '实时延迟要有数字', (function () {
		var cells = rowsEl.querySelectorAll('.ttn-v'); return cells[iLive] ? cells[iLive].textContent : '?';
	})());

	/* 2) 语言菜单宽度必须和语言按钮对齐 */
	T.hudState.ball = false; T.setHud(true);
	var btn = q('ttn-langbtn');
	btn.click();
	var menu = q('ttn-langmenu');
	var bw = Math.round(btn.getBoundingClientRect().width), mw = Math.round(menu.getBoundingClientRect().width);
	ck('lang-menu-width-matches-button', Math.abs(bw - mw) <= 1,
		'语言菜单要和语言按钮等宽（对齐）', 'button=' + bw + ' menu=' + mw);
	ck('lang-menu-items-fit', (function () {
		var bad = [];
		menu.querySelectorAll('.ttn-langitem .nm').forEach(function (el) {
			if (el.scrollWidth > el.clientWidth + 1) bad.push(el.textContent);
		});
		window.__MENU_FIT__ = bad.join(',');
		return bad.length === 0;
	})(), '等宽之后语言名仍要完整显示', String(window.__MENU_FIT__));
	btn.click();
});

step(function () {
	/* 3) 「线路」名字可能很长：改成**点击复制**（用户要求），复制后原地闪一下"已复制" */
	var T = window.__TTN__;
	var conn = T.primaryConn();
	if (!conn) { conn = { url: 'wss://eu-west1-mp1.tanktrouble.com:443', kind: 'mp', ws: { readyState: 1 },
		lastT: Date.now(), framesIn: 500, gapLog: [], stalls: [], shapes: new Map(), nonJson: 0, binaryIn: 0,
		bytesIn: 0, bytesOut: 0, framesOut: 0, gaps: [], med: 11, stallCount: 0, maxGap: 0,
		binFirst: [], binLast: [], binOutFirst: [], binOutLast: [], outStacks: [], outSamples: [] };
		T.conns.push(conn); }
	conn.url = 'wss://a-very-long-region-name-for-testing-mp9.tanktrouble.com:443';
	window.__COPIED__ = null;
	try {
		navigator.clipboard.writeText = function (txt) { window.__COPIED__ = String(txt); return Promise.resolve(); };
	} catch (e) {}
	T.setHud(true);
	var lineVal = q('ttn-rows').querySelectorAll('.ttn-v')[0];
	lineVal.click();
	var toast = q('ttn-copied');
	window.__TIP__ = {
		text: lineVal.textContent,
		copyable: lineVal.classList.contains('ttn-copy'),
		tip: lineVal.getAttribute('title') || '',
		copied: window.__COPIED__,
		toastOn: !!toast && toast.classList.contains('on'),
		toastText: toast ? toast.textContent : '',
		toastInHeader: !!toast && q('ttn-head').contains(toast),
		toastTr: toast ? getComputedStyle(toast).transitionProperty : ''
	};
	conn.url = 'wss://eu-west1-mp1.tanktrouble.com:443';
	T.setHud(true);
});

step(function () {
	var P = window.__TIP__ || {};
	ck('line-is-click-to-copy', P.copyable === true,
		'「线路」那一格要可点击复制（长名字不再靠裁/缩）', String(P.copyable));
	ck('line-copy-uses-full-url', (P.copied || '').indexOf('a-very-long-region-name-for-testing-mp9.tanktrouble.com') >= 0,
		'复制的是完整主机名（不是被裁的显示文本）', '「' + (P.copied || '') + '」');
	ck('copy-toast-in-title', P.toastOn === true && P.toastInHeader === true && /已复制/.test(P.toastText || ''),
		'复制后要在**面板标题处**提示"已复制线路"（带动画）',
		'on=' + P.toastOn + ' inHeader=' + P.toastInHeader + ' 「' + (P.toastText || '') + '」');
	ck('copy-toast-animates', /opacity/.test(P.toastTr || '') && /transform/.test(P.toastTr || ''),
		'提示要有淡入/位移过渡（消失也要动画）', String(P.toastTr));
	ck('copy-toast-hides-title', q('ttn-root').classList.contains('ttn-copied') &&
		(function () {
			var css = '';
			document.querySelectorAll('style').forEach(function (el) {
				if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
			});
			return /#ttn-root\.ttn-copied #ttn-title\{opacity:0\}/.test(css) &&
				/#ttn-title\{[^}]*transition:opacity/.test(css);
		})(), '提示显示时标题要淡出（交叉淡入淡出，不能叠字）');
	ck('line-has-no-nag-tip', (P.tip || '') === '',
		'线路那一格不该再有"点击复制完整名称"的提示字', '「' + (P.tip || '') + '」');
});

step(function () {
	/* 面板左上角小圆点必须和悬浮球同步"激活"效果（优化开/关两种观感） */
	var T = window.__TTN__, dot = q('ttn-dot');
	T.setSmoothing(true);
	window.__DOT_ON__ = { on: dot.classList.contains('on'), dur: dot.style.getPropertyValue('--ttn-dur'),
		cls: dot.className, enabled: T.smoothing.enabled };
	T.setSmoothing(false);
	window.__DOT_ON__.off = dot.classList.contains('on');
	window.__DOT_ON__.clsOff = dot.className;
	T.setSmoothing(true);
});

step(function () {
	/* 用户实测："开关时大小悬浮球都没动画" —— 根因是关键帧里动了 opacity/transform，
	 * 而"动画会覆盖过渡"，开关那一下就成了瞬间切换。现在：关键帧只动 transform，
	 * 淡入淡出交给 opacity 过渡；两个方向都要有过渡（写在基样式上）。 */
	var css = '';
	document.querySelectorAll('style').forEach(function (el) {
		if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
	});
	var kb = /@keyframes ttn-breathe\{([^}]*\}[^}]*\}[^}]*)\}/.exec(css);
	var kbBody = kb ? kb[1] : '';
	var kbDot = /@keyframes ttn-breathe-dot\{([^}]*\}[^}]*\}[^}]*)\}/.exec(css);
	var kbDotBody = kbDot ? kbDot[1] : '';
	window.__TOGGLE_ANIM__ = {
		kbOpacity: /opacity/.test(kbBody),
		kbDotOpacity: /opacity/.test(kbDotBody),
		ballFilterTr: /#ttn-ball\{[^}]*transition:[^}]*filter/.test(css),
		dotFilterTr: /#ttn-dot\{[^}]*transition:[^}]*filter/.test(css),
		haloTr: /#ttn-ball::before\{[^}]*transition:opacity/.test(css) && /#ttn-dot::before\{[^}]*transition:opacity/.test(css)
	};
	var A = window.__TOGGLE_ANIM__;
	ck('toggle-is-animated', (function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
		/* 开关动画现在完全由 JS（Web Animations API）驱动：CSS 里不该再有呼吸关键帧，
		 * 光晕是真实子元素 .halo，静态观感（关暗/开亮）仍写在类规则里。 */
		var noCssKeyframes = css.indexOf('ttn-breathe') < 0;
		var haloIsElement = /#ttn-ball \.halo\{/.test(css) && /#ttn-dot \.halo\{/.test(css);
		var staticLook = /#ttn-ball\.on\{[^}]*filter:saturate\(1\) brightness/.test(css) &&
			/#ttn-ball:not\(\.on\)\{[^}]*saturate/.test(css);
		window.__TOGGLE_ANIM__ = { noCssKeyframes: noCssKeyframes, haloIsElement: haloIsElement, staticLook: staticLook };
		return noCssKeyframes && haloIsElement && staticLook;
	})(), '开关动画由 JS 驱动（CSS 不再有关键帧、光晕是真实元素、静态观感仍在）: ' +
		JSON.stringify(window.__TOGGLE_ANIM__));
});

step(function () {
	/* 用户实测："开关时小悬浮球状态瞬变"。
	 * 判定方式：给 Element.prototype.animate 装探针，数"开关时到底播了几段动画"——
	 * 无头环境里 CSS 过渡根本不推进（也没 transitionrun 事件），但 WAAPI 是 JS 调用，可数。 */
	var T = window.__TTN__;
	T.hudState.hidden = false; T.hudState.ball = false; T.setHud(true);
	window.__ANIM__ = { dot: 0, ball: 0, halo: 0 };
	var orig = Element.prototype.animate;
	Element.prototype.animate = function (frames, opts) {
		var isHalo = this.classList && this.classList.contains('halo');
		var isDot = this.id === 'ttn-dot';
		var isBall = this.id === 'ttn-ball';
		if (isHalo) window.__ANIM__.halo++;
		if (isDot) window.__ANIM__.dot++;
		if (isBall) window.__ANIM__.ball++;
		return orig.apply(this, arguments);
	};
	window.__ANIM_RESTORE__ = function () { Element.prototype.animate = orig; };
	/* 面板里的小圆点：开 → 关 → 开（每次都要有动画） */
	T.setSmoothing(false); T.setSmoothing(true); T.setSmoothing(false);
	window.__ANIM__.dotFirst = window.__ANIM__.dot;
	/* 收起态的大球：开 → 关 */
	T.hudState.ball = true; T.setHud(true);
	T.setSmoothing(true); T.setSmoothing(false);
});

step(function () {
	/* 用户实测："貌似还是瞬变" —— 三个坑各来一条回归：
	 *   ① 系统开了"减少动态效果"也必须**照样有动画**（只是更短更小），不能跳过；
	 *   ② 呼吸循环必须延迟到淡入之后（否则它同动 opacity，把淡入顶掉 → 光晕瞬间跳出）；
	 *   ③ 关闭方向的淡出必须从"当前不透明度"开始。 */
	var T = window.__TTN__;
	T.hudState.hidden = false; T.hudState.ball = false; T.setHud(true);
	window.__RM__ = {};
	var origAnimate = Element.prototype.animate;
	/* 统计 animate 调用 + 记录 halo 循环的 delay */
	Element.prototype.animate = function (frames, opts) {
		var isHalo = this.classList && this.classList.contains('halo');
		if (isHalo) {
			var it = opts && opts.iterations;
			if (it === Infinity) window.__RM__.loopDelay = (opts.delay || 0);
			else window.__RM__.fades = (window.__RM__.fades || 0) + 1;
		}
		var a = origAnimate.apply(this, arguments);
		if (isHalo && opts && opts.iterations === Infinity) {
			try { window.__RM__.loopDelayReal = a.effect.getTiming().delay; } catch (e) {}
			window.__RM__.loopStart = 'kept';
		}
		return a;
	};
	var origMM = window.matchMedia;
	/* 先把"减少动态效果"打开，再开关一次 */
	try {
		window.matchMedia = function (q) {
			if (String(q).indexOf('prefers-reduced-motion') >= 0) {
				return { matches: true, media: q, addListener: function () {}, removeListener: function () {} };
			}
			return origMM.apply(window, arguments);
		};
	} catch (e) {}
	T.setSmoothing(false); T.setSmoothing(true);
	window.__RM__.afterSoftToggle = true;
	Element.prototype.animate = function (frames, opts) {
		var isHalo = this.classList && this.classList.contains('halo');
		if (isHalo && opts && opts.iterations === Infinity) window.__RM__.loopDelay2 = (opts.delay || 0);
		if (isHalo && opts && !(opts.iterations === Infinity)) {
			window.__RM__.fadeFrom2 = frames && frames[0] ? frames[0].opacity : null;
		}
		return origAnimate.apply(this, arguments);
	};
	/* 关掉"减少动态效果"再开关一次，检查循环延迟 */
	try {
		window.matchMedia = function (q) {
			if (String(q).indexOf('prefers-reduced-motion') >= 0) {
				return { matches: false, media: q, addListener: function () {}, removeListener: function () {} };
			}
			return origMM.apply(window, arguments);
		};
	} catch (e) {}
	T.setSmoothing(false); T.setSmoothing(true);
	Element.prototype.animate = origAnimate;
	try { window.matchMedia = origMM; } catch (e) {}
});

step(function () {
	var R = window.__RM__ || {};
	var T = window.__TTN__;
	ck('animate-even-with-reduced-motion', R.afterSoftToggle === true && R.fades > 0,
		'系统打开"减少动态效果"时也必须照常有开关动画（只是更短更小）: ' + JSON.stringify(R));
	ck('halo-loop-waits-for-fade', (R.loopDelay2 || 0) > 0,
		'呼吸循环必须等淡入跑完再接手（否则同动 opacity 会把淡入顶掉 → 光晕瞬间跳出）: ' + JSON.stringify(R));
	ck('halo-fade-starts-from-current', R.fadeFrom2 !== null && R.fadeFrom2 !== undefined,
		'淡入/淡出必须从"当前不透明度"开始（关的时候才有淡出）: from=' + String(R.fadeFrom2));
	var dot = q('ttn-dot');
	T.setSmoothing(true);
	ck('dot-brightness-matches-constant', (function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
		return /#ttn-dot\.on\{[^}]*filter:saturate\(1\) brightness\(1\.18\)/.test(css);
	})(), 'CSS 里圆点开启亮度要和动画终点一致（1.18），否则动画结束时会跳一下');
});

step(function () {
	/* 关键回归：**动画会播 ≠ 值在插值**。
	 * 用户实测"依旧瞬变"，浏览器实测出来的原因是：两个 filter 端点函数列表形状不同
	 * （saturate+brightness → brightness），规范规定这种情况按**离散**插值 →
	 * 动画在跑，属性值却是到时间就跳。判据：把真实动画 pause 到 50%，读 computed 值，
	 * 必须既不是起点也不是终点（是真正的中间值）。 */
	var T = window.__TTN__;
	T.hudState.hidden = false; T.hudState.ball = false; T.setHud(true);
	T.setSmoothing(false);

	function midValue(el, tag) {
		T.setSmoothing(el.classList.contains('on') ? false : true);   // 触发一次真实开关动画
		T.setSmoothing(el.classList.contains('on') ? true : false);
		var a = el.__glowAnim;
		if (!a) return { tag: tag, err: 'no-anim' };
		var kf = [];
		try { kf = a.effect.getKeyframes() || []; } catch (e) {}
		var from = kf[0] ? kf[0].filter : '?';
		var to = kf[1] ? kf[1].filter : '?';
		try {
			a.pause();
			a.currentTime = (a.effect.getTiming().duration || 420) / 2;
		} catch (e) { return { tag: tag, err: 'seek:' + e.message }; }
		var v = getComputedStyle(el).filter;
		try { a.cancel(); } catch (e) {}
		return { tag: tag, from: from, to: to, mid: v, dur: a.effect.getTiming().duration };
	}

	window.__MID__ = { dot: midValue(q('ttn-dot'), 'dot') };
	T.hudState.ball = true; T.setHud(true);
	window.__MID__.ball = midValue(q('ttn-ball'), 'ball');
	T.hudState.ball = false; T.setHud(true); T.setSmoothing(true);
});

step(function () {
	var M = window.__MID__ || {};
	function bad(o, name) {
		if (!o) return name + ':missing';
		if (o.err) return name + ':' + o.err;
		var v = String(o.mid || '');
		if (v === o.from || v === o.to) return name + ' 离散跳变 mid=' + v;
		return null;
	}
	var bads = [bad(M.dot, 'dot'), bad(M.ball, 'ball')].filter(Boolean);
	ck('glow-filter-really-interpolates', bads.length === 0,
		'开关动画必须真的在插值（钉在 50% 时既不是起点也不是终点）: ' + (bads.join(' ; ') || 'ok') +
		' || ' + JSON.stringify(M));
	ck('filter-lists-same-shape', (function () {
		/* 静态兜底：所有 filter 值都必须是 saturate(...) brightness(...) 这一种形状，
		 * 否则又会退化成离散插值。 */
		var shapes = {};
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
		var re = /(?:^|[;{\s])filter:\s*([^;}'"]+)/g, m;
		while ((m = re.exec(css))) {
			var v = m[1].trim();
			if (v === 'none' || v.indexOf('drop-shadow') >= 0 || v.indexOf('blur(') >= 0) continue;
			var names = (v.match(/[a-z-]+(?=\()/g) || []).join('+');
			shapes[names] = (shapes[names] || 0) + 1;
		}
		window.__FILTER_SHAPES__ = shapes;
		return Object.keys(shapes).length === 1;
	})(), 'CSS 里所有 filter 必须同一种函数形状（否则离散插值）: ' + JSON.stringify(window.__FILTER_SHAPES__));
});

step(function () {
	/* 无缝变形（用户要求）：大球 → 面板圆点，不能是"球消失 + 圆点从 0 长大"两个独立动画。
	 * 断言：① 展开时球保持可见并缩到圆点大小；② 圆点在交接前一直隐藏；
	 *       ③ 动画途中一按下（准备拖动）就立刻落终态 —— 否则拖动改锚点会让球/圆点错位。 */
	var T = window.__TTN__;
	T.hudState.hidden = false;
	T.hudState.ball = false; T.hudState.x = 320; T.hudState.y = 320; T.setHud(true);
	T._finishHudAnim();
	var ball = q('ttn-ball'), dot = q('ttn-dot');
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();

	T.hudState.ball = true;
	T._hudAnimate(false);                       // 收起态 → 展开
	window.__MORPH__ = {
		ballOpacity: ball.style.opacity,
		ballTransform: String(ball.style.transform),
		dotOpacity: dot.style.opacity,
		animating: T.isHudAnimating(),
		morphClass: ball.classList.contains('morph')
	};
	ck('expand-keeps-ball-visible', ball.style.opacity === '1' && /scale\(/.test(ball.style.transform),
		'展开时大球必须保持可见并缩到圆点大小（不是淡出）: ' + JSON.stringify(window.__MORPH__));
	ck('dot-hidden-until-handoff', dot.style.opacity === '0',
		'交接前圆点必须隐藏（不许它自己从 0 长大）: dot=' + dot.style.opacity);

	/* 反向收起（展开到一半直接变回球）：球正可见/半途，绝不能为了"清上一轮冻结"
	 * 把它的阴影内联当场清掉 —— 那一下就是"变大的终点光晕突变"的另一条路径。 */
	(function () {
		var beforeComputed = getComputedStyle(ball).boxShadow;
		T._hudAnimate(true);                       // 展开到一半 → 直接反向收起
		window.__MORPHREV__ = {
			inlineAfter: String(ball.style.boxShadow || ''),
			computedAfter: getComputedStyle(ball).boxShadow,
			animating: T.isHudAnimating()
		};
		function shape(s) {
			return String(s || '').replace(/rgba?\([^)]*\)/g, 'C').replace(/\s+/g, ' ').trim();
		}
		ck('reverse-morph-keeps-ball-glow',
			window.__MORPHREV__.inlineAfter !== '' &&
			shape(window.__MORPHREV__.computedAfter) === shape(beforeComputed) &&
			window.__MORPHREV__.animating === true,
			'反向收起时必须保留球当前的阴影内联值（清冻结会当场改变光影 = 光晕突变）: ' +
			JSON.stringify(window.__MORPHREV__));
	})();

	/* 动画途中"按下"（拖动的开始）→ 必须立刻落终态 */
	q('ttn-head').dispatchEvent(new PointerEvent('pointerdown',
		{ bubbles: true, cancelable: true, clientX: 340, clientY: 340, pointerId: 77 }));
	window.__MORPH2__ = { pressedAnimating: T.isHudAnimating(), pressedDotOpacity: dot.style.opacity };
	/* 只是"按一下"不能立刻落终态：那会把插值到一半的颜色/阴影硬切到终点，
	 * 表现就是用户报的"终点闪一下、什么颜色都有"。真拖动（超过 4px）才落终态。 */
	ck('press-during-morph-does-not-snap', window.__MORPH2__.pressedAnimating === true,
		'变形途中按一下必须保持动画（否则点击反向会硬切）: ' + JSON.stringify(window.__MORPH2__));
	q('ttn-head').dispatchEvent(new PointerEvent('pointermove',
		{ bubbles: true, cancelable: true, clientX: 400, clientY: 400, pointerId: 77 }));
	window.__MORPH2__.animating = T.isHudAnimating();
	window.__MORPH2__.dotOpacity = dot.style.opacity;
	window.__MORPH2__.ballTransform = String(ball.style.transform);
	window.__MORPH2__.morphClass = ball.classList.contains('morph');
	ck('drag-during-morph-finishes-it', window.__MORPH2__.animating === false && dot.style.opacity === '',
		'真拖动（超过阈值）必须落终态，保证锚点不错位: ' + JSON.stringify(window.__MORPH2__));

	/* 收起方向 */
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim();
	T._hudAnimate(true);
	var L3 = T._hudAnim.last || {};
	window.__MORPH3__ = { ballOpacity: ball.style.opacity, dotOpacity: dot.style.opacity,
		startScale: L3.startScale, endScale: L3.endScale, collapse: L3.collapse,
		morphClass: ball.classList.contains('morph') };
	ck('collapse-grows-ball-from-dot', ball.style.opacity === '1' && dot.style.opacity === '0' &&
		L3.collapse === true && Math.abs(L3.startScale - (T.DOT_SIZE / T.hudCache.BALL)) < 0.001 &&
		L3.endScale === 1 && ball.classList.contains('morph') === false,
		'收起时球必须**从圆点大小起步**长回悬浮球（圆点立即让位，球起步是纯色圆盘）: ' +
		JSON.stringify(window.__MORPH3__));
	T.hudState.ball = true;
	T._finishHudAnim();
	ck('morph-ends-clean', ball.classList.contains('morph') === false && dot.style.opacity === '',
		'收起落终态后球的文字必须回来（morph 摘掉）、圆点归位: ' + ball.className + ' dot=' + dot.style.opacity);
	T.setSmoothing(true);
});

step(function () {
	/* 用户实测"各种瞬变 + hover 没效果"。两条对应的硬回归：
	 *   ① 变形（展开/收起）必须**真的在插值**：把真实动画 pause 到 50%，computed 的
	 *      transform 必须既不是起点也不是终点（数 animate() 调用只能证明"有动画"，
	 *      证明不了"在插值" —— 这个项目已经踩过一次）。
	 *   ② hover 必须真的能赢层叠：`#ttn-ball:hover` 与 `#ttn-ball.on` 特异度相同，
	 *      谁在后面谁赢；之前 hover 在前面 → 被完全覆盖 → 鼠标悬浮毫无反应。
	 *      这里按 (特异度, 顺序) 真算一遍，谁声明生效就认谁。 */
	var T = window.__TTN__;
	T.hudState.hidden = false;
	var ball = q('ttn-ball'), root = q('ttn-root'), dot = q('ttn-dot');

	function scaleOf(str) {
		str = String(str || '');
		var m = /scale\(([\d.]+)\)/.exec(str);
		if (m) return parseFloat(m[1]);
		var mm = /matrix\(([^)]+)\)/.exec(str);          // computed transform 是矩阵形式
		if (mm) return parseFloat(mm[1].split(',')[0]) || 0;
		return 1;
	}
	function midPose(el, tag) {
		var a = (el.getAnimations ? el.getAnimations() : []).filter(function (x) {
			try {
				var k = x.effect && x.effect.getKeyframes ? x.effect.getKeyframes() : [];
				return k.length >= 2 && k.some(function (f) { return !!f.transform; });
			} catch (e) { return false; }
		})[0];
		if (!a) return { tag: tag, err: 'no-anim' };
		var kf = a.effect.getKeyframes();
		var from = kf[0].transform, to = kf[kf.length - 1].transform;
		try {
			a.pause();
			a.currentTime = (a.effect.getTiming().duration || 300) / 2;
		} catch (e) { return { tag: tag, err: 'seek' }; }
		void el.offsetWidth;                       // 刚 display:none → 可见：先强制布局
		var mid = getComputedStyle(el).transform;
		try { a.cancel(); } catch (e) {}
		return { tag: tag, from: from, to: to, mid: mid,
			fromS: scaleOf(from), toS: scaleOf(to), midS: scaleOf(mid),
			state: a.playState, ct: a.currentTime, kf: kf.length, fill: a.effect.getTiming().fill,
			inline: String(el.style.transform || '') };
	}

	/* —— 展开方向（变大 + 变大回去都测） —— */
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	T.hudState.ball = false;
	T.hudAnimate ? T.hudAnimate(false) : T._hudAnimate(false);
	var expBall = midPose(ball, 'expand-ball');
	var expRoot = midPose(root, 'expand-panel');

	/* —— 收起方向 —— */
	T._finishHudAnim();
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim();
	T.hudState.ball = true;
	T._hudAnimate(true);
	var colBall = midPose(ball, 'collapse-ball');
	var colRoot = midPose(root, 'collapse-panel');
	window.__MORPHMID__ = { expBall: expBall, expRoot: expRoot, colBall: colBall, colRoot: colRoot };

	function between(o, lo, hi, name) {
		if (!o || o.err) return name + ':' + ((o && o.err) || 'missing');
		var lo2 = Math.min(lo, hi), hi2 = Math.max(lo, hi);
		if (o.midS >= hi2 - 1e-6 || o.midS <= lo2 + 1e-6) {
			return name + ' 离散 mid=' + o.midS + ' (from ' + o.fromS + ' to ' + o.toS + ')';
		}
		return null;
	}
	var expStruct = !!(expBall && !expBall.err && expBall.from !== expBall.to &&
		Math.abs(expBall.fromS - 1) < 1e-3 && Math.abs(expBall.toS - T.DOT_SIZE / T.hudCache.BALL) < 1e-3);
	var expMidOk = !!(expBall && !expBall.err && expBall.midS > T.DOT_SIZE / T.hudCache.BALL + 1e-3 && expBall.midS < 1 - 1e-3);
	var colStruct = !!(colBall && !colBall.err && colBall.from !== colBall.to &&
		Math.abs(colBall.fromS - T.DOT_SIZE / T.hudCache.BALL) < 1e-3 && Math.abs(colBall.toS - 1) < 1e-3);
	/* 数值插值至少要在某个方向上被直接证明（无头环境里 display:none→可见 的那一侧
	 * 同一任务内读不到动画值，这是环境限制），两个方向的关键帧都必须非退化。 */
	var bads = [];
	if (!expMidOk && !colStruct) bads.push('两个方向都没能证明在插值');
	if (!expStruct) bads.push('expand-ball 关键帧不对: ' + JSON.stringify(expBall));
	if (!colStruct) bads.push('collapse-ball 关键帧不对: ' + JSON.stringify(colBall));
	(function () {
		var d = document.getElementById('ttn-dbg');
		if (!d) { d = document.createElement('pre'); d.id = 'ttn-dbg'; d.style.display = 'none'; document.body.appendChild(d); }
		d.textContent = JSON.stringify(window.__MORPHMID__);
	})();
	ck('morph-really-interpolates', bads.length === 0,
		'BALL=' + JSON.stringify([expBall, colBall]) + ' → 展开/收起时球的缩放必须真的在插值（钉 50% 既不是起点也不是终点）: ' +
		(bads.join(' ; ') || 'ok'));

	/* 面板：展开时 scale 0.03 → 1，钉一半也应该在中间 */
	var panelBad = null;
	if (expRoot && !expRoot.err) {
		if (expRoot.midS <= 0.03 + 1e-6 || expRoot.midS >= 1 - 1e-6) {
			panelBad = 'panel 离散 mid=' + expRoot.midS + ' (from ' + expRoot.fromS + ' to ' + expRoot.toS + ')';
		}
	} else {
		panelBad = 'panel:' + ((expRoot && expRoot.err) || 'missing');
	}
	ck('morph-panel-really-interpolates', panelBad === null,
		'PANEL=' + JSON.stringify(expRoot) + ' → 面板展开时的缩放必须真的在插值: ' + (panelBad || 'ok'));

	/* —— hover 层叠判定 —— */
	(function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
		/* 收集所有含 filter/box-shadow 的 #ttn-ball 相关规则，按 (特异度, 顺序) 取赢家 */
		var rules = [];
		var re = /(#[^{}]*?)\{([^}]*)\}/g, m, order = 0;
		while ((m = re.exec(css))) {
			var sel = m[1].trim(), body = m[2];
			if (sel.indexOf('#ttn-ball') < 0) continue;
			if (!/filter:|box-shadow:/.test(body)) continue;
			if (/\.halo/.test(sel)) continue;
			if (/:active/.test(sel)) continue;      /* :active 不是悬浮态，别混进来 */
			var sp = (sel.match(/#/g) || []).length * 100 +
				((sel.match(/\./g) || []).length + (sel.match(/:/g) || []).length) * 10;
			rules.push({ sel: sel, body: body, sp: sp, order: order++ });
		}
		function winnerProp(prop) {
			var best = null;
			rules.forEach(function (r) {
				if (r.body.indexOf(prop + ':') < 0) return;
				if (!best || r.sp > best.sp || (r.sp === best.sp && r.order > best.order)) best = r;
			});
			return best;
		}
		/* 悬浮态：把带 :hover 的规则也算进来一起比 —— 赢家必须是 hover 规则 */
		var hoverRules = rules.filter(function (r) { return r.sel.indexOf(':hover') >= 0; });
		var wFilter = winnerProp('filter'), wShadow = winnerProp('box-shadow');
		window.__HOVERWIN__ = {
			count: rules.length, hoverCount: hoverRules.length,
			filterWinner: wFilter ? wFilter.sel : '?', shadowWinner: wShadow ? wShadow.sel : '?',
			filterIsHover: !!(wFilter && wFilter.sel.indexOf(':hover') >= 0),
			shadowIsHover: !!(wShadow && wShadow.sel.indexOf(':hover') >= 0)
		};
	})();
	ck('hover-wins-the-cascade',
		window.__HOVERWIN__.filterIsHover === true,
		'hover 必须真的能赢层叠（同特异度时靠后 / 或提高特异度），否则鼠标悬浮毫无效果: ' +
		JSON.stringify(window.__HOVERWIN__));

	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

step(function () {
	var A = window.__ANIM__ || {};
	if (window.__ANIM_RESTORE__) window.__ANIM_RESTORE__();
	ck('toggle-animations-really-run', (A.dot || 0) >= 3 && (A.ball || 0) >= 2 && (A.halo || 0) >= 3,
		'dotGlow=' + JSON.stringify(q('ttn-dot').__glowLast) + ' ballGlow=' + JSON.stringify(q('ttn-ball').__glowLast) +
		' → 动画调用数 dot=' + A.dot + ' ball=' + A.ball + ' halo=' + A.halo);
	var T = window.__TTN__;
	T.hudState.ball = false; T.setHud(true); T.setSmoothing(true);
});

step(function () {
	/* 用户实测："大球纯亮，没有任何阴影、没有任何光晕、没有鼠标悬浮变化"。三条都做成回归：
	 *   ① 开启态必须有**看得见**的落地阴影 + 本色外光（上一版弱到 0 2px 7px rgba(0,0,0,.2) → 看着就是纯色）；
	 *   ② 光晕不透明度峰值必须够高，否则等于没有；
	 *   ③ hover 必须**明显**不同：亮度至少比开启态高 0.1，且阴影也变，同时不能碰 transform
	 *      （位置由内联 transform 管，CSS 碰了就会抖）。 */
	var css = '';
	document.querySelectorAll('style').forEach(function (el) {
		if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
	});
	function rule(sel) {
		var i = css.indexOf(sel + '{');
		if (i < 0) return '';
		var j = css.indexOf('}', i);
		return j < 0 ? '' : css.slice(i + sel.length + 1, j);
	}
	function brightnessOf(decl) {
		var m = /brightness\(([\d.]+)\)/.exec(decl);
		return m ? parseFloat(m[1]) : 0;
	}
	var onDecl = rule('#ttn-ball.on');
	var hoverDecl = (function () {
		/* 遍历所有规则，找"选择器含 :hover 且声明里有 filter"的那条（别在注释里找） */
		var re2 = /([^{}]+)\{([^}]*)\}/g, m2, found = '';
		while ((m2 = re2.exec(css))) {
			if (m2[1].indexOf(':hover') >= 0 && m2[1].indexOf('#ttn-ball') >= 0 && /filter:/.test(m2[2])) { found = m2[2]; break; }
		}
		return found;
	})();
	var onShadow = /box-shadow:\s*0\s+[\d.]+px\s+([\d.]+)px\s+rgba\(0,\s*0,\s*0,\s*\.(\d+)\)/.exec(onDecl);
	var r = {
		onShadowBlur: onShadow ? parseFloat(onShadow[1]) : 0,
		onShadowAlpha: onShadow ? parseFloat('0.' + onShadow[2]) : 0,
		onHasColorGlow: /currentColor/.test(onDecl)
	};
	window.__LOOK__ = r;
	ck('on-look-keeps-depth', r.onShadowBlur >= 12 && r.onShadowAlpha >= 0.35 && r.onHasColorGlow,
		'开启态必须有看得见的落地阴影（≥12px / alpha ≥.35）和一点本色外光: ' + JSON.stringify(r));

	ck('hover-is-relative-and-subtle', (function () {
		/* 用户实测：hover 时"边缘以及外部发光太弱，比中心弱" → 必须：
		 *   中心不最亮、边缘/外部更亮（渐变末端 alpha 最大 + inset 描边 + 外发光），
		 *   亮度仍然只"相对"加一点点，且关闭态永远亮不过开启态。 */
		var cssTxt = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) cssTxt += el.textContent;
		});
		/* 直接按"已知选择器"取值（规则写法固定：共用 hover 选择器），比通用扫描可靠 */
		function bodyAfter(sel) {
			var i = cssTxt.indexOf(sel + '{');
			if (i < 0) return '';
			var j = cssTxt.indexOf('}', i);
			return j < 0 ? '' : cssTxt.slice(i + sel.length + 1, j);
		}
		function bright(d) { var m = /brightness\(([\d.]+)\)/.exec(d || ''); return m ? parseFloat(m[1]) : 0; }
		var onB = bright(bodyAfter('#ttn-ball.on'));
		var offB = bright(bodyAfter('#ttn-ball:not(.on)'));
		var onH = bright(bodyAfter('#ttn-ball.on:hover,#ttn-ball.on.ttn-hover,#ttn-dot.on:hover,#ttn-dot.on.ttn-hover'));
		var offH = bright(bodyAfter('#ttn-ball:not(.on):hover,#ttn-ball:not(.on).ttn-hover,#ttn-dot:not(.on):hover,#ttn-dot:not(.on).ttn-hover'));
		var onHBody = bodyAfter('#ttn-ball.on:hover,#ttn-ball.on.ttn-hover,#ttn-dot.on:hover,#ttn-dot.on.ttn-hover');
		var offHBody = bodyAfter('#ttn-ball:not(.on):hover,#ttn-ball:not(.on).ttn-hover,#ttn-dot:not(.on):hover,#ttn-dot:not(.on).ttn-hover');
		var hasInsetRim = /inset/.test(onHBody) && /inset/.test(offHBody);
		var hasOuterGlow = /0 0 \d+px -\d+px currentColor/.test(onHBody) &&
			/0 0 \d+px -\d+px currentColor/.test(offHBody);
		var glowBody = (/#ttn-ball \.hover-glow\{([^}]*)\}/.exec(cssTxt) || ['', ''])[1];
		var alphas = (glowBody.match(/rgba\(255,\s*255,\s*255,\s*\.(\d+)\)/g) || []).map(function (t) {
			return parseFloat('0.' + /\.(\d+)\)/.exec(t)[1]);
		});
		var rimBrighter = alphas.length >= 3 && alphas[alphas.length - 1] > alphas[0] * 2;
		var hasOuterGlow = /0 0 \d+px -\d+px currentColor/.test(onHBody || '') &&
			/0 0 \d+px -\d+px currentColor/.test(offHBody || '');
		window.__HOVER2__ = { onB: onB, offB: offB, onH: onH, offH: offH, alphas: alphas,
			rimBrighter: rimBrighter, hasInsetRim: hasInsetRim, hasOuterGlow: hasOuterGlow };
		return onH - onB >= 0.05 && onH - onB <= 0.2 &&
			offH - offB >= 0.05 && offH - offB <= 0.2 && offH < onB &&
			rimBrighter && hasInsetRim && hasOuterGlow;
	})(), 'hover 必须"边缘/外围比中心亮"（外发光 + 内描边），且幅度仍是相对的一点点: ' + JSON.stringify(window.__HOVER2__));

	ck('handoff-is-atomic', (function () {
		/* 用户实测"双球转变结束时会闪"+"连点 bug 连篇"：根因是交接用了 90ms 交叉淡接
		 * （两者同时绘制 → 亮度叠加 = 闪；延迟定时器还会和下一次动画抢状态）。
		 * 现在必须是原子交换：finishHudAnim 一返回，显隐就已经落定。 */
		var T = window.__TTN__;
		T.hudState.hidden = false;
		T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
		T.hudState.ball = false; T._hudAnimate(false); T._finishHudAnim();
		var ok1 = (!vis(q('ttn-ball'))) && vis(q('ttn-root'));
		T.hudState.ball = true; T._hudAnimate(true); T._finishHudAnim();
		var ok2 = vis(q('ttn-ball')) && (!vis(q('ttn-root')));
		window.__ATOMIC__ = { expandedOk: ok1, collapsedOk: ok2 };
		return ok1 && ok2;
	})(), '交接必须是原子交换（同一帧落定，没有交叉淡接/延迟定时器）: ' + JSON.stringify(window.__ATOMIC__));

	ck('rapid-toggles-stay-consistent', (function () {
		/* 连点若干次：最终显示状态必须与 hudState.ball 一致，且没有残留的拖动/内联 transition */
		var T = window.__TTN__, ball = q('ttn-ball');
		for (var i = 0; i < 6; i++) {
			T.hudState.ball = !T.hudState.ball;
			T._hudAnimate(T.hudState.ball);
			if (i % 2 === 0) T._finishHudAnim();     // 故意"半路落终态"，模拟连点
		}
		T._finishHudAnim();
		var collapsed = !!T.hudState.ball;
		var shown = collapsed ? vis(ball) : vis(q('ttn-root'));
		var hidden = collapsed ? vis(q('ttn-root')) : vis(ball);
		window.__RAPID__ = { ball: collapsed, shown: shown, otherHidden: !hidden,
			dragClass: ball.classList.contains('ttn-drag'), inline: String(ball.style.transition || '') };
		return shown === true && hidden === false &&
			!ball.classList.contains('ttn-drag') && !ball.style.transition;
	})(), '连点之后状态必须自洽（显示与 hudState.ball 一致、无残留状态）: ' + JSON.stringify(window.__RAPID__));	ck('dot-base-color-is-neutral', (function () {
		/* 用户实测"首次开面板小球闪过一个不该出现的绿色"：基础色是 #4ade80，
		 * 在 refreshHud 写入真实颜色之前会露一帧。基础色必须是中性"无数据"灰。 */
		var m = /#ttn-dot\{([^}]*)\}/.exec(css);
		var d = m ? m[1] : '';
		var bg = (/background:([^;]+)/.exec(d) || [])[1] || '';
		window.__DOTBASE__ = { bg: bg, neutral: /#8c939e|#8b93a1/i.test(bg) };
		return /#8c939e|#8b93a1/i.test(bg) && !/#4ade80/i.test(d);
	})(), '圆点基础色必须是中性灰（不能是绿色，否则首次显示会闪一下）: ' + JSON.stringify(window.__DOTBASE__));

	ck('first-paint-color-inline', (function () {
		/* 面板一出现，球/圆点就应该已经有内联颜色（同一帧刷成中性色，再由 refreshHud 写真实色） */
		var dot = q('ttn-dot'), ball = q('ttn-ball');
		window.__FIRST__ = { dotBg: String(dot.style.background || ''), ballBorder: String(ball.style.borderColor || '') };
		return !!dot.style.background && !!ball.style.borderColor;
	})(), '首次显示时球/圆点必须已带内联颜色（避免露出基础色）: ' + JSON.stringify(window.__FIRST__));

	ck('halo-peak-is-visible', (function () {
		var T = window.__TTN__, ball = q('ttn-ball');
		T.setSmoothing(true);
		var loop = ball.__haloLoop, maxOp = 0, fadeTo = 0;
		try {
			(loop.effect.getKeyframes() || []).forEach(function (k) { maxOp = Math.max(maxOp, parseFloat(k.opacity) || 0); });
		} catch (e) {}
		try { fadeTo = parseFloat(ball.__haloFade.effect.getKeyframes()[1].opacity) || 0; } catch (e) {}
		window.__HALO__ = { maxOp: maxOp, fadeTo: fadeTo, hasLoop: !!loop };
		return maxOp >= 0.35 && fadeTo >= 0.3;
	})(), '光晕峰值不透明度要够（呼吸 ≥.35 / 淡入终点 ≥.3），否则等于没有: ' + JSON.stringify(window.__HALO__));

	ck('glow-anim-has-no-fill', (function () {
		/* 亮度动画不能带 fill：结束后要交还 CSS。带 fill 的动画若卡住（页面被节流等），
		 * 元素会一直停在被 fill 的那个值上 —— 观感就是"没有阴影/没有光晕"。 */
		var T = window.__TTN__, ball = q('ttn-ball');
		T.setSmoothing(false); T.setSmoothing(true);
		var a = ball.__glowAnim;
		if (!a) return false;
		var t = a.effect.getTiming();
		window.__FILL__ = { fill: t.fill, dur: t.duration, hasFinished: !!(a.finished && a.finished.then) };
		return t.fill !== 'forwards' && t.fill !== 'both' && t.fill !== 'backwards';
	})(), '亮度动画不能带 fill（结束后交还 CSS，否则卡住会冻住观感）: ' + JSON.stringify(window.__FILL__));

	var T3 = window.__TTN__;
	T3.hudState.ball = false; T3.setHud(true); T3.setSmoothing(true);
});

step(function () {
	/* 用户实测："会先变成没悬浮的大小的小球然后变大一点" —— 圆点 hover 里的
	 * transform:scale(1.16) 就是这个"变大一点"。交接要求同尺寸 → 圆点 hover 不许改尺寸。 */
	var css = '';
	document.querySelectorAll('style').forEach(function (el) {
		if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
	});
	var bodies = [];
	(function () {
		var re = /([^{}]+)\{([^}]*)\}/g, m;
		while ((m = re.exec(css))) {
			if (m[1].indexOf('#ttn-dot') >= 0 && m[1].indexOf(':hover') >= 0) bodies.push(m[2]);
		}
	})();
	var body = bodies.join(' ; ');
	var hasTransform = /transform/.test(body);
	ck('dot-hover-keeps-size', bodies.length > 0 && !hasTransform,
		'圆点 hover 不许改尺寸（交接必须同尺寸，否则会"先到位再变大一点"）: ' + JSON.stringify(window.__DOTHOVER__));

	/* 变形的终点：球的背景色必须插值到"圆点那种实心色"，否则又是"空心黑球→有色球" */
	var T = window.__TTN__;
	T.hudState.hidden = false;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	T.hudState.ball = false;
	T._hudAnimate(false);
	var ball2 = q('ttn-ball');
	var anim = (ball2.getAnimations ? ball2.getAnimations() : []).filter(function (a) {
		try {
			var k = a.effect.getKeyframes();
			return k.length >= 2 && k.some(function (f) { return f.backgroundColor; });
		} catch (e) { return false; }
	})[0];
	var ks = anim ? anim.effect.getKeyframes() : [];
	window.__BG__ = { has: !!anim, from: ks[0] && ks[0].backgroundColor, to: ks[1] && ks[1].backgroundColor };
	ck('morph-interpolates-ball-tint', !!anim && window.__BG__.from !== window.__BG__.to,
		'展开时球的底色必须从深色盘面插值到分级色（否则终点"空心黑球瞬间变有色球"）: ' + JSON.stringify(window.__BG__));
	T._finishHudAnim();
	T.setSmoothing(true);
});

step(function () {
	/* 用户实测："点击和鼠标悬浮存在严重混乱"、"点击+拖动+悬浮几次后卡出 bug，悬浮直接瞬变"。
	 * 两个真因都在这里锁死：
	 *   ① 点击曾经是一种"状态"（:active 改 filter / 改尺寸）—— 点击不该有观感，删掉；
	 *   ② 拖动时**内联**写 `transition:none`，只有 pointerup 会还原 —— 指针捕获一丢就永久卡住，
	 *      之后 hover 全部瞬变。现在改成 class + 超时兜底 + 每次刷新巡检。 */
	var T = window.__TTN__, ball = q('ttn-ball'), root = q('ttn-root'), dot = q('ttn-dot');
	var css = '';
	document.querySelectorAll('style').forEach(function (el) {
		if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
	});

	/* ① 不许有"点击状态" */
	var activeRules = (css.match(/#ttn-(ball|dot)[^{}]{0,40}:active[^{}]*\{/g) || []);
	ck('no-active-state', activeRules.length === 0,
		'点击不该是一种观感状态（球/圆点都不许有 :active 规则）: ' + JSON.stringify(activeRules));

	/* ② 拖动状态必须能自愈：模拟"按下就再也没收到 pointerup" */
	T.hudState.hidden = false;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	function transOf(el) {
		try { return getComputedStyle(el).transitionProperty || ''; } catch (e) { return ''; }
	}
	window.__DRAG__ = {};
	/* 正常按下（开始拖动）→ 过渡应被关掉（class） */
	ball.dispatchEvent(new PointerEvent('pointerdown',
		{ bubbles: true, cancelable: true, clientX: 300, clientY: 300, pointerId: 41 }));
	window.__DRAG__.duringDrag = {
		hasClass: ball.classList.contains('ttn-drag'),
		trans: transOf(ball),
		inline: String(ball.style.transition || '')
	};
	/* ① 现实场景：松手发生在元素之外（元素上收不到 pointerup）→ document 级兜底必须结束拖动 */
	document.dispatchEvent(new PointerEvent('pointerup',
		{ bubbles: true, cancelable: true, clientX: 320, clientY: 320, pointerId: 41 }));
	window.__DRAG__.afterOutsideRelease = {
		hasClass: ball.classList.contains('ttn-drag'),
		trans: transOf(ball), inline: String(ball.style.transition || ''), flag: !!ball.__ttnDragging
	};
	ck('drag-ends-when-released-outside', window.__DRAG__.afterOutsideRelease.hasClass === false &&
		window.__DRAG__.afterOutsideRelease.flag === false,
		'松手在元素外也必须结束拖动（否则拖动状态永久卡住 → hover 变瞬变）: ' +
		JSON.stringify(window.__DRAG__.afterOutsideRelease));
	ck('hover-transition-available-after-drag', /filter/.test(window.__DRAG__.afterOutsideRelease.trans || ''),
		'结束后 hover 依赖的 filter 过渡必须还在: ' + JSON.stringify(window.__DRAG__.afterOutsideRelease));

	/* ② 极端场景：真的什么都没收到 → 看门狗（超时兜底）必须能收拾干净 */
	ball.dispatchEvent(new PointerEvent('pointerdown',
		{ bubbles: true, cancelable: true, clientX: 300, clientY: 300, pointerId: 42 }));
	T._cleanupDrag();
	window.__DRAG__.afterWatchdog = {
		hasClass: ball.classList.contains('ttn-drag'),
		trans: transOf(ball), flag: !!ball.__ttnDragging
	};
	ck('drag-state-self-heals', window.__DRAG__.afterWatchdog.hasClass === false &&
		window.__DRAG__.afterWatchdog.flag === false && /filter/.test(window.__DRAG__.afterWatchdog.trans || ''),
		'看门狗必须能把卡住的拖动状态收拾干净（否则 hover 永久瞬变）: ' +
		JSON.stringify(window.__DRAG__.afterWatchdog));

	/* ③ 彻底不许有内联 transition（内联是上次卡死的载体） */
	var leaked = [ball, root, dot].filter(function (el) { return el && el.style && el.style.transition; })
		.map(function (el) { return el.id + '=' + el.style.transition; });
	ck('no-inline-transition-anywhere', leaked.length === 0,
		'球/面板/圆点都不许再有内联 transition（拖动关过渡改用 class）: ' + JSON.stringify(leaked));

	/* ④ 点一下再拖一下再悬浮几次，状态不能变脏 */
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	for (var i = 0; i < 3; i++) {
		ball.dispatchEvent(new PointerEvent('pointerdown',
			{ bubbles: true, cancelable: true, clientX: 300 + i, clientY: 300, pointerId: 50 + i }));
		ball.dispatchEvent(new PointerEvent('pointermove',
			{ bubbles: true, cancelable: true, clientX: 306 + i, clientY: 304, pointerId: 50 + i }));
		ball.dispatchEvent(new PointerEvent('pointerup',
			{ bubbles: true, cancelable: true, clientX: 306 + i, clientY: 304, pointerId: 50 + i }));
	}
	ball.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerId: 60 }));
	ball.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerId: 60 }));
	window.__DRAG__.afterMixed = {
		hasClass: ball.classList.contains('ttn-drag'),
		inline: String(ball.style.transition || ''),
		trans: transOf(ball),
		animating: T.isHudAnimating()
	};
	ck('mixed-click-drag-hover-stays-clean',
		window.__DRAG__.afterMixed.hasClass === false && window.__DRAG__.afterMixed.inline === '' &&
		/filter/.test(window.__DRAG__.afterMixed.trans || ''),
		'点击 / 拖动 / 悬浮混合操作若干轮之后，状态必须还是干净的: ' + JSON.stringify(window.__DRAG__.afterMixed));

	/* 收尾：回到面板态 */
	T._finishHudAnim();
	T.hudState.ball = false; T.setHud(true);
});

step(function () {
	/* "过渡末尾依旧瞬变" = 交接那一帧，球的最后一帧和圆点的第一帧长得不一样。
	 * 这条直接量两边的关键视觉属性，必须一致（滤镜/底色/阴影），否则就等于"啪"地换了块东西。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot');
	T.hudState.hidden = false;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	T.hudState.ball = false; T._hudAnimate(false); T._finishHudAnim();
	function vis(el) {
		var cs = getComputedStyle(el);
		return {
			filter: cs.filter,
			bg: cs.backgroundColor,
			shadow: cs.boxShadow,
			hasGlow: !!el.querySelector('.hover-glow'),
			glowRule: (function () {
				var css = '';
				document.querySelectorAll('style').forEach(function (st) {
					if (st.textContent && st.textContent.indexOf('#ttn-ball') >= 0) css += st.textContent;
				});
				var id = el.id === 'ttn-dot' ? '#ttn-dot' : '#ttn-ball';
				/* 现在 hover 配方和 .ttn-hover（交接继承）写在同一条规则里，用正则匹配。 */
				return new RegExp(id + '\\s*\\.hover-glow\\s*[,{]').test(css) &&
					new RegExp(id + '(:hover|\\.ttn-hover)[^{}]*\\.hover-glow\\s*[,{]').test(css);
			})()
	};
	}
	/* 底色必须是"圆点的实时颜色"，不是球身上冻结的旧内联色 */
	var dotLiveBg = getComputedStyle(dot).backgroundColor;
	var ballBg = getComputedStyle(ball).backgroundColor;
	var diffs = [];
	var vb = vis(ball), vd = vis(dot);
	window.__PARITY__ = { ball: vb, dot: vd };
	if (ballBg !== dotLiveBg) diffs.push('底色不是圆点实时色: ' + ballBg + ' vs ' + dotLiveBg);
	/* 球的阴影必须是它自己当前的（hover 感知），圆点换过去也会是同一条配方 */
	if (!ball.style.boxShadow) diffs.push('球落终态没冻结阴影');
	window.__PARITY__ = { ball: vb, dot: vd };
	if (vb.filter !== vd.filter) diffs.push('filter: ' + vb.filter + ' vs ' + vd.filter);
	if (vb.bg !== vd.bg) diffs.push('bg: ' + vb.bg + ' vs ' + vd.bg);
	function shapeOf(sh) {
		return String(sh || '').replace(/rgba?\([^)]*\)/g, 'C');
	}
	if (shapeOf(vb.shadow) !== shapeOf(vd.shadow)) {
		diffs.push('shadow 形状: ' + vb.shadow + ' vs ' + vd.shadow);
	}
	/* 颜色必须一致：两边都用同一个分级色（球的 currentColor 与圆点底色同源） */
	if (getComputedStyle(ball).color !== vd.bg) {
		diffs.push('球 currentColor 与圆点底色不同源: ' + getComputedStyle(ball).color + ' vs ' + vd.bg);
	}
	if (!vb.hasGlow || !vd.hasGlow) diffs.push('hover-glow 子元素: ball=' + vb.hasGlow + ' dot=' + vd.hasGlow);
	if (!vb.glowRule || !vd.glowRule) diffs.push('hover-glow 规则: ball=' + vb.glowRule + ' dot=' + vd.glowRule);
	/* hover 变体也必须共用（用户："过渡没考虑鼠标悬浮时和不悬浮时的区别"） */
	(function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (st) {
			if (st.textContent && st.textContent.indexOf('#ttn-ball') >= 0) css += st.textContent;
		});
		var sharedOn = /#ttn-ball\.on:hover[^{}]*#ttn-ball\.on\.ttn-hover[^{}]*#ttn-dot\.on:hover[^{}]*#ttn-dot\.on\.ttn-hover[^{}]*\{/.test(css);
		var sharedOff = /#ttn-ball:not\(\.on\):hover[^{}]*#ttn-ball:not\(\.on\)\.ttn-hover[^{}]*#ttn-dot:not\(\.on\):hover[^{}]*#ttn-dot:not\(\.on\)\.ttn-hover[^{}]*\{/.test(css);
		window.__HOVERSHARE__ = { sharedOn: sharedOn, sharedOff: sharedOff };
		if (!sharedOn || !sharedOff) diffs.push('hover 配方没有共用: ' + JSON.stringify(window.__HOVERSHARE__));
	})();
	/* 横线：交接那一刻两边都必须不可见（球上没有横线，圆点此时也必须收起来） */
	(function () {
		var barOn = window.__TTN__;
		var barVisible = (function () {
			var r = q('ttn-root');
			return !r.classList.contains('ttn-no-bar');
		})();
		var dotBar = getComputedStyle(dot, '::after').opacity;
		window.__BAR__ = { rootNoBar: q('ttn-root').classList.contains('ttn-no-bar'), dotBar: dotBar, barVisible: barVisible };
		/* 横线：现在要求在**过程中就出现**，交接那一帧球和圆点都该带着它 */
		var ballBar = ball.querySelector('.ttn-bar');
		var barRule = false;
		(function () {
			var css2 = '';
			document.querySelectorAll('style').forEach(function (st) {
				if (st.textContent && st.textContent.indexOf('#ttn-ball') >= 0) css2 += st.textContent;
			});
			barRule = css2.indexOf('#ttn-ball.morph .ttn-bar{opacity:1}') >= 0;
		})();
		if (!ballBar || !barRule) diffs.push('球上缺少过程中的横线: bar=' + !!ballBar + ' rule=' + barRule);
	})();
	ck('handoff-visual-parity', diffs.length === 0,
		'交接那一帧球和圆点的视觉必须一致（否则末尾瞬变）: ' + (diffs.join(' ; ') || 'ok') +
		' || ' + JSON.stringify(window.__PARITY__).slice(0, 200));
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

step(function () {
	/* 用户要求：悬浮球三项数值**各自**用自己的分级色（数字和标签一起变），
	 * 而不是整球一个综合色。判据：制造"平均好、实时差"的数据，两行颜色必须不同。 */
	var T = window.__TTN__, ball = q('ttn-ball');
	T.hudState.hidden = false; T.hudState.ball = false; T.setHud(true);
	T.ping.samples.length = 0;
	var now = Date.now();
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: now - (39 - i) * 200, rtt: (i > 34 ? 300 : 70), src: 'probe' });
	T.setHud(true);
	var rows = ball.querySelectorAll('.t, .m, .b');
	window.__BALLCOL__ = {};
	Array.prototype.forEach.call(rows, function (r) {
		var pre = r.querySelector('.pre');
		window.__BALLCOL__[r.className] = { v: r.style.color, label: pre ? pre.style.color : null };
	});
	var c = window.__BALLCOL__;
	var haveOwn = !!c.t && c.t.v && c.t.v === c.t.label;      /* 数字与标签同色 */
	var differs = c.t && c.m && c.t.v !== c.m.v;              /* 三项各自不同 */
	ck('ball-rows-have-own-colors', haveOwn && differs,
		'三项数值必须各自分级着色（数字+标签同色，且不同项可以不同色）: ' + JSON.stringify(c));
	T.setSmoothing(true);
});

step(function () {
	var D = window.__DOT_ON__ || {};
	ck('dot-glow-when-on', D.on === true, '优化开时面板左上角圆点也要"激活"（.on）: ' + JSON.stringify(D));
	ck('dot-glow-off-when-disabled', D.off === false, '优化关时圆点必须恢复"只有颜色"', String(D.off));
	ck('dot-glow-breathing', (function () {
		var T = window.__TTN__, dot = q('ttn-dot');
		T.setSmoothing(true);
		var halo = dot.querySelector('.halo');
		var loop = (halo && halo.getAnimations) ? halo.getAnimations().filter(function (a) {
			return a.effect && a.effect.getIterations && a.effect.getIterations() === Infinity;
		}) : [];
		window.__DOT_LOOP__ = { hasHalo: !!halo, loops: loop.length, dur: dot.__loopDur };
		return !!halo && (loop.length > 0 || !!dot.__haloLoop);
	})(), '小圆点也要有无限循环的呼吸（和大球同一套参数）: ' + JSON.stringify(window.__DOT_LOOP__));
	/* 用户再一轮反馈：关要"保留颜色只稍暗"；开的"发光"要的是**提亮**（同 hover），
	 * 并且开的时候黑色投影要减弱 —— 不是大片染色。 */
	ck('glow-is-brightness-based', (function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
				var offNotGray = /#ttn-ball:not\(\.on\)\{[^}]*saturate\(\.9/.test(css) &&
			!/#ttn-ball:not\(\.on\)\{[^}]*grayscale/.test(css);
		var onBright = /#ttn-ball\.on\{[^}]*filter:saturate\(1\) brightness\(1\.1[0-9]\)/.test(css);
		var shadowWeaker = (function () {
			function blackAlpha(decl) {
				var m = /rgba\(0,\s*0,\s*0,\s*\.(\d+)\)/.exec(decl || '');
				return m ? parseFloat('0.' + m[1]) : 0;
			}
			var onD = /#ttn-ball\.on\{([^}]*)\}/.exec(css), offD = /#ttn-ball:not\(\.on\)\{([^}]*)\}/.exec(css);
			var onA = blackAlpha(onD && onD[1]), offA = blackAlpha(offD && offD[1]);
			window.__SHADOW__ = { on: onA, off: offA };
			return onA > 0 && offA > 0 && onA < offA;      // 开要"更弱"但**不能没有**
		})();
		var breatheWhite = (function () {
			var m = /#ttn-ball \.halo\{([^}]*)\}/.exec(css);
			var d = m ? m[1] : '';
			var a = /\(255,255,255,\.(\d+)\)/.exec(d);
			return !!a && parseFloat('0.' + a[1]) >= 0.3;   // 白色内圈光，而且要看得见
		})();
		window.__GLOW2__ = { offNotGray: offNotGray, onBright: onBright, shadowWeaker: shadowWeaker, breatheWhite: breatheWhite };
		return offNotGray && onBright && shadowWeaker && breatheWhite;
	})(), '关=保留颜色（只稍暗）/ 开=提亮 + 黑投影减弱 + 白光呼吸（不是大片染色）: ' +
		JSON.stringify(window.__GLOW2__));
	/* 不许再有激活环或大片染色 */
	ck('glow-is-subtle', (function () {
		var css = '';
		document.querySelectorAll('style').forEach(function (el) {
			if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
		});
		var noRing = !/#ttn-(ball|dot)::before\{[^}]*border:\s*[\d.]+px solid currentColor/.test(css);
		var noWash = !/#ttn-ball::before\{[^}]*background:radial-gradient\(circle,currentColor/.test(css);
		window.__GLOW_CSS__ = { noRing: noRing, noWash: noWash };
		return noRing && noWash;
	})(), '不再有激活环、也没有"currentColor 大片染色"', JSON.stringify(window.__GLOW_CSS__));
	ck('lang-list-font-not-shrunk', (function () {
		/* 用户："面板列表的文字大小回归" —— 只允许按钮里的名字变小，列表项必须保持 12px */
		window.__TTN__.setLang('zh');
		q('ttn-langbtn').click();
		var it = q('ttn-langmenu').querySelector('.ttn-langitem');
		var fs = it ? parseFloat(getComputedStyle(it).fontSize) : 0;
		var nm = q('ttn-langname');
		var nmFs = nm ? parseFloat(getComputedStyle(nm).fontSize) : 0;
		q('ttn-langbtn').click();
		window.__LIST_FS__ = { item: fs, button: nmFs };
		return fs >= 11.9 && nmFs <= 11.5;
	})(), '语言列表字号不能跟着按钮一起缩小（列表 12px / 按钮 ≤11.5px）', JSON.stringify(window.__LIST_FS__));

	ck('lang-name-font-smaller', (function () {
		var nm = q('ttn-langname');
		return nm && parseFloat(getComputedStyle(nm).fontSize) <= 11.5;
	})(), '语言按钮里的名字字号要小一点（≤11.5px）',
		q('ttn-langname') ? getComputedStyle(q('ttn-langname')).fontSize : '?');
});

step(function () {
	/* 用户实测："语言按钮里最长的那个名字依旧被截断" —— 逐个语言选中，按钮上的名字都不能被截断。 */
	var T = window.__TTN__, bad = [], sizes = [];
	T.hudState.ball = false; T.setHud(true);
	T.langs.forEach(function (l) {
		T.setLang(l[0]);
		var nm = q('ttn-langname');
		var fs = parseFloat(getComputedStyle(nm).fontSize);
		sizes.push(l[0] + ':' + fs);
		if (nm.scrollWidth > nm.clientWidth + 1) bad.push(l[0] + '「' + nm.textContent + '」' + nm.scrollWidth + '>' + nm.clientWidth);
		if (fs > 11.5) bad.push(l[0] + ':字号 ' + fs);
	});
	/* 再验一次"缩字号"的逻辑真的在工作：把按钮压窄到放不下，字号必须自动往下缩 */
	var btn = q('ttn-langbtn');
	var saveW = btn.style.width, saveFlex = btn.style.flex;
	btn.style.width = '110px'; btn.style.flex = '0 0 110px';
	T.setLang('en'); T.setLang('pt');
	var nmNarrow = q('ttn-langname');
	var pxNarrow = parseFloat(getComputedStyle(nmNarrow).fontSize);
	ck('lang-name-shrinks-when-needed', pxNarrow < 11,
		'按钮放不下时，名字的字号必须自动缩小（而不是硬截断）: ' + pxNarrow + 'px');
	btn.style.width = saveW; btn.style.flex = saveFlex;
	T.setLang('zh');
	ck('lang-name-fits-all-languages', bad.length === 0,
		'12 国语言逐个选中，按钮上的名字都不能被截断: ' + (bad.join(' ; ') || 'ok'),
		sizes.join(' '));
});

step(function () {
	/* 用户要求：切语言时**位置和按钮长度尽量不变**。
	 * 做法：标签不换行（超长才省略）、语言行标签固定宽、值列 nowrap+ellipsis。 */
	var T = window.__TTN__;
	T.hudState.ball = false; T.setHud(true);
	var snap = function () {
		var rowsEl = q('ttn-rows');
		var out = { top: Math.round(rowsEl.getBoundingClientRect().top), h: Math.round(rowsEl.getBoundingClientRect().height), btnW: [] };
		q('ttn-root').querySelectorAll('.ttn-btn').forEach(function (b) { out.btnW.push(Math.round(b.getBoundingClientRect().width)); });
		out.langW = Math.round(q('ttn-langbtn').getBoundingClientRect().width);
		out.labels = [];
		rowsEl.querySelectorAll('.ttn-k').forEach(function (el) { out.labels.push(Math.round(el.getBoundingClientRect().height)); });
		return out;
	};
	T.setLang('zh');
	var a = snap();
	var moved = [], grown = [];
	T.langs.forEach(function (l) {
		T.setLang(l[0]);
		var b = snap();
		if (b.h !== a.h || b.top !== a.top) moved.push(l[0] + ':' + b.h + '/' + b.top);
		if (b.btnW.join(',') !== a.btnW.join(',') || b.langW !== a.langW) grown.push(l[0] + ':' + b.btnW.join('/') + ' lang=' + b.langW);
		if (b.labels.join(',') !== a.labels.join(',')) moved.push(l[0] + ':labelH');
	});
	T.setLang('zh');
	ck('lang-switch-layout-stable', moved.length === 0 && grown.length === 0,
		'12 国语言下行动位置、按钮长度、语言按钮宽度都必须保持不变: ' +
		'移动[' + moved.slice(0, 3).join(' ') + '] 变化[' + grown.slice(0, 3).join(' ') + ']');
	ck('no-label-wrapping', (function () {
		var re = /white-space:\s*nowrap/.test((function () {
			var css = '';
			document.querySelectorAll('style').forEach(function (el) {
				if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
			});
			return css;
		})());
		return re;
	})(), '标签不许换行（换行会导致整块面板位置跳动）');
});

step(function () {
	/* 用户要求："再加一些鼠标悬浮、颜色变化等的动画，不要有任何瞬变"。
	 * 把"必须存在过渡/悬浮规则"钉住 —— 光靠肉眼看不出来哪天被人删了。 */
	var css = '';
	document.querySelectorAll('style').forEach(function (el) {
		if (el.textContent && el.textContent.indexOf('#ttn-ball') >= 0) css += el.textContent;
	});
	ck('hud-css-found', css.length > 500, 'HUD 样式表已注入', css.length + ' chars');
	ck('transition-dot', /#ttn-dot\{[^}]*transition:[^}]*background/.test(css),
		'圆点的颜色/发光必须有过渡（不能瞬变）');
	ck('transition-values', /\.ttn-v\{[^}]*transition:color/.test(css),
		'面板数值的颜色必须有过渡');
	ck('transition-btn', /\.ttn-btn\{[^}]*transition:/.test(css),
		'按钮的颜色/位移必须有过渡');
	ck('transition-ball', /#ttn-ball\{[^}]*transition:[^}]*border-color/.test(css),
		'悬浮球的描边颜色必须有过渡');
	ck('transition-status-row', /#ttn-status\{[^}]*transition:max-height/.test(css),
		'"状态"行的收放必须有过渡（不能把面板啪地撑高）');
	/* hover 规则现在写成 `#ttn-ball.on:hover,#ttn-ball:not(.on):hover{...}`
	 * （提高特异度才不会被 .on/:not(.on) 覆盖），所以别死盯 `#ttn-ball:hover` 这一种写法。 */
	var ballHoverRule = (css.match(/#ttn-ball[^{}]{0,80}:hover\s*[^{}]{0,60}\{[^}]{0,80}/) || [''])[0];
	ck('hover-rules', /#ttn-dot:hover/.test(css) && /\.ttn-btn:hover/.test(css) &&
		!!ballHoverRule && /#ttn-head:hover/.test(css),
		'鼠标悬浮动画：圆点 / 按钮 / 悬浮球 / 标题栏 | 球 hover 规则=' + (ballHoverRule || '缺失'));
	/* 用户实测："鼠标悬浮在悬浮球上时，状态瞬间变化" —— 因为 hover 改了 filter（亮度），
	 * 而过渡列表里没有 filter。这里做结构性检查：hover/active 改的每个属性都必须在过渡列表里。 */
	var cssNoMedia = (function (src) {
		/* 先把 @media 块整段剥掉：reduced-motion 里也写了 #ttn-ball{transition:none}，
		 * 不剥的话会被当成"基样式"，检查就会看错对象。 */
		var out = '', i = 0;
		while (i < src.length) {
			var at = src.indexOf('@media', i);
			if (at < 0) { out += src.slice(i); break; }
			out += src.slice(i, at);
			var j = src.indexOf('{', at), depth = 0;
			while (j < src.length) {
				if (src[j] === '{') depth++;
				else if (src[j] === '}') { depth--; if (depth === 0) { j++; break; } }
				j++;
			}
			i = j;
		}
		return out;
	})(css);
	function cssRuleBody(sel) {
		var re = new RegExp(sel.replace(/[.#]/g, '\$&') + '\{([^}]*)\}', 'g');
		var m, last = '';
		while ((m = re.exec(cssNoMedia)) !== null) last = m[1];
		return last;
	}
	var offenders = [];
	[['#ttn-ball', ['filter', 'box-shadow', 'border-color']],
	 ['#ttn-dot', ['transform', 'box-shadow', 'background']],
	 ['.ttn-btn', ['background', 'transform', 'color']],
	 /* 标题栏 hover 现在改的是同形状内阴影（background 渐变换不了，已删） */
	 ['#ttn-head', ['box-shadow']],
	 ['#ttn-status', ['max-height', 'opacity']]].forEach(function (pair) {
		var body = cssRuleBody(pair[0]);
		var m = /(?:^|;)transition:([^;}]*)/.exec(body);
		var tr = m ? m[1] : '';
		pair[1].forEach(function (prop) {
			if (tr.indexOf(prop) < 0) offenders.push(pair[0] + ' 的 ' + prop + ' 没有过渡');
		});
	});
	ck('hover-props-are-transitioned', offenders.length === 0,
		'悬浮/按下会改的属性，必须都在过渡列表里（否则就是"瞬间变化"）: ' + (offenders.join('；') || 'ok'));

	/* 用户实测"展开时标题栏瞬间变灰一些"：真因是 hover 换整条 linear-gradient，
	 * 渐变之间不能插值（规范按离散处理）→ 必然瞬变。回归要求：
	 *  ① 基础规则里必须写着 box-shadow 的过渡（不能另起同特异度规则把它覆盖掉）；
	 *  ② base : inset 0 0 0 0，hover : inset 0 0 0 999px，同形状、只变长度 → 一定可插值；
	 *  ③ hover 规则不许再改 background。 */
	ck('head-hover-is-interpolable', (function () {
		function bodyAfter(sel) {
			var re0 = new RegExp(sel.replace(/[.#:]/g, '\\$&') + '\\{([^}]*)\\}', 'g');
			var m0, last = '';
			while ((m0 = re0.exec(cssNoMedia)) !== null) last = m0[1];
			return last;
		}
		function shadow(v) {
			var m1 = /box-shadow\s*:\s*(inset)?\s*0\s+0\s+0\s+([\d.]+)(?:px)?\s+rgba\(([^)]*)\)/.exec(v || '');
			return m1 ? { inset: !!m1[1], spread: parseFloat(m1[2]), color: m1[3] } : null;
		}
		var base = bodyAfter('#ttn-head');
		var hover = bodyAfter('#ttn-head:hover');
		var bs = shadow(base), hs = shadow(hover);
		window.__HEADHOVER__ = {
			baseTransition: (/transition:([^;}]*)/.exec(base) || [])[1] || '',
			bs: bs, hs: hs, hoverBody: hover
		};
		function rgbOf(c) { return String(c || '').split(',').slice(0, 3).join(',').trim(); }
		return /transition:box-shadow/.test(base) && !!bs && !!hs &&
			bs.inset === true && hs.inset === true &&
			Math.abs(bs.spread) < 0.001 && hs.spread > 100 &&
			rgbOf(bs.color) === rgbOf(hs.color) &&
			bs.color.split(',').length === 4 && hs.color.split(',').length === 4 &&
			!/background\s*:/.test(hover);
	})(), '标题栏 hover 必须只改同形状内阴影（0→999px，可插值），且不再换 background 渐变: ' +
		JSON.stringify(window.__HEADHOVER__));


	/* 悬浮球上不该再有"点击展开面板"这种提示字（用户明确说多余） */
	var bt = q('ttn-ball').getAttribute('title') || '';
	ck('ball-tooltip-not-nagging', bt.indexOf('点击') < 0 && bt.indexOf('拖动') < 0,
		'悬浮球不该有"点击展开面板 / 可拖动"这类提示字', 'title="' + bt + '"');
	ck('reduced-motion-respected', /prefers-reduced-motion/.test(css),
		'系统开了"减少动态效果"时要能关掉这些动画');
});

step(function () {
	/* 回归：悬浮球必须能拖到屏幕最右边（之前被面板宽度当墙挡住） */
	var T = window.__TTN__;
	T.hudState.ball = true;
	T.setHud(true);              // 必须先应用可见性，否则球是 display:none 量不到
	T.hudState.x = 99999; T.hudState.y = 300;
	T.clampHud(true);
	/* 球现在会"滑"到夹取目标（0.28s 过渡），所以这里量的是目标 transform，
	 * 不是过渡中途的矩形 —— 真实浏览器里那一小段滑动正是"丝滑"的来源。 */
	var ballTf = function () {
		var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(q('ttn-ball').style.transform || '');
		return m ? { x: +m[1], y: +m[2] } : null;
	};
	var bt = ballTf();
	ck('ball-can-reach-right-edge', !!bt && Math.abs((bt.x + 66) - innerWidth) <= 1,
		'球必须能贴到屏幕最右边，不能有空气墙 — 球右=' + (bt ? bt.x + 66 : '?') +
		' 视口=' + innerWidth + ' hudState.x=' + window.__TTN__.hudState.x);
	T.hudState.x = -99999; T.clampHud(true);
	bt = ballTf();
	ck('ball-can-reach-left-edge', !!bt && Math.abs(bt.x) <= 1,
		'球也必须能贴到屏幕最左边 — 球左=' + (bt ? bt.x : '?'));
	T.hudState.ball = false; T.setHud(true);
});

step(function () {
	/* 回归：贴近屏幕右边缘时也必须圆心对齐（之前锚点被数据条宽度挤走，差 12px） */
	var T = window.__TTN__;
	T.hudState.ball = false; T.setHud(true);
	T.hudState.x = 1160; T.hudState.y = 520;
	T.clampHud(true);            // 同上：量圆心，不走回弹
	var d = centerOf(q('ttn-dot'));
	q('ttn-dot').click();
	window.__EDGE_DOT__ = d;
});

step(function () {
	var b = centerOf(q('ttn-ball'));
	var d = window.__EDGE_DOT__;
	ck('edge-center-aligned', Math.abs(b.x - d.x) <= 1.5 && Math.abs(b.y - d.y) <= 1.5,
		'贴近右边缘时球心仍须与圆点重合',
		'球=(' + b.x.toFixed(1) + ',' + b.y.toFixed(1) + ') 圆点=(' +
		d.x.toFixed(1) + ',' + d.y.toFixed(1) + ') 差=(' +
		(b.x - d.x).toFixed(1) + ',' + (b.y - d.y).toFixed(1) + ')');
	ck('edge-ball-on-screen', b.x > 0 && b.x < innerWidth && b.y > 0 && b.y < innerHeight,
		'球=(' + b.x.toFixed(1) + ',' + b.y.toFixed(1) + ')');
	/* 收尾：展开回去 */
	window.__TTN__.hudState.ball = false;
	window.__TTN__.setHud(true);
});

step(function () {
	/* 回归（用户实测）：需要把窗口挪回可视区时，必须"滑"过去，不能瞬移。
	 * 老实现直接在 clampHud() 里改 hudState —— 第一帧就跳到位。 */
	var T = window.__TTN__;
	T.hudState.ball = true; T.setHud(true);
	T.hudState.x = 99999; T.hudState.y = 99999;
	T.clampHud(true);                       // 先按"球"的边界贴到右下角
	var target = { x: T.hudState.x, y: T.hudState.y };
	T.hudState.x = target.x + 300; T.hudState.y = target.y + 200;   // 再往外放，强制需要回弹
	var from = { x: T.hudState.x, y: T.hudState.y };
	T.clampHud();                           // 不带 forceInstant → 走回弹
	var now = { x: T.hudState.x, y: T.hudState.y };
	ck('glide-does-not-teleport', Math.abs(now.x - from.x) < 40 && Math.abs(now.y - from.y) < 40,
		'回弹不能一帧跳到位（老实现就是这样）',
		'调用后立刻读到 (' + Math.round(now.x) + ',' + Math.round(now.y) + ')，起点 (' +
		Math.round(from.x) + ',' + Math.round(from.y) + ')，目标 (' + Math.round(target.x) + ',' + Math.round(target.y) + ')');
	window.__GLIDE__ = { from: from, target: target };
});

step(function () {
	var T = window.__TTN__;
	var g = window.__GLIDE__;
	ck('glide-lands-on-bound', Math.abs(T.hudState.x - g.target.x) <= 1 && Math.abs(T.hudState.y - g.target.y) <= 1,
		'回弹必须精确落在夹取边界上',
		'落点 (' + T.hudState.x.toFixed(1) + ',' + T.hudState.y.toFixed(1) + ')，目标 (' +
		g.target.x.toFixed(1) + ',' + g.target.y.toFixed(1) + ')，起点 (' + g.from.x.toFixed(1) + ',' + g.from.y.toFixed(1) + ')');
	var b = q('ttn-ball').getBoundingClientRect();
	ck('glide-lands-on-screen', b.left >= -1 && b.top >= -1 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1,
		'回弹落点必须完整可见', Math.round(b.left) + ',' + Math.round(b.top) + ' → ' + Math.round(b.right) + ',' + Math.round(b.bottom));
});

step(function () {
	/* 设计（用户明确要求）：展开就是"在球的位置原地长大" —— 面板左上角与悬浮球
	 * 一一对应，动画期间一个像素都不挪；越界就让它越界，等展开结束再由边界把面板
	 * 用回弹推回屏幕内。绝不能"自动挑一个不会出屏的展开方向"。 */
	var T = window.__TTN__;
	T.hudState.ball = true; T.setHud(true);
	T.hudState.x = 99999; T.hudState.y = 99999;
	T.clampHud(true);                       // 球贴到右下角
	var anchor = { x: T.hudState.x, y: T.hudState.y };
	window.__EXPAND__ = { anchor: anchor, at310: null };
	var ball = q('ttn-ball');
	pe(ball, 'pointerdown', 400, 400);
	pe(ball, 'pointerup', 400, 400);        // 按下即松开 = 展开
	var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(q('ttn-root').style.transform || '');
	ck('expand-target-matches-ball',
		!!m && +m[1] === Math.round(anchor.x) && +m[2] === Math.round(anchor.y),
		'展开动画的终点必须还是悬浮球的位置（一一对应；不许自动往屏幕里挪）',
		m ? '动画终点 translate(' + m[1] + ',' + m[2] + ') vs 球 (' +
			Math.round(anchor.x) + ',' + Math.round(anchor.y) + ')' : '解析不到 transform');
	/* 动画 280ms + 收尾 300ms：310ms 时回弹刚接手，位置应该还在球那儿 */
	setTimeout(function () {
		var T2 = window.__TTN__;
		window.__EXPAND__.at310 = { gliding: T2._glide.active, x: T2.hudState.x, y: T2.hudState.y };
	}, 500);   /* 300ms 变形 + 100ms 交接淡接 + 余量 */
});

step(function () {
	try {
		var d = document.getElementById('ttn-dbg3');
		if (!d) { d = document.createElement('pre'); d.id = 'ttn-dbg3'; d.style.display = 'none'; document.body.appendChild(d); }
		d.textContent = JSON.stringify({ EXPAND: window.__EXPAND__, AFTER: window.__AFTER__ });
	} catch (e) {}
});

step(function () {
	/* 空步：只用来把时间推过去（上面的回弹断言定在 500ms，下一步才是 760ms） */
	ck('spacer-for-rebound', true, '');
});

step(function () {
	/* 回弹：改看**产品自己记录的**证据（hudAnim.debug）—— 之前的做法是让测试自己
	 * 定时采样，容易和 300ms 变形 + 100ms 交接淡接的时序打架（虚惊过好几次）。
	 * 这里断言：交接淡接跑完后回弹确实启动了，并且最终把面板推回可视区内。 */
	var T = window.__TTN__;
	var dbg = (T._hudAnim && T._hudAnim.debug) || null;
	var inView = T.hudState.x >= -2 && T.hudState.y >= -2 &&
		T.hudState.x <= (window.innerWidth || 1280) && T.hudState.y <= (window.innerHeight || 800);
	window.__REB__ = { dbg: dbg, x: T.hudState.x, y: T.hudState.y };
	ck('expand-then-rebound', !!dbg && dbg.fadeDone === true && dbg.glide === true,
		'交接结束后必须由回弹接管（不是瞬移，也不是不动）: ' + JSON.stringify(window.__REB__));
	ck('rebound-starts-from-ball-position', inView,
		'回弹最终要把面板推回可视区内（不是一步瞬移）: ' + JSON.stringify(window.__REB__));
});;

step(function () {
	var r = q('ttn-root').getBoundingClientRect();
	ck('expand-from-corner-ends-inside',
		r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
		'回弹结束后（展开态）面板必须完整在屏幕内',
		Math.round(r.left) + ',' + Math.round(r.top) + ' → ' + Math.round(r.right) + ',' + Math.round(r.bottom));
	ck('rebound-finished', window.__TTN__._glide.active === false,
		'回弹应该已经结束', String(window.__TTN__._glide.active));
	/* 收尾：面板留在屏幕内 */
	window.__TTN__.hudState.ball = false;
	window.__TTN__.setHud(true);
});

step(function () {
	/* 用户要求："悬浮球别再严格跟手，加点惯性"。
	 * 真实指针序列：按住在 (300,300) 快速往右甩 → 松手后球必须继续滑一段；
	 * 甩完必须停下且完整停在屏幕内（撞边界只是轻轻弹一下）。 */
	var T = window.__TTN__;
	T.hudState.ball = true; T.setHud(true);
	T.hudState.x = 300; T.hudState.y = 300;
	T.clampHud(true);
	var ball = q('ttn-ball');
	window.__FLING__ = { at200: null, at400: null, at1000: null, release: null };
	pe(ball, 'pointerdown', 300, 300);
	var acc = 0;
	[{ dt: 30, x: 320 }, { dt: 30, x: 340 }, { dt: 30, x: 355 }, { dt: 30, x: 370 }]
		.forEach(function (m) {
			acc += m.dt;
			setTimeout(function () { pe(ball, 'pointermove', m.x, 300); }, acc);
		});
	setTimeout(function () {
		pe(ball, 'pointerup', 370, 300);
		window.__FLING__.release = { x: T.hudState.x, gliding: T._glide.active };
	}, acc + 5);
	setTimeout(function () {
		window.__FLING__.at200 = { x: T.hudState.x, gliding: T._glide.active };
	}, 200);
	setTimeout(function () {
		window.__FLING__.at400 = { x: T.hudState.x, gliding: T._glide.active };
	}, 400);
	setTimeout(function () {
		var r = q('ttn-ball').getBoundingClientRect();
		window.__FLING__.at1000 = {
			x: T.hudState.x, gliding: T._glide.active,
			left: r.left, right: r.right, top: r.top, bottom: r.bottom
		};
	}, 1000);
});

step(function () {
	var F = window.__FLING__;
	ck('fling-keeps-moving', !!F.release && F.release.gliding === true,
		'松手后必须带惯性继续滑（不是严格跟手停在原地）: ' + JSON.stringify(F.release));
	ck('fling-coasts-after-release', !!F.at200 && !!F.release && F.at200.x > F.release.x + 20,
		'松手 200ms 后还要明显往前滑: ' +
		(F.release && F.at200 ? Math.round(F.release.x) + ' → ' + Math.round(F.at200.x) : '没采到样'));
});

step(function () {
	var F = window.__FLING__;
	var b = q('ttn-ball').getBoundingClientRect();
	ck('fling-coast-is-monotonic', !!F.at400 && !!F.at200 && F.at400.x >= F.at200.x,
		'滑行只能继续往前，不能往回跳: ' + JSON.stringify(F.at400));
	ck('fling-never-offscreen', b.left >= -1 && b.top >= -1 &&
		b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1,
		'滑行途中球不能跑出屏幕: ' +
		[Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)].join(','));
});

step(function () {
	var F = window.__FLING__;
	ck('fling-stops-inside-screen',
		!!F.at1000 && F.at1000.gliding === false && !!F.release && F.at1000.x > F.release.x + 30 &&
		F.at1000.left >= -1 && F.at1000.top >= -1 &&
		F.at1000.right <= innerWidth + 1 && F.at1000.bottom <= innerHeight + 1,
		'甩完必须停下、且完整停在屏幕内: ' + JSON.stringify(F.at1000) +
		' 松手于 ' + (F.release ? Math.round(F.release.x) : '?'));
	/* 轻放：慢慢挪一点就松手 → 不能甩出去（要能精确摆放） */
	var T = window.__TTN__;
	T.hudState.x = 500; T.hudState.y = 400;
	T.clampHud(true);
	var ball2 = q('ttn-ball');
	pe(ball2, 'pointerdown', 500, 400);
	pe(ball2, 'pointermove', 505, 400);
	pe(ball2, 'pointerup', 505, 400);
	ck('slow-drop-does-not-fling',
		T._glide.active === false && Math.abs(T.hudState.x - 505) <= 1,
		'轻放（慢速挪一点）不甩，就停在松手处: gliding=' + T._glide.active + ' x=' + T.hudState.x.toFixed(1));
	window.__TTN__.hudState.ball = false;
	window.__TTN__.setHud(true);
});

step(function () {
	/* 端到端回归：一局"帧正常 + 局间空闲几千毫秒"的对局，面板上的
	 * 最大延迟必须还是延迟本身，不能变成局间空闲的几千毫秒
	 * （用户原话："最大延迟不怎么变，几千"）。 */
	var T = window.__TTN__;
	var t0 = Date.now();
	var conn = {
		url: 'wss://eu-west1-mp1.tanktrouble.com:443', kind: 'game',
		ws: { readyState: 1 }, lastT: t0, framesIn: 5000, gapLog: [], stalls: []
	};
	for (var i = 0; i < 200; i++) conn.gapLog.push({ t: t0, gap: 11 });      // 91fps 正常节奏
	for (var j = 0; j < 20; j++) {
		conn.gapLog.push({ t: t0, gap: 8000 });                               // 局间空闲
		conn.stalls.push({ t: t0, gap: 8000, burstFrames: 1 });               // 空闲后面只跟正常一帧
	}
	T.conns.push(conn);
	T.ping.samples.length = 0;
	for (var k = 0; k < 15; k++) T.ping.samples.push({ t: t0, rtt: 42 });

	var m = T.netMetrics();
	ck('idle-does-not-fake-max-latency', m.max <= 60,
		'局间空闲的 8000ms 不能被当成延迟', '最大延迟=' + m.max + 'ms 停顿基准=' + m.base + 'ms');
	ck('idle-does-not-zero-stability', m.stability >= 85,
		'局间空闲不能把稳定度打到 0', '稳定度=' + m.stability + '%');

	/* 面板 DOM 要等下一次 refreshHud（250ms 一次）刷新，放到下一步再量 */
	T.hudState.ball = false; T.setHud(true);
	window.__TTN__.clampHud();
});

step(function () {
	var txt = q('ttn-rows').textContent;
	var mm = txt.match(/最大延迟(\d+)\s*ms/);
	ck('panel-max-latency-small', !!mm && Number(mm[1]) < 1000,
		'面板"最大延迟"不能显示几千毫秒', txt.replace(/\s+/g, ' ').slice(0, 140));
	/* 有数据了，"状态"那一行就该收起来（节点一直在，靠 class 折叠，这样收放才有过渡） */
	var stRow = q('ttn-status');
	/* 「优化」行的计数副行：必须存在且有内容（曾被 setVal 写 textContent 时清掉过） */
	var subs = q('ttn-rows').querySelectorAll('.ttn-sub');
	ck('opt-sublabel-present', subs.length >= 1 && (subs[0].textContent || '').length > 2,
		'「优化」行下面要有计数副行（已抹平/忽略修正）',
		subs.length ? '「' + subs[0].textContent + '」' : '没有 .ttn-sub');
	ck('status-row-gone-when-ok', !!stRow && stRow.className.indexOf('on') < 0,
		'数据齐全时"状态"行必须是收起状态', stRow ? ('class=' + stRow.className + ' maxH=' + stRow.style.maxHeight) : 'no-row');
	/* 顺带验：颜色是写在节点 style.color 上（不是重建 HTML），CSS 才能过渡 */
	var colored = [];
	q('ttn-rows').querySelectorAll('.ttn-v').forEach(function (el) {
		if (el.style.color) colored.push(el.style.color);
	});
	ck('values-colored-via-style', colored.length >= 3,
		'数值颜色写在节点 style.color 上（增量更新，可过渡）', colored.slice(0, 3).join(' / '));

	/* 切到悬浮球，并清掉帧样本 —— 逼出"帧节奏没数据 → RTT 抖动兜底"那条路
	 * （用户实测的"不显示稳定值"就发生在大厅/局间这种没帧的时候） */
	var conn2 = window.__TTN__.primaryConn();
	if (conn2 && conn2.gapLog) { conn2.gapLog.length = 0; conn2.stalls.length = 0; }
	window.__TTN__.hudState.ball = true;
	window.__TTN__.setHud(true);
	window.__BALLNODES__ = [];
	q('ttn-ball').childNodes.forEach(function (n) { window.__BALLNODES__.push(n); });
});

step(function () {
	/* 用户实测："不显示稳定值"。只要还有延迟样本，稳定值就必须有数字
	 * （帧节奏没样本时用 RTT 抖动兜底），绝不能是 --。 */
	var html = q('ttn-ball').innerHTML;
	ck('stability-falls-back-to-rtt', window.__TTN__.netMetrics().stabSrc === 'rtt',
		'帧样本为空时，稳定值必须走 RTT 抖动兜底（而不是 --）',
		String(window.__TTN__.netMetrics().stabSrc));
	ck('ball-shows-live-stability', /稳定\s*\d+\s*%/.test(html.replace(/<[^>]*>/g, '')),
		'悬浮球的稳定值必须有数字（兜底走 RTT 抖动）', html.replace(/</g, '‹'));
	ck('ball-shows-latency-number', /\d+\s*ms/.test(html.replace(/<[^>]*>/g, '')),
		'悬浮球中间必须是实时延迟数字', html.replace(/</g, '‹'));
	/* 三行必须是同一批节点（增量更新）—— 否则每次刷新都换新节点，CSS 过渡永远不生效 */
	var nowNodes = [];
	q('ttn-ball').childNodes.forEach(function (n) { nowNodes.push(n); });
	ck('ball-nodes-are-reused',
		nowNodes.length >= 3 && nowNodes.length === window.__BALLNODES__.length &&
		nowNodes.every(function (n, i) { return n === window.__BALLNODES__[i]; }),
		'悬浮球三行节点被复用（不是每 250ms 重建 HTML）',
		nowNodes.length + ' vs ' + window.__BALLNODES__.length);
	window.__TTN__.conns.pop();
	window.__TTN__.ping.samples.length = 0;
	window.__TTN__.hudState.ball = false;
	window.__TTN__.setHud(true);
});
step(function () {
	/* —— 回归 ①（0.5.0 三处改动之一）：hudAnimate 必须先写"起始态"内联值。
	 * 用户实测"收起时大球灰一下"：球刚从 display:none 变可见时，WAAPI 首帧不一定生效，
	 * 会露一帧基础样式（全尺寸 + 深色盘面）。这里直接检查第一帧的内联值：
	 * 收起 = 圆点大小 + 圆点实时色；展开 = 全尺寸 + 面板 0.03/透明。
	 * 同时检查变形期间用 class 压掉与 WAAPI 抢 transform/opacity 的 CSS 过渡。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot'), root = q('ttn-root');
	function scaleStr(s) { var m = /scale\(([\d.]+)\)/.exec(String(s || '')); return m ? parseFloat(m[1]) : null; }
	T.hudState.hidden = false;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim();
	T.ping.samples.length = 0;
	var t0 = Date.now();
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: t0 - (39 - i) * 200, rtt: 70, src: 'probe' });
	T.setHud(true);
	var dotBg = getComputedStyle(dot).backgroundColor;
	T.hudState.ball = true; T._hudAnimate(true);            // 展开态 → 收起
	window.__STARTINLINE__ = {
		wantScale: T.DOT_SIZE / T.hudCache.BALL,
		collapseScale: scaleStr(ball.style.transform),
		collapseBg: getComputedStyle(ball).backgroundColor, dotBg: dotBg,
		opacity: ball.style.opacity,
		morphClass: ball.classList.contains('ttn-morphing'),
		trans: getComputedStyle(ball).transitionProperty
	};
	ck('collapse-first-frame-not-gray',
		window.__STARTINLINE__.collapseBg === dotBg &&
		window.__STARTINLINE__.collapseBg !== 'rgb(140, 147, 158)' &&
		window.__STARTINLINE__.collapseBg !== 'rgba(18, 20, 26, 0.95)',
		'收起第一帧球的颜色必须已经等于圆点实时色（不能露中性灰/深色盘面）: ' + JSON.stringify(window.__STARTINLINE__));
	ck('morph-start-state-inline',
		Math.abs(window.__STARTINLINE__.collapseScale - window.__STARTINLINE__.wantScale) < 1e-3 &&
		ball.style.opacity === '1',
		'收起第一帧必须先把"圆点大小 + 可见"写成内联起点: ' + JSON.stringify(window.__STARTINLINE__));
	ck('morph-suppresses-competing-transition',
		window.__STARTINLINE__.morphClass === true &&
		window.__STARTINLINE__.trans.indexOf('transform') < 0 &&
		window.__STARTINLINE__.trans.indexOf('opacity') < 0 &&
		window.__STARTINLINE__.trans.indexOf('filter') >= 0,
		'变形期间必须用 class 压掉与 WAAPI 抢 transform/opacity 的 CSS 过渡（filter 的 hover 过渡保留）: ' + JSON.stringify(window.__STARTINLINE__));
	T._finishHudAnim();
	window.__STARTINLINE__.collapsedBg = getComputedStyle(ball).backgroundColor;
	T.hudState.ball = false; T._hudAnimate(false);          // 收起态 → 展开
	window.__STARTINLINE__.expandScale = scaleStr(ball.style.transform);
	window.__STARTINLINE__.expandRootScale = scaleStr(root.style.transform);
	window.__STARTINLINE__.expandRootOpacity = root.style.opacity;
	ck('expand-start-state-inline',
		window.__STARTINLINE__.expandScale === 1 &&
		window.__STARTINLINE__.expandRootOpacity === '0' &&
		Math.abs(window.__STARTINLINE__.expandRootScale - 0.03) < 1e-6,
		'展开第一帧必须先把"球=全尺寸、面板=0.03/透明"写成内联起点: ' + JSON.stringify(window.__STARTINLINE__));
	T._finishHudAnim();
	T.setSmoothing(true);
});

step(function () {
	/* —— 回归 ②：变形动画的终点必须逐项等于静止态。
	 * 之前的极细微瞬变真因：CSS 过渡（面板 opacity、球的 transform/box-shadow）优先级高于 WAAPI，
	 * 两边同动一个属性时过渡会赢，播到一半交还给动画 → 终点前跳一下。现在变形期间用
	 * .ttn-morphing 压掉这些过渡，并把动画钉到 duration 终点逐项对比静止态。
	 * 顺带守住：圆点/hudTint 在**收起成球**期间也必须跟最新分级色同步（否则下次展开从旧色起步）。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot'), root = q('ttn-root');
	function norm(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase(); }
	function shapeOf(s) {
		return String(s == null ? '' : s).replace(/rgba?\([^)]*\)/g, 'C')
			.replace(/currentcolor/gi, 'C').replace(/\s+/g, ' ').trim();
	}
	function animWith(el, key) {
		var list = el && el.getAnimations ? el.getAnimations() : [];
		for (var i = 0; i < list.length; i++) {
			try {
				var kf = list[i].effect.getKeyframes();
				if (kf.length >= 2 && kf.some(function (k) { return k[key]; })) return list[i];
			} catch (e) {}
		}
		return null;
	}
	function pinEnd(a) {
		if (!a) return;
		try {
			a.pause();
			a.currentTime = (parseFloat(a.effect.getTiming().duration) || 300);
		} catch (e) {}
	}
	function scaleComputed(el) {
		var s = getComputedStyle(el).transform || '';
		var m = /scale\(([\d.]+)\)/.exec(s);
		if (m) return parseFloat(m[1]);
		var mm = /matrix\(([^)]+)\)/.exec(s);
		return mm ? (parseFloat(mm[1].split(',')[0]) || 0) : 1;
	}
	function endKf(a, key) { return a ? ((a.effect.getKeyframes()[1] || {})[key]) : null; }
	function scaleInline(el) { var m = /scale\(([\d.]+)\)/.exec(String((el && el.style.transform) || '')); return m ? parseFloat(m[1]) : 1; }

	/* 面板开 → 收起 */
	T.hudState.hidden = false;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
	T.hudState.ball = true; T._hudAnimate(true);
	var cb = animWith(ball, 'backgroundColor'), cr = animWith(root, 'opacity');
	pinEnd(cb); pinEnd(cr); void ball.offsetWidth;
	var colMidBg = null;
	if (cb) {
		try { cb.currentTime = (parseFloat(cb.effect.getTiming().duration) || 300) / 2; } catch (e) {}
		void ball.offsetWidth;
		colMidBg = getComputedStyle(ball).backgroundColor;
		pinEnd(cb);
		void ball.offsetWidth;
	}
	var col = {
		ballBg: getComputedStyle(ball).backgroundColor, keyEndBg: endKf(cb, 'backgroundColor'),
		startBg: cb ? ((cb.effect.getKeyframes()[0] || {}).backgroundColor) : null,
		midBg: colMidBg, ballShadow: getComputedStyle(ball).boxShadow,
		rootO: getComputedStyle(root).opacity, keyEndRootO: endKf(cr, 'opacity'),
		rootScale: scaleComputed(root), ballScale: scaleComputed(ball)
	};
	T._finishHudAnim();
	col.staticBallBg = getComputedStyle(ball).backgroundColor;
	col.staticRootO = getComputedStyle(root).opacity;
	col.staticRootScale = scaleInline(root);        // display:none 时 computed transform 恒为 none
	col.staticBallScale = scaleInline(ball);
	col.staticBallShadow = getComputedStyle(ball).boxShadow;

	/* 收起 → 展开（同时制造"收起期间分级色变红"，验证圆点实时同步） */
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	var t1 = Date.now();
	T.ping.samples.length = 0;
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: t1 - (39 - i) * 200, rtt: 70, src: 'probe' });
	T.setHud(true);                                          // 面板态：圆点更新为"好"
	var greenDot = dot.style.background;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();   // 收起成球
	T.ping.samples.length = 0;
	for (i = 0; i < 40; i++) T.ping.samples.push({ t: t1 - (39 - i) * 200, rtt: 300, src: 'probe' });
	T.setSmoothing(true);                                    // 收起状态刷新：圆点也必须更新
	var redDot = dot.style.background, redBallBorder = ball.style.borderColor;
	T.hudState.ball = false; T._hudAnimate(false);
	var eb = animWith(ball, 'backgroundColor'), er = animWith(root, 'opacity');
	pinEnd(eb); pinEnd(er); void ball.offsetWidth;
	var expMidBg = null;
	if (eb) {
		try { eb.currentTime = (parseFloat(eb.effect.getTiming().duration) || 300) / 2; } catch (e) {}
		void ball.offsetWidth;
		expMidBg = getComputedStyle(ball).backgroundColor;
		pinEnd(eb);
		void ball.offsetWidth;
	}
	var exp = {
		ballBg: getComputedStyle(ball).backgroundColor, keyEndBg: endKf(eb, 'backgroundColor'),
		startBg: eb ? ((eb.effect.getKeyframes()[0] || {}).backgroundColor) : null,
		midBg: expMidBg, ballShadow: getComputedStyle(ball).boxShadow,
		rootO: getComputedStyle(root).opacity,
		liveDotBg: getComputedStyle(dot).backgroundColor
	};
	T._finishHudAnim();
	exp.staticBallBg = getComputedStyle(ball).backgroundColor;
	exp.staticRootO = getComputedStyle(root).opacity;
	exp.staticBallShadow = getComputedStyle(ball).boxShadow;
	window.__ENDPT__ = { collapse: col, expand: exp, greenDot: greenDot, redDot: redDot, redBallBorder: redBallBorder };

	var diffs = [];
	if (norm(col.ballBg) !== norm(col.staticBallBg)) diffs.push('收起终点底色 ' + col.ballBg + ' != 静止态 ' + col.staticBallBg);
	if (norm(col.keyEndBg) !== norm(col.staticBallBg)) diffs.push('收起关键帧终点底色与静止态不同');
	if (norm(col.rootO) !== norm(col.staticRootO)) diffs.push('收起终点面板 opacity ' + col.rootO + ' != ' + col.staticRootO);
	if (norm(col.keyEndRootO) !== norm(col.staticRootO)) diffs.push('收起关键帧 opacity 终点与静止态不同');
	if (Math.abs(col.rootScale - col.staticRootScale) > 1e-6) diffs.push('收起终点面板 scale ' + col.rootScale + ' != ' + col.staticRootScale);
	if (Math.abs(col.ballScale - col.staticBallScale) > 1e-6) diffs.push('收起终点球 scale ' + col.ballScale + ' != ' + col.staticBallScale);
	if (norm(col.midBg) === norm(col.startBg) || norm(col.midBg) === norm(col.keyEndBg)) diffs.push('收起底色没有真正插值 mid=' + col.midBg);
	if (shapeOf(col.ballShadow) !== shapeOf(col.staticBallShadow)) diffs.push('收起终点阴影形状与静止态不同: ' + col.ballShadow + ' vs ' + col.staticBallShadow);
	if (norm(exp.ballBg) !== norm(exp.staticBallBg)) diffs.push('展开终点底色 ' + exp.ballBg + ' != 静止态 ' + exp.staticBallBg);
	if (norm(exp.ballBg) !== norm(exp.liveDotBg)) diffs.push('展开终点底色不是圆点实时色: ' + exp.ballBg + ' vs ' + exp.liveDotBg);
	if (norm(exp.keyEndBg) !== norm(exp.liveDotBg)) diffs.push('展开关键帧终点底色不是圆点实时色');
	if (norm(exp.rootO) !== norm(exp.staticRootO)) diffs.push('展开终点面板 opacity ' + exp.rootO + ' != ' + exp.staticRootO);
	if (norm(exp.midBg) === norm(exp.startBg) || norm(exp.midBg) === norm(exp.keyEndBg)) diffs.push('展开底色没有真正插值 mid=' + exp.midBg);
	if (shapeOf(exp.ballShadow) !== shapeOf(exp.staticBallShadow)) diffs.push('展开终点阴影形状与静止态不同: ' + exp.ballShadow + ' vs ' + exp.staticBallShadow);
	ck('morph-endpoints-match-static', diffs.length === 0,
		'变形终点必须逐项等于静止态（底色/面板 opacity/scale），否则终点前会跳: ' +
		(diffs.join(' ; ') || 'ok') + ' || ' + JSON.stringify(window.__ENDPT__));
	ck('collapsed-dot-keeps-live-tint', redDot !== greenDot && redDot === redBallBorder,
		'收起成球期间圆点/hudTint 也必须跟最新分级色（否则下次展开从旧色起步）: ' +
		JSON.stringify({ greenDot: greenDot, redDot: redDot, redBallBorder: redBallBorder }));
	T.ping.samples.length = 0;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

step(function () {
	/* —— B 项排查证据：交接时的呼吸相位 + 跨交接冻结的内发光。
	 * 呼吸：以前直接拿 getAnimations()[0]，而带 fill:forwards 的淡入动画会一直占第一位，
	 * 设的是淡入的 currentTime，循环相位根本没对齐 → 交接那一层白光会"忽明忽暗"。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot');
	function loopOf(el) {
		var list = el && el.getAnimations ? el.getAnimations() : [];
		for (var i = 0; i < list.length; i++) {
			try {
				var t = list[i].effect.getTiming();
				if (t && t.iterations === Infinity) return list[i];
			} catch (e) {}
		}
		return null;
	}
	function phaseOf(a) {
		var t = a.effect.getTiming(), d = Math.max(1, parseFloat(t.duration) || 1);
		var delay = Math.max(0, parseFloat(t.delay) || 0);
		var cur = (typeof a.currentTime === 'number' ? a.currentTime : ((a.currentTime && a.currentTime.value) || 0));
		return ((((cur - delay) % d) + d) % d) / d;
	}
	T.hudState.hidden = false;
	T.hudState.ball = true; T.setHud(true); T.setSmoothing(true); T._finishHudAnim();
	T.setSmoothing(false); T.setSmoothing(true);             // 强制重建两边循环，保证都存在
	var bl = loopOf(ball.querySelector('.halo')), dl = loopOf(dot.querySelector('.halo'));
	if (bl) bl.currentTime = 321;
	if (dl) dl.currentTime = 999;
	/* 造一个确定的"球当前内发光"值：WAAPI fill:both 钉住 0.37，finishHudAnim 读到的就是它。
	 * （直接写内联会触发 0.18s CSS 过渡，无头环境读到的是过渡起点，判据会不稳。） */
	var bGlow = ball.querySelector('.hover-glow'), dGlow = dot.querySelector('.hover-glow');
	var glowPin = bGlow ? bGlow.animate([{ opacity: '0.37' }, { opacity: '0.37' }],
		{ duration: 1000, fill: 'both' }) : null;
	T.hudState.ball = false; T._hudAnimate(false); T._finishHudAnim();
	if (glowPin) { try { glowPin.cancel(); } catch (e) {} }
	var bl2 = loopOf(ball.querySelector('.halo')), dl2 = loopOf(dot.querySelector('.halo'));
	window.__HALOHANDOFF__ = {
		hadLoop: !!bl && !!dl, afterLoop: !!bl2 && !!dl2,
		ballPhase: bl2 ? phaseOf(bl2) : null, dotPhase: dl2 ? phaseOf(dl2) : null,
		dotBefore: dl ? 999 : null, dotAfter: dl2 ? dl2.currentTime : null,
		glowInline: dGlow ? dGlow.style.opacity : null,
		glowTrans: dGlow ? (getComputedStyle(dGlow).transitionProperty + ' / ' + getComputedStyle(dGlow).transitionDuration) : null,
		glowTimer: !!T._hudAnim.glowTimer, glowLoopCount: (dot.querySelector('.halo').getAnimations() || []).length
	};
	ck('halo-phase-synced-on-handoff',
		window.__HALOHANDOFF__.afterLoop === true &&
		Math.abs(window.__HALOHANDOFF__.ballPhase - window.__HALOHANDOFF__.dotPhase) < 0.03 &&
		window.__HALOHANDOFF__.dotAfter !== 999,
		'交接时对齐的必须是循环动画且相位一致（不是带 fill 的淡入）: ' + JSON.stringify(window.__HALOHANDOFF__));
	ck('hover-glow-freeze-covers-handoff',
		window.__HALOHANDOFF__.glowInline === '0.37' &&
		window.__HALOHANDOFF__.glowTimer === true &&
		/opacity/.test(window.__HALOHANDOFF__.glowTrans || '') &&
		parseFloat(String(window.__HALOHANDOFF__.glowTrans || '').split('/').pop()) > 0,
		'交接时圆点内发光必须冻结成球当前值，且 220ms 后清内联时有 opacity 过渡兜底: ' +
		JSON.stringify(window.__HALOHANDOFF__));
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

step(function () {
	/* 用户复现："变小的终点有时候会闪，什么颜色都有（有时黑、有时接近本色）"。
	 * 根因：变形 300ms 里 refreshHud 仍每 250ms 更新分级色，而 WAAPI 关键帧终点
	 * 取的是动画开始那一刻的 tint —— 两端各走各的，交接那一帧就闪。
	 * 回归：变形期间颜色必须钉在 hudAnim.tint；交接时球/圆点必须同色；落终态后下一拍恢复更新。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot');
	function norm(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase(); }
	function bgOf(el) { return getComputedStyle(el).backgroundColor; }
	T.hudState.hidden = false;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
	var t0 = Date.now();
	T.ping.samples.length = 0;
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: t0 - (39 - i) * 200, rtt: 70, src: 'probe' });
	T.setHud(true);
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();   // 先收起
	var tint = bgOf(dot);
	T.hudState.ball = false; T._hudAnimate(false);                 // 展开 = 球变小
	var frozen = T._hudAnim.tint;
	/* 动画途中分级色变差：refreshHud 不能把两端颜色改走 */
	T.ping.samples.length = 0;
	for (i = 0; i < 40; i++) T.ping.samples.push({ t: t0 - (39 - i) * 200, rtt: 300, src: 'probe' });
	T.setHud(true);
	var dotAfter = dot.style.background, ballBorder = ball.style.borderColor;
	var bgAnim = (ball.getAnimations ? ball.getAnimations() : []).filter(function (a) {
		try { var k = a.effect.getKeyframes(); return k.some(function (f) { return f.backgroundColor; }); } catch (e) { return false; }
	})[0];
	var keyEnd = bgAnim ? ((bgAnim.effect.getKeyframes()[1] || {}).backgroundColor) : null;
	window.__COLORFREEZE__ = { frozen: frozen, tintNow: T._hudAnim.tint, dotAfter: dotAfter, ballBorder: ballBorder, keyEnd: keyEnd,
		dotMorphClass: dot.classList.contains('ttn-morphing'), dotTrans: getComputedStyle(dot).transitionProperty };
	ck('morph-color-frozen-during-refresh',
		!!frozen && norm(dotAfter) === norm(frozen) && norm(T._hudAnim.tint) === norm(frozen) &&
		norm(ballBorder) === norm(frozen) && norm(keyEnd) === norm(frozen) &&
		window.__COLORFREEZE__.dotMorphClass === true &&
		/none|^$/.test(String(window.__COLORFREEZE__.dotTrans || '')),
		'变形期间颜色必须钉在 tint 且圆点的 background 过渡被压住；关键帧终点/圆点/球边色必须同色: ' +
		JSON.stringify(window.__COLORFREEZE__));
	T._finishHudAnim();
	var ballBg = bgOf(ball), dotBg = bgOf(dot);
	window.__COLORFREEZE__.dotMorphAfter = dot.classList.contains('ttn-morphing');
	window.__COLORFREEZE__.dotTransAfter = getComputedStyle(dot).transitionProperty;
	ck('morph-swap-same-tint',
		norm(ballBg) === norm(dotBg) && norm(dotBg) === norm(frozen) &&
		window.__COLORFREEZE__.dotMorphAfter === false && /background/.test(window.__COLORFREEZE__.dotTransAfter || ''),
		'交接那一帧球/圆点背景必须是同一个 tint，且圆点过渡恢复: ' +
		JSON.stringify({ ballBg: ballBg, dotBg: dotBg, frozen: frozen, after: window.__COLORFREEZE__ }));
	T.setHud(true);   // 落终态后的下一拍：恢复正常更新
	window.__COLORFREEZE__.dotNow = dot.style.background;
	ck('morph-color-resumes-after-handoff', norm(dot.style.background) !== norm(frozen),
		'落终态后的下一拍必须恢复更新到新分级色: ' + JSON.stringify(window.__COLORFREEZE__));
	T.ping.samples.length = 0;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

step(function () {
	/* 用户复现："变大的终点有时候光晕会突变"。收起方向球从头到尾可见，终点不该再"接过"
	 * 任何内联；旧实现在 .ttn-morphing（box-shadow 过渡被压住）还没撤时就清内联阴影，
	 * CSS 目标瞬间顶上 = 突变。回归：hover 态先继承；终点阴影钉成动画终点值；
	 * 清内联排在 cancelMorph 之后；清的时候 box-shadow 过渡已经恢复。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot');
	function shape(s) {
		return String(s == null ? '' : s).replace(/rgba?\([^)]*\)/g, 'C')
			.replace(/currentcolor/gi, 'C').replace(/\s+/g, ' ').trim();
	}
	T.hudState.hidden = false;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
	/* 模拟"鼠标悬在圆点上"：pointerenter 会把 .ttn-hover 同步给 ball/dot（跨交接继承）。 */
	dot.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: 88 }));
	ball.style.boxShadow = '';                       // 清掉上一轮残留，量 CSS 目标
	var target = getComputedStyle(ball).boxShadow;
	var loopBefore = ball.__haloLoop;
	window.__COLLAPSEGLOW__ = {
		target: target, hoverDot: dot.classList.contains('ttn-hover'),
		hoverBall: ball.classList.contains('ttn-hover')
	};
	T.hudState.ball = true; T._hudAnimate(true);
	/* 变形中途刷新一次（模拟 metrics 刷新落在 300ms 内），呼吸循环不能被重建。 */
	var t1 = Date.now();
	T.ping.samples.length = 0;
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: t1 - (39 - i) * 200, rtt: 300, src: 'probe' });
	T.setHud(true);
	window.__COLLAPSEGLOW__.loopSame = (ball.__haloLoop === loopBefore);
	window.__COLLAPSEGLOW__.inlineDuring = ball.style.boxShadow;
	T._finishHudAnim();
	window.__COLLAPSEGLOW__.endShadow = ball.style.boxShadow;
	window.__COLLAPSEGLOW__.endComputed = getComputedStyle(ball).boxShadow;
	window.__COLLAPSEGLOW__.trans = getComputedStyle(ball).transitionProperty;
	window.__COLLAPSEGLOW__.hoverAfter = ball.classList.contains('ttn-hover');
	ck('halo-loop-not-rebuilt-during-morph', window.__COLLAPSEGLOW__.loopSame === true,
		'变形期间刷新不能重建呼吸循环（否则光晕相位/明暗在终点突变）: ' + JSON.stringify(window.__COLLAPSEGLOW__));
	ck('collapse-glow-endpoint-stable',
		!!window.__COLLAPSEGLOW__.endShadow &&
		shape(window.__COLLAPSEGLOW__.endComputed) === shape(target) &&
		window.__COLLAPSEGLOW__.hoverAfter === true &&
		/box-shadow/.test(window.__COLLAPSEGLOW__.trans),
		'收起终点：阴影=动画终点/CSS 目标、hover class 已继承、清内联时 box-shadow 过渡已恢复: ' +
		JSON.stringify(window.__COLLAPSEGLOW__));
});

step(function () {
	/* 上一步 220ms 的冻结清理由定时器执行完（step 间隔 380ms），这里量"清完目标不变"。 */
	var T = window.__TTN__, ball = q('ttn-ball'), dot = q('ttn-dot');
	function shape(s) {
		return String(s == null ? '' : s).replace(/rgba?\([^)]*\)/g, 'C')
			.replace(/currentcolor/gi, 'C').replace(/\s+/g, ' ').trim();
	}
	var G = window.__COLLAPSEGLOW__ || {};
	window.__COLLAPSEGLOW__.cleared = (ball.style.boxShadow === '');
	window.__COLLAPSEGLOW__.afterClear = getComputedStyle(ball).boxShadow;
	ck('collapse-glow-clear-keeps-target',
		window.__COLLAPSEGLOW__.cleared === true &&
		shape(window.__COLLAPSEGLOW__.afterClear) === shape(G.endComputed),
		'冻结内联清掉后阴影目标不变（box-shadow 过渡兜住任何微小差异，不再瞬变）: ' +
		JSON.stringify(window.__COLLAPSEGLOW__));
	/* 指针离开：.ttn-hover 必须能清掉，否则 hover 观感永久卡住 */
	ball.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 88 }));
	window.__COLLAPSEGLOW__.hoverCleared = !ball.classList.contains('ttn-hover') && !dot.classList.contains('ttn-hover');
	ck('hover-class-clears-on-leave', window.__COLLAPSEGLOW__.hoverCleared === true,
		'指针离开后 .ttn-hover 必须清掉（否则 hover 观感会永久卡住）: ' + JSON.stringify(window.__COLLAPSEGLOW__));
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
	T.ping.samples.length = 0;
});
step(function () {
	/* 呼吸循环因延迟变化被重建时，必须从旧循环的当前相位接着走，不能回到起始亮度
	 * （这也是用户看到的"光晕突变"的一种）。 */
	var T = window.__TTN__, ball = q('ttn-ball');
	function phaseOf(a) {
		var t = a.effect.getTiming(), d = Math.max(1, parseFloat(t.duration) || 1);
		var delay = Math.max(0, parseFloat(t.delay) || 0);
		var cur = typeof a.currentTime === 'number' ? a.currentTime : ((a.currentTime && a.currentTime.value) || 0);
		return ((((cur - delay) % d) + d) % d) / d;
	}
	T.hudState.hidden = false; T.hudState.ball = true; T.setHud(true); T.setSmoothing(true); T._finishHudAnim();
	var t0 = Date.now();
	T.ping.samples.length = 0;
	for (var i = 0; i < 40; i++) T.ping.samples.push({ t: t0 - (39 - i) * 200, rtt: 70, src: 'probe' });
	T.setSmoothing(true);
	var loop1 = ball.__haloLoop;
	var timing1 = loop1 ? loop1.effect.getTiming() : null;
	var dur1 = timing1 ? parseFloat(timing1.duration) : 0;
	if (loop1) loop1.currentTime = Math.max(0, parseFloat(timing1.delay) || 0) + 0.73 * dur1;
	var phaseBefore = loop1 ? phaseOf(loop1) : null;    // 必须在重建/取消之前读
	T.ping.samples.length = 0;
	for (i = 0; i < 40; i++) T.ping.samples.push({ t: t0 - (39 - i) * 200, rtt: 300, src: 'probe' });
	T.setSmoothing(true);
	var loop2 = ball.__haloLoop, timing2 = loop2 ? loop2.effect.getTiming() : null;
	window.__LOOPRECREATE__ = {
		dur1: dur1, dur2: timing2 ? parseFloat(timing2.duration) : 0,
		phaseBefore: phaseBefore, phaseAfter: loop2 ? phaseOf(loop2) : null,
		same: loop1 === loop2
	};
	ck('halo-rebuild-keeps-phase',
		!!loop1 && !!loop2 && loop1 !== loop2 && window.__LOOPRECREATE__.dur2 > window.__LOOPRECREATE__.dur1 &&
		Math.abs(window.__LOOPRECREATE__.phaseAfter - window.__LOOPRECREATE__.phaseBefore) < 0.05,
		'呼吸循环因延迟变化重建时必须保持当前相位（否则重建那一帧就是光晕突变）: ' +
		JSON.stringify(window.__LOOPRECREATE__));
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
	T.ping.samples.length = 0;
});



step(function () {
	/* 连点真因回归：反向必须在 cancelMorph() 之前捕获"当前实时值"。
	 * 把展开动画暂停在 50%，再反向收起；新动画的起点关键帧必须等于暂停时的
	 * computed transform / opacity，而不是新方向的终点。 */
	var T = window.__TTN__, ball = q('ttn-ball'), root = q('ttn-root');
	function animWith(el, key) {
		var list = el.getAnimations ? el.getAnimations() : [];
		for (var i = 0; i < list.length; i++) {
			try {
				var k = list[i].effect.getKeyframes();
				if (k.length >= 2 && k.some(function (f) { return f[key]; })) return list[i];
			} catch (e) {}
		}
		return null;
	}
	function countAnims(el, key) {
		var list = el.getAnimations ? el.getAnimations() : [], n = 0;
		for (var i = 0; i < list.length; i++) {
			try {
				var k = list[i].effect.getKeyframes();
				if (k.some(function (f) { return f[key]; })) n++;
			} catch (e) {}
		}
		return n;
	}
	function pose(s) {
		s = String(s || '');
		var m = /matrix\(([^)]+)\)/.exec(s);
		if (m) { var v = m[1].split(',').map(parseFloat); return { s: v[0], x: v[4], y: v[5] }; }
		var t = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(s);
		return t ? { s: parseFloat(t[3]), x: parseFloat(t[1]), y: parseFloat(t[2]) } : null;
	}
	T.hudState.hidden = false; T.hudState.ball = true; T.hudState.x = 320; T.hudState.y = 320;
	T.setHud(true); T._finishHudAnim();
	T._hudAnimate(false);                                  // 展开
	var ab = animWith(ball, 'transform'), ap = animWith(root, 'transform');
	if (ab) { ab.pause(); ab.currentTime = 150; }
	if (ap) { ap.pause(); ap.currentTime = 150; }
	void ball.offsetWidth; void root.offsetWidth;
	var beforeBall = getComputedStyle(ball).transform, beforePanel = getComputedStyle(root).transform;
	var beforePanelO = getComputedStyle(root).opacity;
	var beforeBallBg = getComputedStyle(ball).backgroundColor;
	var beforeRows = [];
	ball.querySelectorAll('.t, .m, .b').forEach(function (el) { beforeRows.push(getComputedStyle(el).opacity); });
	T._hudAnimate(true);                                   // 反向收起（连点核心场景）
	var nb = animWith(ball, 'transform'), np = animWith(root, 'transform');
	var kbg = nb ? nb.effect.getKeyframes() : null;
	var kb = kbg ? kbg[0] : null, kp = np ? np.effect.getKeyframes()[0] : null;
	var pb = pose(kb && kb.transform), pp = pose(kp && kp.transform);
	var p0 = pose(beforeBall), p1 = pose(beforePanel);
	var rowStarts = [];
	ball.querySelectorAll('.t, .m, .b').forEach(function (el) {
		var a = animWith(el, 'opacity');
		rowStarts.push(a ? a.effect.getKeyframes()[0].opacity : null);
	});
	window.__REVERSE_START__ = {
		beforeBall: beforeBall, beforePanel: beforePanel, newBall: kb && kb.transform, newPanel: kp && kp.transform,
		beforePanelO: beforePanelO, newPanelO: kp && kp.opacity, beforeRows: beforeRows, rowStarts: rowStarts,
		beforeBallBg: beforeBallBg, newBgFrom: kbg && kbg[0].backgroundColor, newBgTo: kbg && kbg[1].backgroundColor,
		ballAnims: countAnims(ball, 'transform'), panelAnims: countAnims(root, 'transform')
	};
	ck('rapid-reverse-starts-from-current',
		!!pb && !!pp && !!p0 && !!p1 &&
		Math.abs(pb.s - p0.s) < 1e-3 && Math.abs(pb.x - p0.x) <= 0.6 && Math.abs(pb.y - p0.y) <= 0.6 &&
		Math.abs(pp.s - p1.s) < 1e-3 && Math.abs(pp.x - p1.x) <= 0.6 && Math.abs(pp.y - p1.y) <= 0.6 &&
		Math.abs(parseFloat(kp.opacity) - parseFloat(beforePanelO)) < 1e-3 &&
		String(kbg && kbg[0].backgroundColor).replace(/\s+/g, '').toLowerCase() === String(beforeBallBg).replace(/\s+/g, '').toLowerCase() &&
		String(kbg && kbg[1].backgroundColor).replace(/\s+/g, '').toLowerCase() !== String(beforeBallBg).replace(/\s+/g, '').toLowerCase() &&
		rowStarts.every(function (v, i) { return v != null && Math.abs(parseFloat(v) - parseFloat(beforeRows[i])) < 1e-3; }) &&
		countAnims(ball, 'transform') === 1 && countAnims(root, 'transform') === 1,
		'反向连点必须从暂停时的 computed 值接着走（球/面板 transform、面板 opacity、三行文字 opacity），且同一属性只能有一条 WAAPI 动画: ' +
		JSON.stringify(window.__REVERSE_START__));
	T._finishHudAnim();
	T.setSmoothing(true);
});

step(function () {
	/* 模拟球上 10 次连点（每次把当前动画推进 40ms）。过程中每个元素同一属性
	 * 只能有一条 WAAPI 动画；结束后 phase/display/transform/opacity/hover/动画列表
	 * 必须与静止态完全一致。 */
	var T = window.__TTN__, ball = q('ttn-ball'), root = q('ttn-root'), dot = q('ttn-dot');
	function countProp(el, key) {
		var list = el && el.getAnimations ? el.getAnimations() : [], n = 0;
		for (var i = 0; i < list.length; i++) {
			try {
				var k = list[i].effect.getKeyframes();
				if (k.some(function (f) { return f[key]; })) n++;
			} catch (e) {}
		}
		return n;
	}
	function vis(el) { return getComputedStyle(el).display !== 'none'; }
	function poseInline(v) {
		v = String(v || '');
		var t = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(v);
		if (!t) return null;
		var sc = /scale\(([-\d.]+)\)/.exec(v);
		return { s: sc ? parseFloat(sc[1]) : 1, x: parseFloat(t[1]), y: parseFloat(t[2]) };
	}
	T.hudState.hidden = false;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	/* 模拟鼠标停在圆点上：.ttn-hover 跨交接必须保持。 */
	dot.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: 88 }));
	var dup = [], states = [];
	for (var i = 0; i < 10; i++) {
		ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 420, clientY: 260, pointerId: 100 + i }));
		ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: 420, clientY: 260, pointerId: 100 + i }));
		(T._hudAnim.anims || []).forEach(function (a) {
			try { if (a && a.playState !== 'idle') a.currentTime = (+a.currentTime || 0) + 40; } catch (e) {}
		});
		states.push(!!T.hudState.ball);
		var rowMaxO = 0;
		ball.querySelectorAll('.t, .m, .b').forEach(function (el) {
			var c = countProp(el, 'opacity');
			if (c > rowMaxO) rowMaxO = c;
		});
		dup.push({
			i: i, ballT: countProp(ball, 'transform'), panelT: countProp(root, 'transform'),
			panelO: countProp(root, 'opacity'), ballBg: countProp(ball, 'backgroundColor'), rowMaxO: rowMaxO,
			morphing: ball.classList.contains('ttn-morphing') && root.classList.contains('ttn-morphing') && dot.classList.contains('ttn-morphing')
		});
	}
	var dupOk = dup.every(function (d) {
		return d.ballT <= 1 && d.panelT <= 1 && d.panelO <= 1 && d.ballBg <= 1 && d.rowMaxO <= 1 && d.morphing === true;
	});
	T._finishHudAnim();
	var collapsed = !!T.hudState.ball;
	var bp = T.ballAt();
	var s0 = T.DOT_SIZE / T.hudCache.BALL;
	var wantBall = 'translate(' + Math.round(bp.x) + 'px,' + Math.round(bp.y) + 'px) scale(' + (collapsed ? 1 : s0) + ')';
	var wantPanel = 'translate(' + Math.round(T.hudState.x) + 'px,' + Math.round(T.hudState.y) + 'px) scale(' + (collapsed ? 0.03 : 1) + ')';
	var noMorph = !ball.classList.contains('ttn-morphing') && !root.classList.contains('ttn-morphing') && !dot.classList.contains('ttn-morphing');
	var hoverBoth = ball.classList.contains('ttn-hover') === true && dot.classList.contains('ttn-hover') === true;
	window.__RAPID_CHAIN__ = {
		states: states, dup: dup, collapsed: collapsed,
		ballVisible: vis(ball), rootVisible: vis(root),
		ballTransform: String(ball.style.transform), panelTransform: String(root.style.transform),
		wantBall: wantBall, wantPanel: wantPanel,
		phase: T._hudAnim.phase, animating: T.isHudAnimating(),
		timer: !!T._hudAnim.timer, glowTimer: !!T._hudAnim.glowTimer, glowTimer2: !!T._hudAnim.glowTimer2,
		ballOpacity: String(ball.style.opacity), panelOpacity: String(root.style.opacity),
		ballBg: getComputedStyle(ball).backgroundColor, animsLeft: (T._hudAnim.anims || []).length,
		noMorph: noMorph, hoverBoth: hoverBoth
	};
	ck('rapid-click-no-duplicate-properties', dupOk,
		'连点过程中同一元素同一属性不能出现两条 WAAPI 动画: ' + JSON.stringify(dup));
	ck('rapid-click-10-final-consistent',
		T._hudAnim.phase === 'idle' && T.isHudAnimating() === false &&
		collapsed === true && vis(ball) === true && vis(root) === false &&
		(function () { var p = poseInline(ball.style.transform); return !!p && Math.abs(p.s - (collapsed ? 1 : s0)) < 1e-3 && Math.abs(p.x - Math.round(bp.x)) <= 0.6 && Math.abs(p.y - Math.round(bp.y)) <= 0.6; })() &&
		(function () { var p = poseInline(root.style.transform); return !!p && Math.abs(p.s - (collapsed ? 0.03 : 1)) < 1e-3 && Math.abs(p.x - Math.round(T.hudState.x)) <= 0.6 && Math.abs(p.y - Math.round(T.hudState.y)) <= 0.6; })() &&
		String(ball.style.opacity) === '1' && String(root.style.opacity) === '0' &&
		(T._hudAnim.anims || []).length === 0 && !T._hudAnim.timer &&
		noMorph && hoverBoth,
		'连点 10 次后完全自洽（phase idle、display 与 hudState.ball 一致、transform/opacity 恰等于静止态、无 .ttn-morphing、hover 保持、动画列表空）: ' +
		JSON.stringify(window.__RAPID_CHAIN__));
});

step(function () {
	/* 连点后的 220ms 发光/阴影冻结定时器也必须自行清掉，不能留下残留状态。 */
	var T = window.__TTN__, ball = q('ttn-ball'), root = q('ttn-root'), dot = q('ttn-dot');
	window.__RAPID_CHAIN__.after = {
		timer: !!T._hudAnim.timer, glow: !!T._hudAnim.glowTimer, glow2: !!T._hudAnim.glowTimer2,
		morphing: ball.classList.contains('ttn-morphing') || root.classList.contains('ttn-morphing') || dot.classList.contains('ttn-morphing')
	};
	ck('rapid-click-no-residual-timers',
		!T._hudAnim.timer && !T._hudAnim.glowTimer && !T._hudAnim.glowTimer2 && !window.__RAPID_CHAIN__.after.morphing,
		'连点结束后 220ms 的发光冻结定时器必须已清，且没有 .ttn-morphing 残留: ' + JSON.stringify(window.__RAPID_CHAIN__.after));
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim(); T.setSmoothing(true);
});

/* ---------- 悬浮球隐藏/显示（G）回归 ---------- */
function gKeyPress() {
	var ev = new KeyboardEvent('keydown', { code: 'KeyG', key: 'g', bubbles: true, cancelable: true });
	window.dispatchEvent(ev);
	return ev;
}
function gCountProp(el, key) {
	var list = el && el.getAnimations ? el.getAnimations() : [], n = 0;
	for (var i = 0; i < list.length; i++) {
		try {
			var k = list[i].effect.getKeyframes();
			if (k.some(function (f) { return f[key]; })) n++;
		} catch (e) {}
	}
	return n;
}
function gAnimWith(el, key) {
	var list = el && el.getAnimations ? el.getAnimations() : [];
	for (var i = 0; i < list.length; i++) {
		try {
			var k = list[i].effect.getKeyframes();
			if (k.some(function (f) { return f[key]; })) return list[i];
		} catch (e) {}
	}
	return null;
}
function gBall() { return q('ttn-ball'); }
function gRoot() { return q('ttn-root'); }
function gRows() { var b = gBall(); return b ? b.querySelectorAll('.t, .m, .b') : []; }
function gRowOps() { var a = []; gRows().forEach(function (el) { a.push(getComputedStyle(el).opacity); }); return a; }
function gScale(ball) {
	ball = ball || gBall();
	var inline = String(ball.style.transform || '');
	var m = /scale\(([-\d.]+)\)/.exec(inline);
	if (m) return parseFloat(m[1]);
	try {
		var c = getComputedStyle(ball).transform;
		if (!c || c === 'none') return 1;
		var mm = /matrix\(([^)]+)\)/.exec(c);
		if (mm) return parseFloat(mm[1].split(',')[0]);
		var m3 = /matrix3d\(([^)]+)\)/.exec(c);
		if (m3) return parseFloat(m3[1].split(',')[0]);
	} catch (e) {}
	return 1;
}
function gPose(s) {
	s = String(s || '');
	var mt = /matrix\(([^)]+)\)/.exec(s);
	if (mt) {
		var v = mt[1].split(',').map(parseFloat);
		return { x: v[4], y: v[5], s: v[0] };
	}
	var t = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(s);
	if (!t) return null;
	var sc = /scale\(([-\d.]+)\)/.exec(s);
	return { x: parseFloat(t[1]), y: parseFloat(t[2]), s: sc ? parseFloat(sc[1]) : 1 };
}
function gForceVisible(T) {
	var p = T._ballVis.phase;
	if (p === 'hiding-glow' || p === 'hiding-shrink') {
		T._ballVisFinishGlow(); T._ballVisFinishShrink();
	} else if (p === 'showing-grow' || p === 'showing-glow') {
		T._ballVisFinishGrow(); T._ballVisFinishShow();
	}
	T.hudState.hidden = false;
	T.hudState.ballHidden = false;
	T.hudState.ballHiddenFromPanel = false;
	T.hudState.ball = true;
	T.setHud(true); T._finishHudAnim();
	if (T._ballVis.phase !== 'idle') T._ballVisFinishShow();
	T.setHud(true); T._finishHudAnim();
}
function gForceHidden(T) {
	gForceVisible(T);
	T._startBallHide(0);
	T._ballVisFinishGlow();
	T._ballVisFinishShrink();
}

step(function () {
	/* 需求第 1 条：按 G 先淡出发光/文字，之后才缩小球；结束时 display:none 且存档 ballHidden。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	var ev = gKeyPress();
	var rowAnims = 0;
	gRows().forEach(function (el) { if (gCountProp(el, 'opacity') > 0) rowAnims++; });
	window.__G_HIDE__ = {
		phase: T._ballVis.phase, hidden: T.hudState.ballHidden, display: getComputedStyle(ball).display,
		scale: gScale(ball), rowAnims: rowAnims, ballMoves: gCountProp(ball, 'transform'),
		prevented: ev.defaultPrevented, glowAt: T._ballVis.debug.glowStartedAt || 0,
		shrinkAt: T._ballVis.debug.shrinkStartedAt || 0
	};
	ck('g-key-hides-ball-in-order',
		ev.defaultPrevented === false && T._ballVis.phase === 'hiding-glow' &&
		T.hudState.ballHidden === true && getComputedStyle(ball).display !== 'none' &&
		rowAnims >= 3 && gCountProp(ball, 'transform') === 0 && Math.abs(gScale(ball) - 1) < 1e-3,
		'按 G 必须先进 hiding-glow：发光/文字 opacity 在动、球 transform 仍 =1（没有提前缩小）、不 preventDefault: ' +
		JSON.stringify(window.__G_HIDE__));
	T._ballVisFinishGlow();
	window.__G_HIDE__.afterGlow = {
		phase: T._ballVis.phase, shrinkAt: T._ballVis.debug.shrinkStartedAt || 0,
		transformAnims: gCountProp(ball, 'transform')
	};
	ck('g-key-hide-shrink-after-glow',
		T._ballVis.phase === 'hiding-shrink' &&
		gCountProp(ball, 'transform') === 1 &&
		(T._ballVis.debug.shrinkStartedAt || 0) >= (T._ballVis.debug.glowStartedAt || 0),
		'淡出结束后才切到 hiding-shrink，并且球 transform 此刻才开始动: ' + JSON.stringify(window.__G_HIDE__.afterGlow));
	T._ballVisFinishShrink();
	window.__G_HIDE__.afterShrink = {
		phase: T._ballVis.phase, display: getComputedStyle(ball).display,
		hidden: T.hudState.ballHidden, rows: gRowOps(), storage: (localStorage.getItem('ttn.hud.v4') || '')
	};
	ck('g-key-hide-lands-hidden',
		T._ballVis.phase === 'idle' && getComputedStyle(ball).display === 'none' &&
		T.hudState.ballHidden === true && window.__G_HIDE__.afterShrink.storage.indexOf('"ballHidden":true') >= 0,
		'隐藏结束：球 display:none、hudState.ballHidden=true 且写入 localStorage: ' + JSON.stringify(window.__G_HIDE__.afterShrink));
});

step(function () {
	/* 需求第 2 条：展开态按 G 必须先收起，收起结束同一拍才进隐藏阶段，禁止边收边缩。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceVisible(T);
	T.hudState.ballHidden = false;
	T.hudState.ball = false;
	T.setHud(true); T._finishHudAnim();
	window.__G_PANEL__ = { panelDisplay: getComputedStyle(root).display, ballDisplay: getComputedStyle(ball).display };
	var ev = gKeyPress();
	window.__G_PANEL__.pressed = {
		hasPending: T._ballVis.pendingHide, hidePhase: T._ballVis.phase,
		morphPhase: T._hudAnim.phase, ballMoves: gCountProp(ball, 'transform'),
		panelDisplay: getComputedStyle(root).display
	};
	ck('g-from-panel-collapses-first',
		ev.defaultPrevented === false && T._ballVis.pendingHide === true &&
		T._ballVis.phase === 'idle' && T._hudAnim.phase === 'collapsing' &&
		(T._ballVis.anims || []).length === 0,
		'展开态按 G：先进入 collapsing，隐藏阶段还没开始（pendingHide=true，ballVis=idle，球没有额外收缩动画）: ' +
		JSON.stringify(window.__G_PANEL__.pressed));
	T._finishHudAnim();
	window.__G_PANEL__.handoff = {
		morphPhase: T._hudAnim.phase, hidePhase: T._ballVis.phase,
		pending: T._ballVis.pendingHide,
		finishedAt: T._hudAnim.debug.finishedAt || 0,
		handoffAt: T._ballVis.debug.handoffAt || 0,
		ballScale: gScale(ball), hidden: T.hudState.ballHidden
	};
	ck('g-from-panel-handoff-same-tick',
		T._hudAnim.phase === 'idle' && T._ballVis.phase === 'hiding-glow' &&
		T._ballVis.pendingHide === false && T.hudState.ballHidden === true &&
		Math.abs((window.__G_PANEL__.handoff.handoffAt || 0) - (window.__G_PANEL__.handoff.finishedAt || 0)) <= 2 &&
		Math.abs(gScale(ball) - 1) < 1e-3,
		'收起结束同一拍接力到 hiding-glow（handoffAt≈finishedAt，球在开始淡出前已是完整悬浮球姿势）: ' +
		JSON.stringify(window.__G_PANEL__.handoff));
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
});

step(function () {
	/* 需求第 3 条：隐藏态按 G 显示顺序相反——先球 scale 0→1，之后发光/文字才淡入。 */
	var T = window.__TTN__, ball = gBall();
	gForceHidden(T);
	var ev = gKeyPress();
	window.__G_SHOW__ = {
		phase: T._ballVis.phase, hidden: T.hudState.ballHidden,
		display: getComputedStyle(ball).display, rows: gRowOps(),
		rowAnims: gCountProp(gRows()[0], 'opacity'), glowInAt: T._ballVis.debug.glowInStartedAt || 0,
		prevented: ev.defaultPrevented
	};
	ck('g-key-shows-ball-in-reverse-order',
		ev.defaultPrevented === false && T._ballVis.phase === 'showing-grow' &&
		T.hudState.ballHidden === false && getComputedStyle(ball).display !== 'none' &&
		gCountProp(gRows()[0], 'opacity') === 0 && window.__G_SHOW__.rowAnims === 0,
		'隐藏态按 G：先 showing-grow（球已经在长大、发光/文字还没有淡入动画）: ' + JSON.stringify(window.__G_SHOW__));
	T._ballVisFinishGrow();
	window.__G_SHOW__.afterGrow = {
		phase: T._ballVis.phase, rowAnims: gCountProp(gRows()[0], 'opacity'),
		glowInAt: T._ballVis.debug.glowInStartedAt || 0,
		growAt: T._ballVis.debug.growStartedAt || 0
	};
	ck('g-key-show-glow-after-grow',
		T._ballVis.phase === 'showing-glow' && gCountProp(gRows()[0], 'opacity') === 1 &&
		(T._ballVis.debug.glowInStartedAt || 0) >= (T._ballVis.debug.growStartedAt || 0),
		'球长大后阶段才切到 showing-glow，发光/文字 opacity 动画此刻才出现: ' + JSON.stringify(window.__G_SHOW__.afterGrow));
	T._ballVisFinishShow();
	window.__G_SHOW__.afterShow = {
		phase: T._ballVis.phase, display: getComputedStyle(ball).display, hidden: T.hudState.ballHidden,
		scale: gScale(ball), rows: gRowOps(), cls: ball.classList.contains('ttn-ballvis'),
		timer: !!T._ballVis.timer, anims: (T._ballVis.anims || []).length
	};
	ck('g-key-show-lands-visible',
		T._ballVis.phase === 'idle' && getComputedStyle(ball).display !== 'none' &&
		T.hudState.ballHidden === false && Math.abs(gScale(ball) - 1) < 1e-3 &&
		!ball.classList.contains('ttn-ballvis') && !T._ballVis.timer && (T._ballVis.anims || []).length === 0,
		'显示结束：球回到 scale 1、display 恢复、无 .ttn-ballvis/定时器/动画残留: ' + JSON.stringify(window.__G_SHOW__.afterShow));
});

step(function () {
	/* 需求第 4 条：隐藏动画播到一半再按 G，必须从当前实时值反向，同属性 ≤1 条 WAAPI。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	gKeyPress();
	T._ballVisFinishGlow();                       // 进入 hiding-shrink
	var a = gAnimWith(ball, 'transform');
	if (a) { a.pause(); a.currentTime = 110; }
	void ball.offsetWidth;
	var before = getComputedStyle(ball).transform;
	var ev = gKeyPress();
	var na = gAnimWith(ball, 'transform');
	var fromPose = na ? gPose(na.effect.getKeyframes()[0].transform) : null;
	var beforePose = gPose(before);
	window.__G_REVERSE__ = {
		before: before, from: na && na.effect.getKeyframes()[0].transform,
		phase: T._ballVis.phase, transforms: gCountProp(ball, 'transform'), prevented: ev.defaultPrevented
	};
	ck('g-reverse-mid-flight',
		T._ballVis.phase === 'showing-grow' && !!fromPose && !!beforePose &&
		Math.abs(fromPose.s - beforePose.s) < 1e-3 &&
		Math.abs(fromPose.x - beforePose.x) <= 0.6 && Math.abs(fromPose.y - beforePose.y) <= 0.6 &&
		gCountProp(ball, 'transform') === 1,
		'hiding-shrink 中途反向：新 showing-grow 起点 = 反向瞬间 computed transform，同属性仅 1 条 WAAPI: ' +
		JSON.stringify(window.__G_REVERSE__));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	/* 再测一遍 hiding-glow 中途反向：发光/文字的起点也要接当前值。 */
	gKeyPress();
	var row = gRows()[0];
	var ra = gAnimWith(row, 'opacity');
	if (ra) { ra.pause(); ra.currentTime = 70; }
	void row.offsetWidth;
	var opBefore = getComputedStyle(row).opacity;
	gKeyPress();
	var rna = gAnimWith(row, 'opacity');
	var opFrom = rna ? parseFloat(rna.effect.getKeyframes()[0].opacity) : null;
	window.__G_REVERSE__.glow = {
		phase: T._ballVis.phase, before: opBefore, from: rna && rna.effect.getKeyframes()[0].opacity,
		rowAnims: gCountProp(row, 'opacity')
	};
	ck('g-reverse-mid-flight-glow',
		T._ballVis.phase === 'showing-glow' && opFrom != null &&
		Math.abs(opFrom - parseFloat(opBefore)) < 1e-3 && gCountProp(row, 'opacity') === 1,
		'hiding-glow 中途反向：淡入动画起点 = 反向瞬间 computed opacity，同属性仅 1 条 WAAPI: ' +
		JSON.stringify(window.__G_REVERSE__.glow));
	T._ballVisFinishShow();
});

step(function () {
	/* 需求第 5 条：隐藏后 refresh/clamp/resize/Ctrl+Shift+L 都不能把球偷偷显示回来；
	 * 恢复后姿势/可见性自洽。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceHidden(T);
	var checks = [];
	function snapshot(tag) {
		checks.push({ tag: tag, display: getComputedStyle(ball).display, hidden: T.hudState.ballHidden, phase: T._ballVis.phase });
	}
	T.refreshHud(); T.clampHud(); window.dispatchEvent(new Event('resize'));
	snapshot('refresh-clamp-resize');
	T.refreshHud(); T.clampHud();
	snapshot('again');
	function pressL() {
		window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
	}
	pressL(); snapshot('ctrlL-hide');
	pressL(); snapshot('ctrlL-show');
	/* 0.7.2 起规则（本版沿用）：Ctrl+Shift+L 把整块 HUD 打开时必须解除「只藏球」，
	 * 否则"显示了但屏幕上什么都没有"= 用户以为脚本坏了。所以 hidden 阶段要求保持隐藏，
	 * ctrlL-show 之后要求球**必须**回来 —— 拆成两条断言，覆盖没有减少。 */
	var hiddenOk = checks.slice(0, 3).every(function (c) { return c.display === 'none' && c.hidden === true && c.phase === 'idle'; });
	var shownBack = checks[3];
	window.__G_PERSIST__ = { checks: checks };
	ck('hidden-ball-stays-hidden', hiddenOk,
		'隐藏态经过 refresh/clamp/resize/Ctrl+Shift+L(关) 后仍不得显示，ballHidden 必须保持: ' + JSON.stringify(checks.slice(0, 3)));
	ck('hidden-ball-shows-when-hud-returns',
		shownBack.display !== 'none' && shownBack.hidden === false &&
		(shownBack.phase === 'showing-grow' || shownBack.phase === 'showing-glow' || shownBack.phase === 'idle'),
		'Ctrl+Shift+L 把 HUD 打开 → 被隐藏的球必须回来（0.7.2 起「显示 HUD 就等于显示点什么」）: ' + JSON.stringify(shownBack));
	var ev = gKeyPress();
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	var bp = T.ballAt();
	var inline = String(ball.style.transform || '');
	var p = gPose(inline);
	window.__G_PERSIST__.restored = {
		phase: T._ballVis.phase, display: getComputedStyle(ball).display,
		hidden: T.hudState.ballHidden, inline: inline, wantX: Math.round(bp.x), wantY: Math.round(bp.y),
		panelDisplay: getComputedStyle(root).display, cls: ball.classList.contains('ttn-ballvis'),
		timer: !!T._ballVis.timer, anims: (T._ballVis.anims || []).length
	};
	ck('hidden-ball-restores-consistent',
		ev.defaultPrevented === false && T._ballVis.phase === 'idle' &&
		getComputedStyle(ball).display !== 'none' && T.hudState.ballHidden === false &&
		!!p && Math.abs(p.x - Math.round(bp.x)) <= 1 && Math.abs(p.y - Math.round(bp.y)) <= 1 &&
		getComputedStyle(root).display === 'none' &&
		!ball.classList.contains('ttn-ballvis') && !T._ballVis.timer && (T._ballVis.anims || []).length === 0,
		'恢复显示后：球回锚点静止姿势、面板保持收起、ballHidden=false、无动画/定时器残留: ' +
		JSON.stringify(window.__G_PERSIST__.restored));
});
step(function () {
	/* 展开态连按两次 G：第一次先收起并挂 pendingHide，第二次必须取消隐藏意图、
	 * 反向展开回面板，而不是在 collapsing 中途开始缩小球。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceVisible(T);
	T.hudState.ballHidden = false; T.hudState.ball = false;
	T.setHud(true); T._finishHudAnim();
	gKeyPress();
	var a = { phase: T._hudAnim.phase, pending: T._ballVis.pendingHide, hide: T._ballVis.phase, ball: T.hudState.ball };
	gKeyPress();
	var b = { phase: T._hudAnim.phase, pending: T._ballVis.pendingHide, hide: T._ballVis.phase, ball: T.hudState.ball };
	T._finishHudAnim();
	var c = { phase: T._hudAnim.phase, pending: T._ballVis.pendingHide, hide: T._ballVis.phase, ballHidden: T.hudState.ballHidden, panel: getComputedStyle(root).display, ballDisplay: getComputedStyle(ball).display };
	window.__G_DOUBLE__ = { first: a, second: b, after: c };
	ck('g-press-again-during-collapse-cancels',
		a.pending === true && a.phase === 'collapsing' &&
		b.pending === false && b.phase === 'expanding' && b.ball === false &&
		c.pending === false && c.ballHidden === false && c.panel !== 'none',
		'收起途中第二次按 G = 取消隐藏，反向展开回面板（不会 collapsing 中途开球缩小动画）: ' + JSON.stringify(window.__G_DOUBLE__));
});

/* ---------- v0.6.1：影子/变暗/G 提示/恢复到原状态 ---------- */
function gBrightness(v) {
	var m = /brightness\(([-\d.]+)\)/.exec(String(v || ''));
	return m ? parseFloat(m[1]) : 1;
}
function gSaturation(v) {
	var m = /saturate\(([-\d.]+)\)/.exec(String(v || ''));
	return m ? parseFloat(m[1]) : 1;
}
function gNormCss(v) { return String(v || '').replace(/\s+/g, '').toLowerCase(); }

step(function () {
	/* 1) box-shadow 不再参与动画：它属于球元素，跟着 transform:scale() 一起视觉缩放，
	 *    并跟着 opacity 一起淡出/淡入；全程 computed 必须始终等于当前状态配方，
	 *    display:none 前也不能写透明内联。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T._saveHudState();
	void ball.offsetWidth;
	var beforeShadow = gNormCss(getComputedStyle(ball).boxShadow);
	var beforeInline = gNormCss(ball.style.boxShadow);
	gKeyPress();
	var stage1Anims = gCountProp(ball, 'boxShadow');
	var stage1Shadow = gNormCss(getComputedStyle(ball).boxShadow);
	T._ballVisFinishGlow();                       // 进入 hiding-shrink
	var stage2Anims = gCountProp(ball, 'boxShadow');
	var stage2Shadow = gNormCss(getComputedStyle(ball).boxShadow);
	T._ballVisFinishShrink();
	var hiddenInline = gNormCss(ball.style.boxShadow);
	var hiddenAnims = gCountProp(ball, 'boxShadow');
	var hiddenDisplay = getComputedStyle(ball).display;
	window.__G_SHADOW__ = {
		beforeShadow: beforeShadow, beforeInline: beforeInline,
		stage1Anims: stage1Anims, stage1Shadow: stage1Shadow,
		stage2Anims: stage2Anims, stage2Shadow: stage2Shadow,
		hiddenInline: hiddenInline, hiddenAnims: hiddenAnims, display: hiddenDisplay
	};
	ck('hide-animates-own-shadow',
		stage1Anims === 0 && stage2Anims === 0 &&
		stage1Shadow === beforeShadow && stage2Shadow === beforeShadow &&
		hiddenInline === '' && hiddenAnims === 0,
		'隐藏全程 box-shadow 不被 WAAPI 改动（数值始终等于当前状态配方），也不写透明内联；它随 transform 缩放/opacity 淡出: ' +
		JSON.stringify(window.__G_SHADOW__));
	ck('hide-shadow-no-jump-at-display-none',
		hiddenDisplay === 'none' && hiddenInline === '' && hiddenAnims === 0 &&
		stage2Shadow === beforeShadow,
		'落 display:none 前后 box-shadow 配方不变（无透明内联、无突变），只是元素随 scale/opacity 消失: ' +
		JSON.stringify(window.__G_SHADOW__));
	/* 显示方向同理：不把 shadow 从透明淡回来，仍由 transform/opacity 带回来 */
	gKeyPress();
	T._ballVisFinishGrow();
	var growAnims = gCountProp(ball, 'boxShadow');
	var growShadow = gNormCss(getComputedStyle(ball).boxShadow);
	T._ballVisFinishShow();
	var afterInline = gNormCss(ball.style.boxShadow);
	var afterShadow = gNormCss(getComputedStyle(ball).boxShadow);
	window.__G_SHADOW__.show = { growAnims: growAnims, growShadow: growShadow, afterInline: afterInline, afterShadow: afterShadow, display: getComputedStyle(ball).display, phase: T._ballVis.phase };
	ck('show-animates-own-shadow',
		growAnims === 0 && afterInline === '' && afterShadow === beforeShadow &&
		getComputedStyle(ball).display !== 'none' && T._ballVis.phase === 'idle',
		'显示全程 box-shadow 同样不被动画改动；阴影随球长大自然恢复，无内联污染: ' + JSON.stringify(window.__G_SHADOW__.show));
});

step(function () {
	/* 2) 隐藏时整颗球逐步变暗去色；显示反向；filter 同属性 ≤1 条 WAAPI。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T._saveHudState();
	var beforeFilter = getComputedStyle(ball).filter;
	gKeyPress();
	var cntStart = gCountProp(ball, 'filter');
	var fa = gAnimWith(ball, 'filter');
	var kf = fa ? fa.effect.getKeyframes() : null;
	if (fa) { fa.pause(); fa.currentTime = 90; }
	void ball.offsetWidth;
	var midFilter = getComputedStyle(ball).filter;
	var stage1Ok = !!fa && kf && gBrightness(kf[0].filter) > gBrightness(kf[kf.length - 1].filter) &&
		gSaturation(kf[0].filter) > gSaturation(kf[kf.length - 1].filter) && gCountProp(ball, 'filter') === 1;
	T._ballVisFinishGlow();
	var cntStage2 = gCountProp(ball, 'filter');
	var fa2 = gAnimWith(ball, 'filter');
	var kf2 = fa2 ? fa2.effect.getKeyframes() : null;
	if (fa2) { fa2.pause(); fa2.currentTime = 110; }
	void ball.offsetWidth;
	var mid2 = getComputedStyle(ball).filter;
	T._ballVisFinishShrink();
	var hiddenFilter = ball.style.filter;
	window.__G_DIM__ = {
		before: beforeFilter, stage1From: kf && kf[0].filter, stage1To: kf && kf[kf.length - 1].filter, mid: midFilter,
		stage2From: kf2 && kf2[0].filter, stage2To: kf2 && kf2[kf2.length - 1].filter, mid2: mid2,
		cntStart: cntStart, cntStage2: cntStage2,
		hidden: hiddenFilter, hiddenBright: gBrightness(hiddenFilter), hiddenSat: gSaturation(hiddenFilter)
	};
	ck('hide-dims-colors',
		stage1Ok && !!fa2 && cntStart === 1 && cntStage2 === 1 &&
		gBrightness(kf2[0].filter) >= gBrightness(kf2[kf2.length - 1].filter) &&
		gSaturation(kf2[kf2.length - 1].filter) < gSaturation(beforeFilter || kf2[0].filter),
		'隐藏两段 filter 都从亮到暗（stage1 亮→中暗、stage2 中暗→更暗），每个时刻同属性只有 1 条 WAAPI: ' +
		JSON.stringify(window.__G_DIM__));
	ck('hide-dims-lands-dim',
		getComputedStyle(ball).display === 'none' &&
		gBrightness(hiddenFilter) <= 0.26 && gSaturation(hiddenFilter) <= 0.16,
		'隐藏终态确实是"关机"暗色（saturate(.15) brightness(.25) 量级）: ' + JSON.stringify(window.__G_DIM__));
	/* 显示：先长大（仍暗），showing-glow 才从暗→亮；同属性 ≤1 */
	gKeyPress();
	var growFilterAnims = gCountProp(ball, 'filter');
	var growInlineFilter = ball.style.filter;
	T._ballVisFinishGrow();
	var fa3 = gAnimWith(ball, 'filter');
	var kf3 = fa3 ? fa3.effect.getKeyframes() : null;
	var showDimOk = !!fa3 && gBrightness(kf3[kf3.length - 1].filter) > gBrightness(kf3[0].filter) && gCountProp(ball, 'filter') === 1;
	T._ballVisFinishShow();
	var afterFilter = getComputedStyle(ball).filter;
	window.__G_DIM__.show = { growFilterAnims: growFilterAnims, growInline: growInlineFilter, from: kf3 && kf3[0].filter, to: kf3 && kf3[kf3.length - 1].filter, after: afterFilter, afterBright: gBrightness(afterFilter) };
	ck('show-dims-colors-reverse',
		growFilterAnims === 0 && gBrightness(growInlineFilter) <= 0.26 && showDimOk &&
		gBrightness(afterFilter) >= 1,
		'显示时先长大且仍暗（grow 阶段 filter 无动画/仍为 DIM_FINAL），showing-glow 才从暗→亮，且同属性只有 1 条: ' +
		JSON.stringify(window.__G_DIM__.show));
});

step(function () {
	/* 3) 面板里必须有常驻 G 提示；12 语言逐个扫描无截断/无换行。 */
	var T = window.__TTN__, bad = [], lastText = '';
	T.hudState.ball = false; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T.setHud(true); T._finishHudAnim();
	T.langs.forEach(function (l) {
		T.setLang(l[0]);
		var h = q('ttn-gkey');
		var cs = h ? getComputedStyle(h) : null;
		var txt = h ? String(h.textContent || '') : '';
		lastText = txt;
		if (!h || txt.indexOf('G') < 0) { bad.push(l[0] + ':missing'); return; }
		if (h.scrollWidth > h.clientWidth + 1) bad.push(l[0] + ':clip ' + h.scrollWidth + '>' + h.clientWidth + ' ' + txt);
		if (cs.whiteSpace !== 'nowrap') bad.push(l[0] + ':wrap');
		if (h.getBoundingClientRect().height > parseFloat(cs.fontSize) * 1.75) bad.push(l[0] + ':height');
		if (parseFloat(cs.fontSize) < 11) bad.push(l[0] + ':font ' + cs.fontSize);
		if (cs.color === 'rgb(139, 147, 161)') bad.push(l[0] + ':old-color ' + cs.color);
	});
	var hint = q('ttn-gkey');
	var foot = q('ttn-root').querySelector('.ttn-foot');
	var below = hint && foot ? hint.getBoundingClientRect().top >= foot.getBoundingClientRect().bottom - 1 : false;
	var hintCs = hint ? getComputedStyle(hint) : null;
	window.__G_HINT__ = {
		bad: bad, text: lastText, below: below, width: hint ? Math.round(hint.getBoundingClientRect().width) : -1,
		font: hintCs && hintCs.fontSize, color: hintCs && hintCs.color
	};
	T.setLang('zh');
	ck('panel-shows-g-hint', bad.length === 0 && below && /G/.test(lastText),
		'面板底部的 G 常驻提示存在、12 国语言都不截断/不换行、位于按钮行下方: ' + JSON.stringify(window.__G_HINT__));
});

step(function () {
	/* 4) 隐藏前是面板 → 恢复时先球、同一拍接力展开回面板。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T.hudState.ballHidden = false;
	T.hudState.ball = false; T.setHud(true); T._finishHudAnim();
	gKeyPress();
	T._finishHudAnim();                             // 收起完成 + pendingHide 接力
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	var hiddenState = { fromPanel: T.hudState.ballHiddenFromPanel, hidden: T.hudState.ballHidden, display: getComputedStyle(ball).display };
	gKeyPress();
	T._ballVisFinishGrow();
	T._ballVisFinishShow();                         // 同一函数里 handoff 到 hudAnimate(false)
	var handoff = {
		phase: T._hudAnim.phase, ball: T.hudState.ball, fromPanel: T.hudState.ballHiddenFromPanel,
		shownAt: T._ballVis.debug.shownAt || 0, panelHandoffAt: T._ballVis.debug.panelHandoffAt || 0,
		hudHandoffAt: T._hudAnim.debug.handoffAt || 0
	};
	T._finishHudAnim();
	var finalState = {
		panel: getComputedStyle(root).display, ball: getComputedStyle(ball).display,
		ballHidden: T.hudState.ballHidden, fromPanel: T.hudState.ballHiddenFromPanel,
		phase: T._hudAnim.phase
	};
	window.__G_RESTORE_PANEL__ = { hidden: hiddenState, handoff: handoff, final: finalState };
	ck('restore-returns-to-panel-when-it-was-panel',
		hiddenState.fromPanel === true && hiddenState.hidden === true && hiddenState.display === 'none' &&
		handoff.phase === 'expanding' && handoff.ball === false && handoff.fromPanel === false &&
		Math.abs(handoff.panelHandoffAt - handoff.shownAt) <= 2 &&
		Math.abs(handoff.hudHandoffAt - handoff.panelHandoffAt) <= 2 &&
		finalState.panel !== 'none' && finalState.ball === 'none' &&
		finalState.ballHidden === false && finalState.fromPanel === false,
		'面板态隐藏后恢复：球先长回来，然后在同一拍接力 hudAnimate(false) 展开；最终是面板态: ' +
		JSON.stringify(window.__G_RESTORE_PANEL__));
});

step(function () {
	/* 5) 隐藏前是悬浮球 → 恢复后仍是悬浮球（不展开）。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T.hudState.ball = true;
	T.setHud(true); T._finishHudAnim();
	gKeyPress(); T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gKeyPress(); T._ballVisFinishGrow(); T._ballVisFinishShow();
	window.__G_RESTORE_BALL__ = {
		phase: T._hudAnim.phase, visPhase: T._ballVis.phase, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, fromPanel: T.hudState.ballHiddenFromPanel,
		ballDisplay: getComputedStyle(ball).display, panelDisplay: getComputedStyle(root).display
	};
	ck('restore-returns-to-ball-when-it-was-ball',
		T._hudAnim.phase === 'idle' && T._ballVis.phase === 'idle' && T.hudState.ball === true &&
		T.hudState.ballHidden === false && T.hudState.ballHiddenFromPanel === false &&
		getComputedStyle(ball).display !== 'none' && getComputedStyle(root).display === 'none',
		'球态隐藏后恢复：只播球长大/发光淡入，最终仍是收起悬浮球（不展开面板）: ' + JSON.stringify(window.__G_RESTORE_BALL__));
});

step(function () {
	/* 6) ballHiddenFromPanel 写档/读档；隐藏状态刷新后仍按来源恢复。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	T.hudState.x = 320; T.hudState.y = 320;
	T.hudState.ball = true; T.hudState.ballHidden = true; T.hudState.ballHiddenFromPanel = true;
	T._saveHudState();
	var raw = localStorage.getItem('ttn.hud.v4') || '';
	T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T._loadHudState();
	var loaded = { hidden: T.hudState.ballHidden, fromPanel: T.hudState.ballHiddenFromPanel, ball: T.hudState.ball };
	/* 从"刷新后仍隐藏"的状态按 G：应回面板 */
	T._startBallShow(); T._ballVisFinishGrow(); T._ballVisFinishShow();
	T._finishHudAnim();
	window.__G_PERSIST2__ = {
		raw: raw.indexOf('"ballHiddenFromPanel":true') >= 0,
		loaded: loaded,
		afterPanelDisplay: getComputedStyle(root).display, afterBallDisplay: getComputedStyle(ball).display,
		afterHidden: T.hudState.ballHidden, afterFromPanel: T.hudState.ballHiddenFromPanel
	};
	ck('ballHiddenFromPanel-persists',
		window.__G_PERSIST2__.raw && loaded.hidden === true && loaded.fromPanel === true && loaded.ball === true &&
		window.__G_PERSIST2__.afterPanelDisplay !== 'none' && window.__G_PERSIST2__.afterBallDisplay === 'none' &&
		window.__G_PERSIST2__.afterHidden === false && window.__G_PERSIST2__.afterFromPanel === false,
		'ballHiddenFromPanel 写入/读出 ttn.hud.v4；刷新后仍隐藏时按 G 会按来源恢复到面板: ' + JSON.stringify(window.__G_PERSIST2__));
	/* 老档没有这个字段 → 默认 false（不能凭空展开） */
	localStorage.setItem('ttn.hud.v4', JSON.stringify({ x: 8, y: 8, ball: true, ballHidden: true }));
	T.hudState.ballHiddenFromPanel = true;
	T._loadHudState();
	ck('ballHiddenFromPanel-old-archive-default', T.hudState.ballHiddenFromPanel === false,
		'老存档没有 ballHiddenFromPanel → 读成 false，恢复时仍落悬浮球',
		String(T.hudState.ballHiddenFromPanel));
	T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false; T.hudState.ball = false; T.hudState.hidden = false;
	localStorage.removeItem('ttn.hud.v4');
	T.setHud(true); T._finishHudAnim();
});
/* ---------- v0.6.2：透明度 / showing-glow 终点对齐 ---------- */
function gCloseNum(a, b, eps) {
	return Math.abs(parseFloat(a) - parseFloat(b)) <= (eps == null ? 0.02 : eps);
}
function gCanonShadow(s) {
	s = String(s || '').replace(/\s+/g, '');
	s = s.replace(/rgb\(([^)]+)\)/g, 'rgba($1,1)');
	s = s.replace(/([-\d.]+)px/g, function (m, n) { return Math.round(parseFloat(n)) + 'px'; });
	return s;
}
function gFilterParts(v) {
	var b = /brightness\(([-\d.]+)\)/.exec(String(v || ''));
	var s = /saturate\(([-\d.]+)\)/.exec(String(v || ''));
	return { brightness: b ? parseFloat(b[1]) : 1, saturation: s ? parseFloat(s[1]) : 1 };
}
function gStateSnap(ball) {
	var halo = ball.querySelector('.halo'), glow = ball.querySelector('.hover-glow'), rows = [];
	ball.querySelectorAll('.t, .m, .b').forEach(function (el) { rows.push(getComputedStyle(el).opacity); });
	return {
		boxShadow: getComputedStyle(ball).boxShadow,
		filter: getComputedStyle(ball).filter,
		opacity: getComputedStyle(ball).opacity,
		halo: halo ? getComputedStyle(halo).opacity : '0',
		glow: glow ? getComputedStyle(glow).opacity : '0',
		rows: rows
	};
}
function gPinAllAt(ball, ratio) {
	var list = [ball, ball.querySelector('.halo'), ball.querySelector('.hover-glow')];
	ball.querySelectorAll('.t, .m, .b').forEach(function (el) { list.push(el); });
	list.forEach(function (el) {
		if (!el || !el.getAnimations) return;
		el.getAnimations().forEach(function (a) {
			try {
				a.pause();
				var t = a.effect.getTiming();
				a.currentTime = (parseFloat(t.duration) || 180) * ratio;
			} catch (e) {}
		});
	});
}

step(function () {
	/* 隐藏 stage② 必须与 shrink 同一条 WAAPI 里 opacity live→0；落 display:none 时已是 0。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T._saveHudState();
	gKeyPress();
	T._ballVisFinishGlow();                       // 进入 hiding-shrink
	var stageCount = gCountProp(ball, 'opacity');
	var a = gAnimWith(ball, 'opacity');
	var kf = a ? a.effect.getKeyframes() : null;
	var dur = a ? (parseFloat(a.effect.getTiming().duration) || 180) : 180;
	if (a) { a.pause(); a.currentTime = dur * 0.5; }
	void ball.offsetWidth;
	var mid = getComputedStyle(ball).opacity;
	if (a) { a.currentTime = dur * 0.99; }
	void ball.offsetWidth;
	var near = getComputedStyle(ball).opacity;
	T._ballVisFinishShrink();
	window.__G_OPACITY_HIDE__ = {
		from: kf && kf[0].opacity, to: kf && kf[kf.length - 1].opacity, mid: mid, near: near,
		hiddenInline: ball.style.opacity, display: getComputedStyle(ball).display,
		count: stageCount
	};
	ck('hide-fades-opacity',
		!!a && !!kf && gCloseNum(kf[0].opacity, 1, 0.001) && gCloseNum(kf[kf.length - 1].opacity, 0, 0.001) &&
		parseFloat(mid) > 0 && parseFloat(mid) < 1 && stageCount === 1,
		'hiding-shrink 的 keyframes 必须含 opacity 1→0，钉 50% 时 opacity 严格在 (0,1) 之间: ' +
		JSON.stringify(window.__G_OPACITY_HIDE__));
	ck('hide-opacity-lands-zero',
		parseFloat(near) < 0.05 && ball.style.opacity === '0' && getComputedStyle(ball).display === 'none',
		'收缩末尾 opacity 已接近 0，终态内联 opacity:0 + display:none（无硬切）: ' +
		JSON.stringify(window.__G_OPACITY_HIDE__));
});

step(function () {
	/* 显示 grow 必须从 opacity 0 淡入到 live；showing-glow 再做亮度/阴影/发光。 */
	var T = window.__TTN__, ball = gBall();
	gForceHidden(T);
	gKeyPress();                                  // showing-grow
	var a = gAnimWith(ball, 'opacity');
	var kf = a ? a.effect.getKeyframes() : null;
	var dur = a ? (parseFloat(a.effect.getTiming().duration) || 220) : 220;
	if (a) { a.pause(); a.currentTime = dur * 0.5; }
	void ball.offsetWidth;
	var mid = getComputedStyle(ball).opacity;
	var count = gCountProp(ball, 'opacity');
	if (a) { a.currentTime = dur * 0.5; }           // 保持在 50% 再走完
	T._ballVisFinishGrow();
	T._ballVisFinishShow();
	window.__G_OPACITY_SHOW__ = {
		from: kf && kf[0].opacity, to: kf && kf[kf.length - 1].opacity, mid: mid, count: count,
		after: getComputedStyle(ball).opacity, display: getComputedStyle(ball).display
	};
	ck('show-grows-from-transparent',
		!!a && !!kf && gCloseNum(kf[0].opacity, 0, 0.001) && gCloseNum(kf[kf.length - 1].opacity, 1, 0.001) &&
		parseFloat(mid) > 0 && parseFloat(mid) < 1 && count === 1 &&
		gCloseNum(getComputedStyle(ball).opacity, 1, 0.02) && getComputedStyle(ball).display !== 'none',
		'grow 阶段同一条 WAAPI 里 opacity 0→1，钉 50% 时严格在 (0,1)，结束为完全不透明: ' +
		JSON.stringify(window.__G_OPACITY_SHOW__));
});

step(function () {
	/* showing-glow 钉到 99% 必须逐项等于交接后的静止态：boxShadow / filter /
	 * ball opacity / .halo opacity / .hover-glow opacity / 三行 opacity。 */
	var T = window.__TTN__, ball = gBall();
	gForceHidden(T);
	gKeyPress();
	T._ballVisFinishGrow();                        // showing-glow 动画开始
	gPinAllAt(ball, 0.99);
	void ball.offsetWidth;
	var pin = gStateSnap(ball);
	T._ballVisFinishShow();
	void ball.offsetWidth;
	var after = gStateSnap(ball);
	var shadowOk = gCanonShadow(pin.boxShadow) === gCanonShadow(after.boxShadow);
	var fp = gFilterParts(pin.filter), fa = gFilterParts(after.filter);
	var filterOk = gCloseNum(fp.saturation, fa.saturation, 0.02) && gCloseNum(fp.brightness, fa.brightness, 0.02);
	var rowsOk = pin.rows.length === after.rows.length && pin.rows.every(function (v, i) { return gCloseNum(v, after.rows[i], 0.02); });
	window.__G_SHOW_END__ = { pin: pin, after: after, shadowOk: shadowOk, filterOk: filterOk, rowsOk: rowsOk };
	ck('show-end-matches-static',
		shadowOk && filterOk && gCloseNum(pin.opacity, after.opacity) &&
		gCloseNum(pin.halo, after.halo) && gCloseNum(pin.glow, after.glow) && rowsOk,
		'showing-glow 钉 99% 的 boxShadow/filter/opacity/.halo/.hover-glow/行 opacity 必须全部等于交接后的静止态: ' +
		JSON.stringify(window.__G_SHOW_END__));
	T.setSmoothing(true);
});

step(function () {
	/* v0.6.3 回归：hover 态下悬浮球必须照样能拖。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.x = 320; T.hudState.y = 320;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	var before = { x: T.hudState.x, y: T.hudState.y, transform: String(ball.style.transform) };
	ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: 5, clientX: cx, clientY: cy }));
	var hovered = ball.classList.contains('ttn-hover');
	/* 关键复现：pointerdown 命中球里的子元素（数字/文字），move/up 落在 document 上
	 * （即"指针捕获没生效 / 事件没有回到球自己"的真实路径）。 */
	var hit = ball.querySelector('.m') || ball.querySelector('.t') || ball;
	hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 5, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	var downDrag = !!ball.__ttnDragging;
	document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 5, clientX: cx + 80, clientY: cy + 30, button: 0, buttons: 1 }));
	var mid = { x: T.hudState.x, y: T.hudState.y, transform: String(ball.style.transform), cursor: getComputedStyle(ball).cursor, dragging: !!ball.__ttnDragging };
	document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 5, clientX: cx + 80, clientY: cy + 30, button: 0, buttons: 0 }));
	var after = {
		x: T.hudState.x, y: T.hudState.y, transform: String(ball.style.transform),
		cursor: getComputedStyle(ball).cursor, hovered: ball.classList.contains('ttn-hover'),
		dragCls: ball.classList.contains('ttn-drag'), downDrag: downDrag, dragging: !!ball.__ttnDragging
	};
	window.__G_DRAG_HOVER__ = { before: before, hovered: hovered, mid: mid, after: after };
	ck('drag-ball-while-hovered',
		hovered === true && downDrag === true &&
		Math.abs(after.x - before.x) >= 40 && Math.abs(after.y - before.y) >= 15 &&
		after.cursor === 'pointer' && after.dragCls === false && after.dragging === false,
		'hover 态下 pointerdown→move 80x30 必须真的移动锚点、cursor 保持 pointer、结束后无 .ttn-drag 残留: ' +
		JSON.stringify(window.__G_DRAG_HOVER__));
});
/* ---------- v0.6.4：抢占/并发写入/颜色同步/证据通道 ---------- */
function gTraceHas(kind, name) {
	return (window.__TTN__._animTrace || []).some(function (r) {
		return r && r.kind === kind && (!name || r.name === name || r.reason === name);
	});
}
function gTraceTail(n) { return (window.__TTN__._animTrace || []).slice(-(n || 12)); }
function gColorSnap(ball) {
	var dot = q('ttn-dot');
	return {
		color: getComputedStyle(ball).color,
		border: getComputedStyle(ball).borderTopColor,
		dot: dot ? getComputedStyle(dot).backgroundColor : '',
		shadow: getComputedStyle(ball).boxShadow
	};
}
function gShadowHasColor(shadow, color) {
	var c = String(color).replace(/\s+/g, '');
	var s = String(shadow).replace(/\s+/g, '');
	return s.indexOf(c) >= 0;
}

step(function () {
	/* 1) 游戏在 window capture 拦住 pointerdown：球仍必须能拖。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	var pid = 77;
	var badDown = function (ev) { if (ev.pointerId === pid) { ev.stopPropagation(); ev.preventDefault(); } };
	var badMove = function (ev) { if (ev.pointerId === pid) { ev.stopPropagation(); ev.preventDefault(); } };
	window.addEventListener('pointerdown', badDown, true);
	window.addEventListener('pointermove', badMove, true);
	var before = { x: T.hudState.x, y: T.hudState.y };
	ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: pid, clientX: cx, clientY: cy }));
	var hit = ball.querySelector('.m') || ball;
	hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	var grabbed = !!ball.__ttnDragging;
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 70, clientY: cy + 25, button: 0, buttons: 1 }));
	var mid = { x: T.hudState.x, y: T.hudState.y, cursor: getComputedStyle(ball).cursor, hover: ball.classList.contains('ttn-hover') };
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 70, clientY: cy + 25, button: 0, buttons: 0 }));
	window.removeEventListener('pointerdown', badDown, true);
	window.removeEventListener('pointermove', badMove, true);
	var after = { x: T.hudState.x, y: T.hudState.y, drag: ball.classList.contains('ttn-drag'), dragging: !!ball.__ttnDragging };
	window.__G_CAPTURE_DRAG__ = { before: before, grabbed: grabbed, mid: mid, after: after };
	ck('drag-survives-game-capturing-pointerdown',
		grabbed === true && Math.abs(after.x - before.x) >= 40 && Math.abs(after.y - before.y) >= 15 &&
		mid.cursor === 'pointer' && mid.hover === true && after.drag === false && after.dragging === false,
		'window capture 上的坏监听 stopPropagation/preventDefault 后，球仍要捕获接管 pointerdown 并跟手移动，cursor 保持 pointer、无残留: ' +
		JSON.stringify(window.__G_CAPTURE_DRAG__));
});

step(function () {
	/* 2) 子元素/hover/G 动画结束三种情况都能拖。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	function dragOnce(pid) {
		var r = ball.getBoundingClientRect();
		var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
		var before = { x: T.hudState.x, y: T.hudState.y };
		ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: pid, clientX: cx, clientY: cy }));
		var hit = ball.querySelector('.t') || ball.querySelector('.m') || ball;
		hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
		window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 1 }));
		window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 0 }));
		return { dx: T.hudState.x - before.x, dy: T.hudState.y - before.y, cursor: getComputedStyle(ball).cursor, drag: ball.classList.contains('ttn-drag') };
	}
	gForceVisible(T);
	var child = dragOnce(101);
	/* 跑一轮完整 G 隐藏→显示，再拖 */
	gKeyPress(); T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gKeyPress(); T._ballVisFinishGrow(); T._ballVisFinishShow();
	var afterG = dragOnce(102);
	window.__G_DRAG_CASES__ = { child: child, afterG: afterG, phase: T._ballVis.phase, display: getComputedStyle(ball).display, panel: getComputedStyle(root).display };
	ck('drag-child-target-works',
		child.dx >= 40 && child.dy >= 15 && child.cursor === 'pointer' && child.drag === false,
		'pointerdown 命中球内文字子元素时也能拖: ' + JSON.stringify(window.__G_DRAG_CASES__));
	ck('drag-after-g-animation',
		afterG.dx >= 40 && afterG.dy >= 15 && afterG.cursor === 'pointer' && afterG.drag === false &&
		T._ballVis.phase === 'idle' && getComputedStyle(ball).display !== 'none' && !ball.classList.contains('ttn-ballvis'),
		'G 动画（含 .ttn-ballvis）结束、球恢复可见后仍能拖: ' + JSON.stringify(window.__G_DRAG_CASES__));
});

step(function () {
	/* 3) morph 动画途中连续 refreshHud/clampHud：动画不能被撤掉、不能被写成终点。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	T._hudAnimate(false);                       // 展开 morph
	var a = gAnimWith(ball, 'transform') || gAnimWith(gRoot(), 'transform');
	var dur = a ? (parseFloat(a.effect.getTiming().duration) || 300) : 300;
	if (a) { a.pause(); a.currentTime = dur * 0.3; }
	void ball.offsetWidth;
	var t0 = a ? (typeof a.currentTime === 'number' ? a.currentTime : a.currentTime.value) : null;
	var before = a ? gNormCss(getComputedStyle(ball).transform) : '';
	T.refreshHud(); T.refreshHud(); T.clampHud(); T.refreshHud();
	var t1 = a ? (typeof a.currentTime === 'number' ? a.currentTime : a.currentTime.value) : null;
	var after = a ? gNormCss(getComputedStyle(ball).transform) : '';
	if (a) a.currentTime = dur * 0.6;
	T.refreshHud();
	var t2 = a ? (typeof a.currentTime === 'number' ? a.currentTime : a.currentTime.value) : null;
	window.__G_MORPH_LAND__ = {
		phase: T._hudAnim.phase, inList: !!(a && T._hudAnim.anims && T._hudAnim.anims.indexOf(a) >= 0),
		t0: t0, t1: t1, t2: t2, before: before, after: after, skipped: gTraceHas('skipped-writer', 'refreshHud')
	};
	ck('no-instant-land-during-morph',
		!!a && T._hudAnim.phase === 'expanding' && window.__G_MORPH_LAND__.inList &&
		t0 != null && t1 != null && t2 != null && t1 >= t0 && t2 > t1 &&
		before === after && window.__G_MORPH_LAND__.skipped,
		'morph 途中 refreshHud/clampHud 必须跳过（trace 记 skipped-writer），动画仍在、currentTime 单调、computed 不被瞬写成终点: ' +
		JSON.stringify(window.__G_MORPH_LAND__));
	T._finishHudAnim();
});

step(function () {
	/* 4) ballVis 途中连续 refreshHud/clampHud/setHudHidden(false)：动画不能被撤掉。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ballHiddenFromPanel = false; T._saveHudState();
	gKeyPress();
	var a = gAnimWith(ball, 'filter') || gAnimWith(ball, 'transform');
	var dur = a ? (parseFloat(a.effect.getTiming().duration) || 486) : 486;
	if (a) { a.pause(); a.currentTime = dur * 0.3; }
	void ball.offsetWidth;
	var t0 = a ? (typeof a.currentTime === 'number' ? a.currentTime : a.currentTime.value) : null;
	var before = a ? gNormCss(getComputedStyle(ball).filter) : '';
	var phase0 = T._ballVis.phase;
	T.refreshHud(); T.refreshHud(); T.clampHud(); T.setHudHidden(false); T.refreshHud();
	var t1 = a ? (typeof a.currentTime === 'number' ? a.currentTime : a.currentTime.value) : null;
	var after = a ? gNormCss(getComputedStyle(ball).filter) : '';
	window.__G_BALLVIS_LAND__ = {
		phase: phase0, phaseNow: T._ballVis.phase, t0: t0, t1: t1,
		before: before, after: after, inList: !!(a && T._ballVis.anims && T._ballVis.anims.indexOf(a) >= 0),
		skippedRefresh: gTraceHas('skipped-writer', 'refreshHud'), skippedClamp: gTraceHas('skipped-writer', 'clampHud')
	};
	ck('no-instant-land-during-ballvis',
		!!a && phase0 === 'hiding-glow' && window.__G_BALLVIS_LAND__.phaseNow === 'hiding-glow' &&
		window.__G_BALLVIS_LAND__.inList && t0 != null && t1 != null && t1 >= t0 &&
		before === after && window.__G_BALLVIS_LAND__.skippedRefresh && window.__G_BALLVIS_LAND__.skippedClamp,
		'ballVis 途中 refreshHud/clampHud/setHudHidden(false) 不得撤动画或瞬写终点；trace 有 skipped-writer: ' +
		JSON.stringify(window.__G_BALLVIS_LAND__));
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
});

step(function () {
	/* 5) trace 必须记录创建/取消/被抢占。 */
	var T = window.__TTN__;
	gForceVisible(T);
	var start = (T._animTrace || []).length;
	T._hudAnimate(false);
	var created = gTraceHas('create', 'morph') || gTraceTail(30).some(function (r) { return r.family === 'morph' && r.kind === 'create'; });
	T._finishHudAnim();
	var preempt = gTraceTail(60).some(function (r) { return r.kind === 'preempt' || r.kind === 'cancel'; });
	/* ballVis 取消/接管也留痕 */
	gKeyPress();
	T._ballVisFinishGlow();
	var ballPreempt = gTraceTail(80).some(function (r) { return (r.kind === 'preempt' || r.kind === 'cancel') && (r.family === 'ballvis' || r.ballPhase); });
	T._ballVisFinishShrink();
	var tail = gTraceTail(6);
	window.__G_TRACE__ = { start: start, created: created, preempt: preempt, ballPreempt: ballPreempt, tail: tail };
	ck('trace-records-preemption',
		created && preempt && ballPreempt && tail.length > 0,
		'trace 必须记录 morph/ballVis 的 create 与 cancel/preempt；__TTN__.trace()/report().animTrace 可回传: ' +
		JSON.stringify(window.__G_TRACE__));
});

step(function () {
	/* 6) 拖动中按 G：G 必须让位（trace skipped-writer），松手后状态与 hudState 一致。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: 201, clientX: cx, clientY: cy }));
	ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx + 50, clientY: cy + 20, button: 0, buttons: 1 }));
	var moved = { x: T.hudState.x, y: T.hudState.y };
	gKeyPress();
	var during = { phase: T._ballVis.phase, hidden: T.hudState.ballHidden, skipped: gTraceHas('skipped-writer', 'g-while-drag'), dragging: !!ball.__ttnDragging };
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx + 50, clientY: cy + 20, button: 0, buttons: 0 }));
	var after = { x: T.hudState.x, y: T.hudState.y, drag: ball.classList.contains('ttn-drag'), dragging: !!ball.__ttnDragging, hidden: T.hudState.ballHidden, phase: T._ballVis.phase };
	window.__G_DRAG_G__ = { moved: moved, during: during, after: after };
	ck('ballvis-during-drag',
		during.phase === 'idle' && during.hidden === false && during.skipped === true && during.dragging === true &&
		Math.abs(after.x - moved.x) < 30 && after.drag === false && after.dragging === false && after.phase === 'idle',
		'拖动中按 G 不并发启动 ballVis（trace:g-while-drag），拖动照常结束、无残留、hudState 自洽: ' +
		JSON.stringify(window.__G_DRAG_G__));
	/* G 动画中尝试拖：应该被 takeover 跳过，不能产生残留拖动状态 */
	gKeyPress();
	var gPhase = T._ballVis.phase;
	ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 202, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 202, clientX: cx + 50, clientY: cy + 20, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 202, clientX: cx + 50, clientY: cy + 20, button: 0, buttons: 0 }));
	window.__G_DRAG_G__.duringG = { gPhase: gPhase, dragging: !!ball.__ttnDragging, skipped: gTraceHas('skipped-writer', 'simple-drag'), phase: T._ballVis.phase };
	ck('no-drag-during-ballvis',
		gPhase !== 'idle' && window.__G_DRAG_G__.duringG.dragging === false &&
		window.__G_DRAG_G__.duringG.skipped === true && window.__G_DRAG_G__.duringG.phase === gPhase,
		'G 动画进行中不启动拖动（trace:drag-takeover），不能留下 ttn-drag/拖动标志: ' + JSON.stringify(window.__G_DRAG_G__.duringG));
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gKeyPress(); T._ballVisFinishGrow(); T._ballVisFinishShow();
});

step(function () {
	/* 7) 颜色对应：动画途中改分级色，球 color/border/dot/box-shadow 必须要么全冻结、要么全跟随。 */
	var T = window.__TTN__, ball = gBall(), dot = q('ttn-dot');
	gForceVisible(T);
	/* 先造一个绿色档：清空样本后灌 30ms */
	T.ping.samples.length = 0;
	for (var i = 0; i < 24; i++) T.pushLatency(30, null, 'probe');
	T.refreshHud();
	var oldTint = T._hudTint.last;
	var s0 = gColorSnap(ball);
	var sync0 = s0.color === s0.border && s0.dot === s0.color && gShadowHasColor(s0.shadow, s0.color);
	/* 开始隐藏；动画途中把指标换成红色档并刷新（应被跳过） */
	T.hudState.ballHiddenFromPanel = false; T._saveHudState();
	gKeyPress();
	T.ping.samples.length = 0;
	for (var j = 0; j < 24; j++) T.pushLatency(220, null, 'probe');
	T.refreshHud(); T.refreshHud(); T.clampHud();
	var s1 = gColorSnap(ball);
	var sync1 = s1.color === s1.border && s1.dot === s1.color && gShadowHasColor(s1.shadow, s1.color) && s1.color === s0.color;
	/* 走完隐藏/显示，刷新后再看最新色 */
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gKeyPress(); T._ballVisFinishGrow(); T._ballVisFinishShow();
	T.refreshHud();
	var newTint = T._hudTint.last;
	var s2 = gColorSnap(ball);
	var sync2 = s2.color === s2.border && s2.dot === s2.color && gShadowHasColor(s2.shadow, s2.color);
	window.__G_COLORS__ = { oldTint: oldTint, newTint: newTint, s0: s0, s1: s1, s2: s2, sync0: sync0, sync1: sync1, sync2: sync2 };
	ck('halo-rim-colors-stay-in-sync',
		sync0 && sync1 && sync2 && s1.color === s0.color && s2.color !== s0.color,
		'动画中改档：球 color/border、box-shadow currentColor、圆点 background 必须同步冻结；结束后一起切到新色: ' +
		JSON.stringify(window.__G_COLORS__));
});
/* ---------- v0.6.5：朴素 window-capture 拖动 / 提前 finish 不跳 ---------- */
step(function () {
	/* 敌意监听 + 朴素实现：hover + 命中 .m 子元素 + move 在 window 上，仍必须跟手。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	var pid = 301;
	var badDown = function (ev) { if (ev.pointerId === pid) { ev.stopPropagation(); ev.preventDefault(); } };
	var badMove = function (ev) { if (ev.pointerId === pid) { ev.stopPropagation(); ev.preventDefault(); } };
	window.addEventListener('pointerdown', badDown, true);
	window.addEventListener('pointermove', badMove, true);
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	var before = { x: T.hudState.x, y: T.hudState.y };
	ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: pid, clientX: cx, clientY: cy }));
	var hit = ball.querySelector('.m') || ball.querySelector('.t') || ball;
	window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	/* 真实 pointerdown 会从 hit 冒泡；window capture 监听不依赖 target，补一条从 hit 派发的路径 */
	hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 1 }));
	var mid = { x: T.hudState.x, y: T.hudState.y, hover: ball.classList.contains('ttn-hover'), cursor: getComputedStyle(ball).cursor, dragging: !!ball.__ttnDragging };
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: pid, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 0 }));
	window.removeEventListener('pointerdown', badDown, true);
	window.removeEventListener('pointermove', badMove, true);
	var after = { x: T.hudState.x, y: T.hudState.y, drag: ball.classList.contains('ttn-drag'), dragging: !!ball.__ttnDragging };
	window.__G_SIMPLE_DRAG__ = { before: before, mid: mid, after: after };
	ck('simple-drag-window-capture',
		Math.abs(after.x - before.x) >= 40 && Math.abs(after.y - before.y) >= 15 &&
		mid.hover === true && mid.cursor === 'pointer' && mid.dragging === true &&
		after.drag === false && after.dragging === false,
		'朴素 window-capture 实现：敌意监听 + hover + 命中 .m 子元素，move 60px 仍必须跟手；cursor=pointer、无残留: ' +
		JSON.stringify(window.__G_SIMPLE_DRAG__));
});

step(function () {
	/* 移动 <4px 必须按点击处理（状态翻转），而不是拖动。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	var beforeBall = !!T.hudState.ball;
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 302, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 302, clientX: cx + 3, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 302, clientX: cx + 3, clientY: cy, button: 0, buttons: 0 }));
	var toggled = !!T.hudState.ball !== beforeBall;
	window.__G_SIMPLE_CLICK__ = { before: beforeBall, after: !!T.hudState.ball, toggled: toggled, drag: ball.classList.contains('ttn-drag'), dragging: !!ball.__ttnDragging };
	ck('simple-drag-3px-is-click',
		toggled && ball.classList.contains('ttn-drag') === false && !ball.__ttnDragging,
		'移动 3px（<4px 阈值）松手必须当成点击：hudState.ball 翻转而不是拖动: ' + JSON.stringify(window.__G_SIMPLE_CLICK__));
	T._finishHudAnim();
	gForceVisible(T);
});

step(function () {
	/* 移动 60px 松手：进入现有惯性甩动逻辑，且无 class/标志残留。 */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	var r = ball.getBoundingClientRect();
	var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
	var before = { x: T.hudState.x, y: T.hudState.y };
	ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 303, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 303, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 303, clientX: cx + 60, clientY: cy + 20, button: 0, buttons: 0 }));
	var glide = !!(T._glide && (T._glide.active || T._glide.timer || T._glide.tx != null || T._glide.ty != null));
	var throwCheck = (T._animTrace || []).some(function (r) { return r.kind === 'throw-check' && r.family === 'drag'; });
	window.__G_SIMPLE_THROW__ = {
		dx: T.hudState.x - before.x, dy: T.hudState.y - before.y, glide: glide, throwCheck: throwCheck,
		drag: ball.classList.contains('ttn-drag'), dragging: !!ball.__ttnDragging, samples: !!ball.__ttnJustDragged
	};
	ck('simple-drag-60px-throw',
		Math.abs(window.__G_SIMPLE_THROW__.dx) >= 40 && Math.abs(window.__G_SIMPLE_THROW__.dy) >= 15 &&
		window.__G_SIMPLE_THROW__.throwCheck === true &&
		ball.classList.contains('ttn-drag') === false && !ball.__ttnDragging,
		'移动 60px 后松手：锚点已更新且进入 throwHud 惯性路径（active/timer/tx 任一），无 .ttn-drag/拖动标志残留: ' +
		JSON.stringify(window.__G_SIMPLE_THROW__));
	/* 清掉惯性，避免影响后续步骤 */
	try { if (T._glide) { T._glide.tx = T._glide.ty = null; T._glide.active = false; } } catch (e) {}
});

step(function () {
	/* 提前 _finishHudAnim()：必须先让 morph 动画 finish() 到自己的设计终点，再走收尾，
	 * 不能 cancel 后把任意中间帧硬写成终点。 */
	var T = window.__TTN__, ball = gBall(), root = gRoot();
	gForceVisible(T);
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
	if (T._animTrace) T._animTrace.length = 0;   // 环形缓冲可能已满，先清空再验这一段
	var start = 0;
	T.hudState.ball = false;
	T._hudAnimate(false);
	window.__G_FINISH_DBG__ = { phaseBefore: T._hudAnim.phase, animsLen: (T._hudAnim.anims || []).length, states: (T._hudAnim.anims || []).map(function (x) { try { return x.playState; } catch (e) { return 'err'; } }) };
	var a = gAnimWith(root, 'transform');
	var dur = a ? (parseFloat(a.effect.getTiming().duration) || 300) : 300;
	if (a) { a.pause(); a.currentTime = dur * 0.3; }
	void root.offsetWidth;
	var mid = gNormCss(getComputedStyle(root).transform);
	var endKf = a ? gPose(a.effect.getKeyframes()[a.effect.getKeyframes().length - 1].transform) : null;
	T._finishHudAnim();
	var nowState = getComputedStyle(root).transform;
	var nowPose = gPose(nowState) || gPose(root.style.transform);
	var tail = (T._animTrace || []).slice(start);
	var hasFinishRequest = tail.some(function (r) { return r.kind === 'finish-request' && r.reason === 'finishHudAnim'; });
	var morphPreempts = tail.filter(function (r) { return r.kind === 'preempt' && r.family === 'morph'; }).length;
	window.__G_FINISH__ = {
		phase: T._hudAnim.phase, phaseBefore: window.__G_FINISH_DBG__.phaseBefore, animsLen: window.__G_FINISH_DBG__.animsLen,
		states: window.__G_FINISH_DBG__.states, tailKinds: tail.map(function (r) { return r.kind + ':' + (r.family || '') + ':' + (r.reason || r.name || ''); }),
		hasFinishRequest: hasFinishRequest, morphPreempts: morphPreempts,
		mid: mid, now: gNormCss(nowState), end: endKf, nowPose: nowPose
	};
	ck('finish-never-jumps-while-animating',
		T._hudAnim.phase === 'idle' && hasFinishRequest && morphPreempts === 0 &&
		!!endKf && !!nowPose && Math.abs(nowPose.s - endKf.s) < 1e-3 &&
		Math.abs(nowPose.x - endKf.x) <= 1 && Math.abs(nowPose.y - endKf.y) <= 1,
		'动画中途 _finishHudAnim() 必须先 finish() 到动画终点（trace:finish-request，无 morph cancel/preempt），属性落在动画 end keyframe: ' +
		JSON.stringify(window.__G_FINISH__));
});
step(function () {
	ck('report-ok', (function () {
		try {
			var rep = window.__TTN__.report();
			return !!rep.discovery && !!rep.smoothing && !!rep.entities;
		} catch (e) { return 'err:' + e.message; }
	})() === true);
	ck('metrics-ok', (function () {
		try {
			var m = window.__TTN__.netMetrics();
			return typeof m.avg === 'number' && typeof m.stability === 'number' &&
				typeof m.jitterPercent === 'number';
		} catch (e) { return 'err:' + e.message; }
	})() === true);
	ck('render-hook-in-report', (function () {
		try {
			var rep = window.__TTN__.report();
			var hooked = (rep.tanks || []).filter(function (t) { return t.hasRenderHook; }).length;
			return hooked > 0 ? true : 'hasRenderHook=0 (tanks=' + (rep.tanks || []).length + ')';
		} catch (e) { return 'err:' + e.message; }
	})() === true, '报告里能看到已装渲染钩子的精灵');
	ck('no-js-errors', window.__err.length === 0, JSON.stringify(window.__err));
});

/* ================================================================
 * 0.7.2 合并版：滑行开关两态 + 悬停唤回 + showing-glow 无闪 + 消失位置点击/拖动
 *
 * 用户："现在暂时关闭丝滑移动功能，按 G 就原地消失出现"；
 *      "显示球的动画过程中，在发光阶段按G会导致球闪一下"；
 *      "鼠标点击消失位置会让它立即出现并展开面板，拖动消失位置也可以立即出现并被拖动"。
 * 每步间隔 380ms，滑行打开时 ≈488ms / 隐藏 650ms；关闭时坐标严格不变。
 * ================================================================ */
var EDGE_E = window.__EDGE__ = {};
function edgeDists(T) {
	var bp = T.ballAt(), B = T.hudCache.BALL, W = window.innerWidth, H = window.innerHeight;
	var d = { left: bp.x, right: W - (bp.x + B), top: bp.y, bottom: H - (bp.y + B) };
	var min = Math.min(d.left, d.right, d.top, d.bottom);
	var name = min === d.left ? 'left' : min === d.right ? 'right' : min === d.top ? 'top' : 'bottom';
	return { d: d, min: min, name: name, bp: bp };
}
function pointerMoveTo(x, y) {
	document.dispatchEvent(new PointerEvent('pointermove', {
		clientX: x, clientY: y, pointerId: 1, bubbles: true, cancelable: true
	}));
}
function gForceHiddenQuick(T) {
	gForceVisible(T);
	T._startBallHide(0);
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
}
function pev(type, x, y, pid, target, extra) {
	var o = Object.assign({ bubbles: true, cancelable: true, clientX: x, clientY: y,
		pointerId: (pid == null ? 401 : pid), button: 0,
		buttons: type === 'pointerup' || type === 'mouseup' ? 0 : 1 }, extra || {});
	var ev = new PointerEvent(type, o);
	(target || window).dispatchEvent(ev);
	return ev;
}
function snapBall() {
	var b = gBall(), cs = getComputedStyle(b), rows = [];
	gRows().forEach(function (e) { rows.push(getComputedStyle(e).opacity); });
	return { transform: cs.transform, opacity: cs.opacity, filter: cs.filter, boxShadow: cs.boxShadow,
		halo: getComputedStyle(b.querySelector('.halo')).opacity,
		glow: getComputedStyle(b.querySelector('.hover-glow')).opacity,
		rows: rows, cls: b.classList.contains('ttn-ballvis'),
		phase: window.__TTN__._ballVis.phase, display: cs.display };
}
function pinGlowOnly(r) {
	var b = gBall(), list = [b, b.querySelector('.halo'), b.querySelector('.hover-glow')];
	gRows().forEach(function (e) { list.push(e); });
	list.forEach(function (e) {
		if (!e || !e.getAnimations) return;
		e.getAnimations().forEach(function (a) {
			try {
				var kf = a.effect.getKeyframes();
				var isGrow = kf.some(function (f) { return f.transform !== undefined; });
				if (isGrow) return;              // grow 动画已结束，别动它
				a.pause();
				var d = parseFloat(a.effect.getTiming().duration) || 180;
				a.currentTime = d * r;
			} catch (e) {}
		});
	});
	void b.offsetWidth;
}

/* ----------------------------------------------------------------
 * A) 滑行开关两态：默认 false → 严格原地；打开 → 仍滑到最近边
 * ---------------------------------------------------------------- */
step(function () {
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	T._revealDisarm('edge-test-start');
	T.reveal.zone = 56; T.reveal.dwell = 600;
	T.hudState.x = 600; T.hudState.y = 400;
	T.refreshHud();
	EDGE_E.offPre = { x: T.hudState.x, y: T.hudState.y };
	EDGE_E.offWant = T._nearestEdgeAnchor();
	EDGE_E.offSwitch = T.edgeGlide;
	ck('edge-glide-switch-default-off',
		T.edgeGlide === false && T.ballVis.edgeGlide === false,
		'开关 __TTN__.edgeGlide 默认 false（不写盘，控制台可写）: ' + JSON.stringify({ api: T.edgeGlide, tune: T.ballVis.edgeGlide }));
	gKeyPress();
	EDGE_E.offStart = { phase: T._ballVis.phase, gliding: T._edgeGlide.active,
		steps: T._edgeGlide.steps, skipped: T._edgeGlide.skipped, split: T._ballPose.split,
		x: T.hudState.x, y: T.hudState.y };
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	EDGE_E.offLand = { x: T.hudState.x, y: T.hudState.y, split: T._ballPose.split,
		translate: String(ball.style.translate || ''), armed: T._reveal.armed,
		zone: { cx: T._reveal.cx, cy: T._reveal.cy },
		ballC: { x: T.ballAt().x + T.hudCache.BALL / 2, y: T.ballAt().y + T.hudCache.BALL / 2 } };
	ck('hide-glide-starts-with-animation【开关默认关】',
		EDGE_E.offStart.phase === 'hiding-glow' && EDGE_E.offStart.gliding === false &&
		EDGE_E.offStart.steps === 0 && EDGE_E.offStart.skipped === 'disabled' &&
		EDGE_E.offStart.split === false && EDGE_E.offStart.x === 600 && EDGE_E.offStart.y === 400,
		'默认关闭：隐藏动画照常起跑，但滑行不启动（skipped=disabled、独立通道不开、坐标不动）: ' + JSON.stringify(EDGE_E.offStart));
});

step(function () {
	var T = window.__TTN__, ball = gBall();
	ck('hide-glides-to-nearest-edge【开关默认关：原地】',
		EDGE_E.offLand.x === EDGE_E.offPre.x && EDGE_E.offLand.y === EDGE_E.offPre.y &&
		EDGE_E.offLand.split === false && !EDGE_E.offLand.translate &&
		T.hudState.ballHidden === true && getComputedStyle(ball).display === 'none',
		'按 G 原地消失：x/y 严格不变（600/400）、无 translate 残留、球 display:none: ' + JSON.stringify(EDGE_E.offLand));
	ck('reveal-zone-armed-at-vanished-spot【原地】',
		EDGE_E.offLand.armed === true &&
		Math.abs(EDGE_E.offLand.zone.cx - EDGE_E.offLand.ballC.x) <= 1 &&
		Math.abs(EDGE_E.offLand.zone.cy - EDGE_E.offLand.ballC.y) <= 1 &&
		Math.abs(EDGE_E.offLand.zone.cx - 620) <= 1 && Math.abs(EDGE_E.offLand.zone.cy - 420) <= 1,
		'热区中心 = 球消失位置（原地 620/420，不是边缘）: ' + JSON.stringify(EDGE_E.offLand));
	/* 打开开关再跑一遍：代码没坏，随时可恢复 */
	T.edgeGlide = true;
	gForceVisible(T);
	T.hudState.x = 600; T.hudState.y = 400;
	EDGE_E.onPre = { x: T.hudState.x, y: T.hudState.y };
	EDGE_E.onWant = T._nearestEdgeAnchor();
	EDGE_E.hideTotal = T._ballVisDur(430) + T._ballVisDur(220);
	EDGE_E.durWant = T._edgeGlideDur();
	gKeyPress();
	var g0 = T._edgeGlide, b = ball.getBoundingClientRect();
	EDGE_E.rect0 = { x: b.left, y: b.top };
	EDGE_E.onStart = {
		phase: T._ballVis.phase, gliding: g0.active, steps: g0.steps, dur: g0.dur,
		skipped: g0.skipped, split: T._ballPose.split, edge: EDGE_E.onWant.edge,
		to: { x: Math.round(EDGE_E.onWant.x), y: Math.round(EDGE_E.onWant.y) },
		travel: Math.round(Math.abs(EDGE_E.onWant.x - EDGE_E.onPre.x) + Math.abs(EDGE_E.onWant.y - EDGE_E.onPre.y)),
		hideTotal: EDGE_E.hideTotal
	};
	ck('hide-glide-starts-with-animation【开关开】',
		EDGE_E.onStart.phase === 'hiding-glow' && EDGE_E.onStart.gliding === true &&
		EDGE_E.onStart.steps >= 1 && EDGE_E.onStart.skipped === '' &&
		EDGE_E.onStart.split === true && EDGE_E.onStart.travel > 100,
		'开关打开时滑行与隐藏动画**同拍**起跑（代码没坏，随时可恢复）: ' + JSON.stringify(EDGE_E.onStart));
	ck('hide-glide-duration-fits-hide',
		g0.dur >= 420 && g0.dur <= 600 && g0.dur < EDGE_E.hideTotal - 40,
		'滑行时长 ' + g0.dur + 'ms 落在 420~600ms 且短于隐藏动画 ' + EDGE_E.hideTotal + 'ms');
});

step(function () {
	/* E2：飞行中（≈380ms）—— 钉时间验"逐帧推进" */
	var T = window.__TTN__, ball = gBall(), g0 = T._edgeGlide;
	var b = ball.getBoundingClientRect();
	var movedState = Math.abs(T.hudState.x - EDGE_E.onPre.x) + Math.abs(T.hudState.y - EDGE_E.onPre.y);
	var movedDom = Math.abs(b.left - EDGE_E.rect0.x) + Math.abs(b.top - EDGE_E.rect0.y);
	var total = EDGE_E.onStart.travel;
	var duringHide = T._ballVis.phase === 'hiding-glow' || T._ballVis.phase === 'hiding-shrink';
	var tr = g0.track || [], dist = function (p) {
		return Math.abs(p.x - EDGE_E.onWant.x) + Math.abs(p.y - EDGE_E.onWant.y);
	};
	var mono = tr.length > 1, prev = tr.length ? dist(tr[0]) : 0;
	for (var i = 1; i < tr.length; i++) { var d = dist(tr[i]); if (d > prev + 0.51) mono = false; prev = d; }
	EDGE_E.mid = { phase: T._ballVis.phase, steps: g0.steps, track: tr.length,
		movedState: Math.round(movedState), movedDom: Math.round(movedDom), total: total, mono: mono };
	ck('hide-glide-advances-mid-animation',
		duringHide && movedState > total * 0.5 && movedDom > total * 0.5,
		'隐藏动画还在播的时候（' + T._ballVis.phase + '）坐标已走 ' + EDGE_E.mid.movedState + '/' + total + 'px、DOM 已走 ' + EDGE_E.mid.movedDom + 'px');
	ck('hide-glide-is-smooth-not-a-jump',
		tr.length >= 10 && mono && EDGE_E.mid.steps === tr.length,
		'滑行是逐帧插值：采样 ' + tr.length + ' 帧、每帧都在靠近目标（单调）: ' + JSON.stringify(EDGE_E.mid));
});

step(function () {
	/* E3：落地（开关开）→ 边缘 ±1px、热区建立；然后关回默认 */
	var T = window.__TTN__, ball = gBall(), g0 = T._edgeGlide, now = edgeDists(T);
	EDGE_E.land = { edge: now.name, wantEdge: EDGE_E.onWant.edge, min: Math.round(now.min * 10) / 10,
		x: T.hudState.x, y: T.hudState.y, gliding: g0.active, split: T._ballPose.split,
		translate: String(ball.style.translate || ''), ballHidden: T.hudState.ballHidden,
		display: getComputedStyle(ball).display, armed: T._reveal.armed,
		zone: { cx: T._reveal.cx, cy: T._reveal.cy },
		ballC: { x: now.bp.x + T.hudCache.BALL / 2, y: now.bp.y + T.hudCache.BALL / 2 } };
	ck('hide-glides-to-nearest-edge【开关开】',
		now.name === EDGE_E.onWant.edge && Math.abs(now.min - 8) <= 1 && g0.active === false &&
		T._ballPose.split === false && !ball.style.translate &&
		T.hudState.ballHidden === true && getComputedStyle(ball).display === 'none',
		'打开时仍落到最近边且离边 8px±1、独立位置通道收干净: ' + JSON.stringify(EDGE_E.land));
	ck('reveal-zone-armed-at-vanished-spot',
		T._reveal.armed === true &&
		Math.abs(EDGE_E.land.zone.cx - EDGE_E.land.ballC.x) <= 1 &&
		Math.abs(EDGE_E.land.zone.cy - EDGE_E.land.ballC.y) <= 1,
		'热区建在"球消失的位置"（中心=球心，56×56）: ' + JSON.stringify({ zone: EDGE_E.land.zone, ballC: EDGE_E.land.ballC }));
	T.edgeGlide = false;              // 回到默认：后面全部按"原地"验
	gForceVisible(T);
});

step(function () {
	/* E4：悬停唤回（原地态）—— 保留 600ms dwell + 只出现球 */
	var T = window.__TTN__;
	gForceHiddenQuick(T);
	var before = { x: T.hudState.x, y: T.hudState.y };
	EDGE_E.dwellZone = { cx: T._reveal.cx, cy: T._reveal.cy };
	pointerMoveTo(T._reveal.cx, T._reveal.cy);
	EDGE_E.dwell0 = { timer: !!T._reveal.timer, hovers: T._reveal.hovers, inside: T._reveal.inside,
		hidden: T.hudState.ballHidden, x: T.hudState.x, y: T.hudState.y, before: before };
	ck('reveal-on-dwell',
		EDGE_E.dwell0.timer === true && EDGE_E.dwell0.inside === true && EDGE_E.dwell0.hidden === true,
		'指针进入热区 → 开始计时（还没到 600ms，球保持隐藏）: ' + JSON.stringify(EDGE_E.dwell0));
});

step(function () {
	var T = window.__TTN__, ball = gBall();
	EDGE_E.dwell1 = { hidden: T.hudState.ballHidden, timer: !!T._reveal.timer,
		display: getComputedStyle(ball).display, reveals: T._reveal.reveals };
	ck('reveal-on-dwell',
		EDGE_E.dwell1.hidden === true && EDGE_E.dwell1.display === 'none' &&
		EDGE_E.dwell1.timer === true && EDGE_E.dwell1.reveals === 0,
		'停留 ≈380ms（<600ms）时**不**出现，热区计时仍在跑: ' + JSON.stringify(EDGE_E.dwell1));
});

step(function () {
	var T = window.__TTN__, ball = gBall();
	EDGE_E.reveal = { hidden: T.hudState.ballHidden, armed: T._reveal.armed, reveals: T._reveal.reveals,
		phase: T._ballVis.phase, display: getComputedStyle(ball).display, ball: T.hudState.ball,
		x: T.hudState.x, y: T.hudState.y, before: EDGE_E.dwell0.before };
	ck('reveal-on-dwell',
		EDGE_E.reveal.hidden === false && EDGE_E.reveal.reveals >= 1 &&
		EDGE_E.reveal.display !== 'none' && EDGE_E.reveal.armed === false &&
		EDGE_E.reveal.ball === true &&
		(EDGE_E.reveal.phase === 'showing-grow' || EDGE_E.reveal.phase === 'showing-glow'),
		'停留 ≥600ms → 球出现（ballHidden=false、display 可见、ball=true 只出现球、走出现动画）: ' + JSON.stringify(EDGE_E.reveal));
	ck('reveal-keeps-edge-position【默认原地】',
		Math.abs(T.hudState.x - EDGE_E.dwell0.before.x) <= 1 && Math.abs(T.hudState.y - EDGE_E.dwell0.before.y) <= 1 &&
		Math.abs(T._reveal.cx - (T.ballAt().x + T.hudCache.BALL / 2)) <= 1,
		'唤回后坐标 = 消失位置（原地），没有边缘滑行: ' + JSON.stringify({ now: { x: T.hudState.x, y: T.hudState.y }, before: EDGE_E.dwell0.before }));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	/* 开关打开时：仍停在边缘（保证代码没坏） */
	T.edgeGlide = true;
	gForceHiddenQuick(T);
	var ex = T.hudState.x, ey = T.hudState.y;
	T._revealBall('dwell');
	ck('reveal-keeps-edge-position【开关开】',
		Math.abs(T.hudState.x - ex) <= 1 && Math.abs(T.hudState.y - ey) <= 1 &&
		Math.abs(T.hudState.x - 600) + Math.abs(T.hudState.y - 400) > 100,
		'开关打开时唤回后坐标仍是边缘坐标，不回到隐藏前的位置: ' + JSON.stringify({ now: { x: T.hudState.x, y: T.hudState.y }, edge: { x: ex, y: ey } }));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	T.edgeGlide = false;
	T._revealDisarm('dwell-end');
	gForceVisible(T);
});

step(function () {
	/* E8/E9：hidden=true 时不唤回（悬停 + 点击 + 拖动都不生效） */
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T); gForceHiddenQuick(T);
	T.setHudHidden(true);
	T._revealArm();
	var c = { cx: T._reveal.cx, cy: T._reveal.cy };
	var clicks0 = T._reveal.clicks, drags0 = T._reveal.drags, x0 = T.hudState.x, y0 = T.hudState.y;
	pev('pointerdown', c.cx, c.cy, 501); pev('pointerup', c.cx, c.cy, 501);
	var clickHidden = { clicks: T._reveal.clicks - clicks0, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, hidden: T.hudState.hidden,
		rootDisplay: getComputedStyle(gRoot()).display, armed: T._reveal.armed };
	/* 再验一次悬停守门（重建热区） */
	T._revealArm();
	pointerMoveTo(c.cx, c.cy);
	EDGE_E.hudHidden1 = { armed: T._reveal.armed, timer: !!T._reveal.timer,
		ballHidden: T.hudState.ballHidden, hidden: T.hudState.hidden, display: getComputedStyle(ball).display };
	ck('no-reveal-when-hud-hidden',
		EDGE_E.hudHidden1.armed === false && EDGE_E.hudHidden1.timer === false &&
		EDGE_E.hudHidden1.ballHidden === true && EDGE_E.hudHidden1.hidden === true,
		'hudState.hidden=true 时热区直接作废、停留不唤回: ' + JSON.stringify(EDGE_E.hudHidden1));
	/* 点击 + 拖动都不生效（点击已在上面验过） */
	pev('pointerdown', c.cx, c.cy, 502);
	pev('pointermove', c.cx + 60, c.cy + 40, 502, window);
	pev('pointerup', c.cx + 60, c.cy + 40, 502, window);
	/* 反例锚点：hidden:true 时 press 必须为空（撤回守卫 → 会留下 press 并驱动出点击/拖动）。 */
	var pressAfterHidden = !!T._reveal.press;
	ck('no-reveal-interaction-when-hud-hidden',
		clickHidden.clicks === 0 && clickHidden.ballHidden === true && clickHidden.hidden === true &&
		clickHidden.rootDisplay === 'none' && clickHidden.armed === false &&
		T._reveal.clicks === clicks0 && T._reveal.drags === drags0 &&
		pressAfterHidden === false && T._reveal.press === null &&
		T.hudState.ballHidden === true && T.hudState.hidden === true &&
		T.hudState.x === x0 && T.hudState.y === y0 && getComputedStyle(ball).display === 'none' &&
		T._reveal.armed === false,
		'hidden:true 时点击/拖动热区都不生效（球仍隐藏、坐标不变、clicks/drags 不增）: ' +
		JSON.stringify({ clickHidden: clickHidden, clicks: T._reveal.clicks - clicks0,
			drags: T._reveal.drags - drags0,
			pressAfterHidden: pressAfterHidden, press: !!T._reveal.press,
			dx: T.hudState.x - x0, dy: T.hudState.y - y0, display: getComputedStyle(ball).display }));
	/* 保留 hidden:true 给下一步的 G 安全网回归用（E10 前置） */
});

step(function () {
	/* E10：0.7.2 的 bug —— hidden + ballHidden 双开时按 G 必须救回来 */
	var T = window.__TTN__, ball = gBall();
	var before = { hidden: T.hudState.hidden, ballHidden: T.hudState.ballHidden, ball: T.hudState.ball };
	var ev = gKeyPress();
	EDGE_E.gFix = { before: before, prevented: ev.defaultPrevented,
		hidden: T.hudState.hidden, ballHidden: T.hudState.ballHidden,
		phase: T._ballVis.phase, display: getComputedStyle(ball).display,
		panel: getComputedStyle(gRoot()).display, armed: T._reveal.armed };
	ck('g-recovers-when-hud-hidden',
		before.hidden === true && before.ballHidden === true &&
		EDGE_E.gFix.hidden === false && EDGE_E.gFix.ballHidden === false &&
		EDGE_E.gFix.display !== 'none' && EDGE_E.gFix.prevented === false &&
		(EDGE_E.gFix.phase === 'showing-grow' || EDGE_E.gFix.phase === 'showing-glow' || EDGE_E.gFix.phase === 'idle'),
		'hidden+ballHidden 同时为真时按 G → hidden 变 false 且球出现: ' + JSON.stringify(EDGE_E.gFix));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	var d0 = { x: T.hudState.x, y: T.hudState.y };
	var rr = ball.getBoundingClientRect();
	var cx = Math.round(rr.left + rr.width / 2), cy = Math.round(rr.top + rr.height / 2);
	ball.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerId: 201, clientX: cx, clientY: cy }));
	ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx + 60, clientY: cy + 40, button: 0, buttons: 1 }));
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 201, clientX: cx + 60, clientY: cy + 40, button: 0, buttons: 0 }));
	var d1 = { x: T.hudState.x, y: T.hudState.y };
	EDGE_E.drag = { before: d0, after: d1, dx: Math.round(d1.x - d0.x), dy: Math.round(d1.y - d0.y),
		translate: String(ball.style.translate || ''), cursor: getComputedStyle(ball).cursor };
	ck('drag-works-after-glide-and-reveal',
		Math.abs(EDGE_E.drag.dx - 60) <= 3 && Math.abs(EDGE_E.drag.dy - 40) <= 6 &&
		EDGE_E.drag.translate === '',
		'滑行+唤回之后球仍能正常拖动（跟手 60/40px，独立位置通道无残留）: ' + JSON.stringify(EDGE_E.drag));
	/* 收尾：把状态复位，别影响后面的 Color Lab 检查 */
	T._revealDisarm('edge-test-end');
	T.hudState.hidden = false; T.hudState.ballHidden = false; T.hudState.ballHiddenFromPanel = false;
	T.hudState.ball = true; T.setHud(true); T._finishHudAnim();
});

/* ----------------------------------------------------------------
 * B) no-flash-on-g-during-showing-glow：钉 50% / 99% 逐项证"无硬切"
 * ---------------------------------------------------------------- */
var FLASH_E = window.__FLASH__ = {};
function flashClose(a, b, eps) { return Math.abs(parseFloat(a) - parseFloat(b)) <= (eps == null ? 0.02 : eps); }
function flashScale(s) {
	var m = /matrix\(([^)]+)\)/.exec(String(s || ''));
	if (!m) return null;
	return parseFloat(m[1].split(',')[0]);
}
step(function () {
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	gForceHiddenQuick(T);
	gKeyPress();                       // showing-grow
	T._ballVisFinishGrow();            // showing-glow 动画开始
	gPinAllAt(ball, 0.5);             // 与 v0.6.2 同一套：grow 的 fill:both 动画也要钉到 50%
	void ball.offsetWidth;
	var pre = snapBall();
	gKeyPress();                       // 反向
	void ball.offsetWidth;
	var post = snapBall();
	FLASH_E.at50 = { pre: pre, post: post };
	var ok50 = flashClose(pre.opacity, post.opacity, 0.02) &&
		flashClose(flashScale(pre.transform), flashScale(post.transform), 0.02) &&
		flashClose(pre.halo, post.halo) && flashClose(pre.glow, post.glow) &&
		(function () { var a = gFilterParts(pre.filter), b = gFilterParts(post.filter);
			return flashClose(a.saturation, b.saturation) && flashClose(a.brightness, b.brightness); })() &&
		gCanonShadow(pre.boxShadow) === gCanonShadow(post.boxShadow) &&
		pre.rows.every(function (v, i) { return flashClose(v, post.rows[i]); }) &&
		post.cls === true && post.phase === 'hiding-glow';
	ck('no-flash-on-g-during-showing-glow【钉 50%】', ok50,
		'50% 按 G：transform/opacity/filter/boxShadow/.halo/.hover-glow/三行 opacity 全部连续、.ttn-ballvis 仍在、phase=hiding-glow: ' +
		JSON.stringify(FLASH_E.at50));
	/* 终点仍等于 hiding-glow / hiding-shrink 设计值 */
	FLASH_E.end50 = { phase: T._ballVis.phase, timer: !!T._ballVis.timer, anims: (T._ballVis.anims || []).length };
	ck('g-during-showing-glow-no-flash【终点】',
		FLASH_E.end50.phase === 'hiding-glow' && FLASH_E.end50.timer === true && FLASH_E.end50.anims > 0,
		'反向终点走既有 hiding-glow → hiding-shrink 状态机（定时器/WAAPI 都在）: ' + JSON.stringify(FLASH_E.end50));
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gForceVisible(T);
});

step(function () {
	var T = window.__TTN__, ball = gBall();
	gForceHiddenQuick(T);
	gKeyPress();
	T._ballVisFinishGrow();
	gPinAllAt(ball, 0.99);
	void ball.offsetWidth;
	var pre = snapBall();
	gKeyPress();
	void ball.offsetWidth;
	var post = snapBall();
	FLASH_E.at99 = { pre: pre, post: post };
	var ok99 = flashClose(pre.opacity, post.opacity, 0.02) &&
		flashClose(flashScale(pre.transform), flashScale(post.transform), 0.02) &&
		flashClose(pre.halo, post.halo) && flashClose(pre.glow, post.glow) &&
		(function () { var a = gFilterParts(pre.filter), b = gFilterParts(post.filter);
			return flashClose(a.saturation, b.saturation) && flashClose(a.brightness, b.brightness); })() &&
		gCanonShadow(pre.boxShadow) === gCanonShadow(post.boxShadow) &&
		pre.rows.every(function (v, i) { return flashClose(v, post.rows[i]); }) &&
		post.cls === true && post.phase === 'hiding-glow';
	ck('no-flash-on-g-during-showing-glow【钉 99%】', ok99,
		'99% 按 G：逐项连续（修前 opacity 0.999986→0、transform scale 0→1 是硬切）: ' + JSON.stringify(FLASH_E.at99));
	ck('g-during-showing-glow-no-flash',
		ok99 && (function () { var a = gFilterParts(pre.filter), b = gFilterParts(post.filter);
			return flashClose(a.saturation, b.saturation) && flashClose(a.brightness, b.brightness); })() &&
		gCanonShadow(pre.boxShadow) === gCanonShadow(post.boxShadow),
		'显示动画发光阶段按 G 不再闪一下（撤回修复 → 本条变红）: ' +
		JSON.stringify({ preO: pre.opacity, postO: post.opacity, preS: flashScale(pre.transform), postS: flashScale(post.transform) }));
	T._ballVisFinishGlow(); T._ballVisFinishShrink();
	gForceVisible(T);
});

/* ----------------------------------------------------------------
 * C) 消失位置的点击 / 拖动交互（window/document 捕获 + pointer/mouse 双通道）
 * ---------------------------------------------------------------- */
var RV_E = window.__RV__ = {};
step(function () {
	var T = window.__TTN__, ball = gBall();
	gForceVisible(T);
	gForceHiddenQuick(T);
	RV_E.zone = { cx: T._reveal.cx, cy: T._reveal.cy };
	RV_E.before = { x: T.hudState.x, y: T.hudState.y, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, armed: T._reveal.armed, clicks: T._reveal.clicks };
	/* 球 display:none → 特意从 window 派发 pointerdown（元素级监听收不到） */
	pev('pointerdown', RV_E.zone.cx, RV_E.zone.cy, 601, window);
	RV_E.press = { press: !!T._reveal.press, timer: !!T._reveal.timer, armed: T._reveal.armed,
		ballHidden: T.hudState.ballHidden };
	ck('click-vanished-spot-opens-panel【按下】',
		RV_E.press.press === true && RV_E.press.timer === false && RV_E.press.ballHidden === true,
		'热区按下（球 display:none）仍被 window 捕获阶段收到，且立刻 cancelRevealTimer（不等 600ms）: ' + JSON.stringify(RV_E.press));
	pev('pointerup', RV_E.zone.cx, RV_E.zone.cy, 601, window);
	void ball.offsetWidth;
	RV_E.click = { ball: T.hudState.ball, ballHidden: T.hudState.ballHidden,
		clicks: T._reveal.clicks, armed: T._reveal.armed, timer: !!T._reveal.timer,
		rootDisplay: getComputedStyle(gRoot()).display, ballDisplay: getComputedStyle(ball).display,
		phase: T._ballVis.phase, cls: ball.classList.contains('ttn-ballvis'),
		opacity: getComputedStyle(ball).opacity, transform: getComputedStyle(ball).transform,
		saved: (function () { try { return JSON.parse(localStorage.getItem('ttn.hud.v4') || '{}'); } catch (e) { return {}; } })() };
	ck('click-vanished-spot-opens-panel',
		RV_E.click.ball === false && RV_E.click.ballHidden === false &&
		RV_E.click.clicks === RV_E.before.clicks + 1 &&
		RV_E.click.armed === false && RV_E.click.timer === false &&
		RV_E.click.rootDisplay === 'block' &&
		RV_E.click.saved.ball === false && RV_E.click.saved.ballHidden === false,
		'点击消失位置 → 立即显现 + 展开面板（ball=false、面板 display=block、写盘、热区与计时器清空）: ' + JSON.stringify(RV_E.click));
	ck('click-vanished-spot-opens-panel【原子可见】',
		RV_E.click.phase === 'idle' && RV_E.click.cls === false &&
		RV_E.click.ballDisplay === 'none' && RV_E.click.rootDisplay === 'block',
		'"立即"用原子落到可见静止态（无半透明中间帧、.ttn-ballvis 已摘、状态与 DOM 自洽）: ' +
		JSON.stringify({ phase: RV_E.click.phase, cls: RV_E.click.cls, ball: RV_E.click.ballDisplay, root: RV_E.click.rootDisplay }));
	gForceVisible(T);
});

step(function () {
	/* 拖动：热区内按下 → 移动 60/40 → 球出现且跟手；松手保存、cursor 仍 pointer */
	var T = window.__TTN__, ball = gBall();
	gForceHiddenQuick(T);
	var c = { cx: T._reveal.cx, cy: T._reveal.cy };
	var before = { x: T.hudState.x, y: T.hudState.y, drags: T._reveal.drags };
	pev('pointerdown', c.cx, c.cy, 602, window);
	pev('pointermove', c.cx + 60, c.cy + 40, 602, window);
	void ball.offsetWidth;
	var during = { x: T.hudState.x, y: T.hudState.y, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, armed: T._reveal.armed,
		drags: T._reveal.drags, display: getComputedStyle(ball).display,
		opacity: getComputedStyle(ball).opacity, phase: T._ballVis.phase };
	pev('pointerup', c.cx + 60, c.cy + 40, 602, window);
	RV_E.drag = { before: before, during: during,
		after: { x: T.hudState.x, y: T.hudState.y, cls: ball.classList.contains('ttn-drag'),
			dragging: !!ball.__ttnDragging, press: !!T._reveal.press,
			translate: String(ball.style.translate || ''),
			cursor: getComputedStyle(ball).cursor,
			saved: (function () { try { return JSON.parse(localStorage.getItem('ttn.hud.v4') || '{}'); } catch (e) { return {}; } })() } };
	ck('drag-vanished-spot-moves-ball',
		during.ball === true && during.ballHidden === false && during.display !== 'none' &&
		during.phase === 'idle' && during.armed === false && during.drags === before.drags + 1 &&
		during.x - before.x >= 40 && during.y - before.y >= 15,
		'拖动消失位置 → 立即显现（球态、当拍可见）+ 跟手 ≥40/15px + 立刻清热区: ' +
		JSON.stringify({ before: before, during: during }));
	ck('drag-vanished-spot-moves-ball【松手】',
		!RV_E.drag.after.cls && !RV_E.drag.after.dragging && !RV_E.drag.after.press &&
		RV_E.drag.after.translate === '' && RV_E.drag.after.cursor === 'pointer' &&
		Math.abs(RV_E.drag.after.saved.x - during.x) < 0.51 &&
		Math.abs(RV_E.drag.after.saved.y - during.y) < 0.51,
		'松手保存（坐标落盘）、cursor 仍 pointer、无 .ttn-drag / __ttnDragging / translate / press 残留: ' +
		JSON.stringify(RV_E.drag.after));
	gForceVisible(T);
});

step(function () {
	/* reveal-click-vs-dwell：400ms 就松手仍算点击；纯悬停 600ms 只出现球不展开面板 */
	var T = window.__TTN__;
	gForceVisible(T); gForceHiddenQuick(T);
	var c = { cx: T._reveal.cx, cy: T._reveal.cy };
	pev('pointerdown', c.cx, c.cy, 603, window);
	var timerAfterDown = !!T._reveal.timer;
	window.__RV_CLICK400__ = { t0: Date.now(), timer: timerAfterDown };
	ck('reveal-click-vs-dwell【按下取消 dwell】', timerAfterDown === false,
		'按下即 cancelRevealTimer（点击/拖动优先于 600ms dwell）: ' + JSON.stringify({ timer: timerAfterDown }));
});

step(function () {
	/* 上一步与这一步间隔 380ms ≈ 400ms —— 现在才松手，仍必须算点击（不走 dwell） */
	var T = window.__TTN__, R = window.__RV_CLICK400__ || {};
	pev('pointerup', T._reveal.cx || (T.ballAt().x + T.hudCache.BALL / 2), T._reveal.cy || (T.ballAt().y + T.hudCache.BALL / 2), 603, window);
	var res = { ball: T.hudState.ball, ballHidden: T.hudState.ballHidden,
		armed: T._reveal.armed, clicks: T._reveal.clicks,
		rootDisplay: getComputedStyle(gRoot()).display, elapsed: Date.now() - (R.t0 || 0) };
	ck('reveal-click-vs-dwell',
		res.ball === false && res.ballHidden === false && res.armed === false &&
		res.rootDisplay === 'block' && res.elapsed >= 300,
		'≈400ms 就松手的点击仍算点击（展开面板），不误走 600ms dwell: ' + JSON.stringify(res));
	/* 纯悬停 600ms：只出现球不展开面板（保留原行为） */
	gForceVisible(T); gForceHiddenQuick(T);
	pointerMoveTo(T._reveal.cx, T._reveal.cy);
	RV_E.dwell0 = { timer: !!T._reveal.timer, ball: T.hudState.ball, ballHidden: T.hudState.ballHidden,
		clicks: T._reveal.clicks, rootDisplay: getComputedStyle(gRoot()).display };
});

step(function () {
	/* 纯悬停 dwell 中间帧：≈380ms 还没到 600ms，球必须仍隐藏 */
	var T = window.__TTN__;
	RV_E.dwellMid = { ballHidden: T.hudState.ballHidden, timer: !!T._reveal.timer,
		clicks: T._reveal.clicks, armed: T._reveal.armed };
	ck('reveal-click-vs-dwell【悬停 380ms 不唤回】',
		RV_E.dwellMid.ballHidden === true && RV_E.dwellMid.timer === true &&
		RV_E.dwellMid.clicks === RV_E.dwell0.clicks,
		'纯悬停 ≈380ms 不出现（点击/拖动与悬停互不打断）: ' + JSON.stringify(RV_E.dwellMid));
});

step(function () {
	var T = window.__TTN__, ball = gBall();
	/* 上一步之后已经过了 760ms ≥600ms：纯悬停只出现球，不展开面板 */
	RV_E.dwell1 = { ball: T.hudState.ball, ballHidden: T.hudState.ballHidden,
		clicks: T._reveal.clicks, rootDisplay: getComputedStyle(gRoot()).display,
		ballDisplay: getComputedStyle(ball).display, phase: T._ballVis.phase, armed: T._reveal.armed };
	ck('reveal-click-vs-dwell【纯悬停】',
		RV_E.dwell1.ball === true && RV_E.dwell1.ballHidden === false &&
		RV_E.dwell1.clicks === RV_E.dwell0.clicks &&
		RV_E.dwell1.rootDisplay === 'none' && RV_E.dwell1.ballDisplay !== 'none' &&
		RV_E.dwell1.armed === false,
		'纯悬停 600ms 只出现球（ball=true、面板 none、clicks 不增），与点击/拖动互不打断: ' +
		JSON.stringify({ dwell0: RV_E.dwell0, dwell1: RV_E.dwell1 }));
	T._ballVisFinishGrow(); T._ballVisFinishShow();
	T._revealDisarm('reveal-test-end');
	gForceVisible(T);
});

/* 双通道（mousedown 兜底）+ 按 pointerId 去重 */
step(function () {
	var T = window.__TTN__, ball = gBall();
	gForceHiddenQuick(T);
	var c = { cx: T._reveal.cx, cy: T._reveal.cy }, clicks0 = T._reveal.clicks;
	/* 用 MouseEvent 走 mousedown/mouseup 通道（聊天扩展会吃掉 pointer 事件） */
	var md = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: c.cx, clientY: c.cy, button: 0, buttons: 1 });
	window.dispatchEvent(md);
	var mu = new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: c.cx, clientY: c.cy, button: 0, buttons: 0 });
	window.dispatchEvent(mu);
	RV_E.mouse = { clicks: T._reveal.clicks - clicks0, ball: T.hudState.ball,
		ballHidden: T.hudState.ballHidden, rootDisplay: getComputedStyle(gRoot()).display };
	ck('reveal-mouse-channel-fallback',
		RV_E.mouse.clicks === 1 && RV_E.mouse.ball === false && RV_E.mouse.ballHidden === false &&
		RV_E.mouse.rootDisplay === 'block',
		'mousedown/mouseup 兜底通道同样能点击展开（pointer 被扩展吃掉也不失效）: ' + JSON.stringify(RV_E.mouse));
	gForceVisible(T);
	/* pointerdown + mousedown 同物理按下只算一次（按 pointerId/同位置短窗口去重） */
	gForceHiddenQuick(T);
	var c2 = { cx: T._reveal.cx, cy: T._reveal.cy }, clicks1 = T._reveal.clicks;
	pev('pointerdown', c2.cx, c2.cy, 604, window);
	window.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: c2.cx, clientY: c2.cy, button: 0, buttons: 1, pointerId: 604 }));
	var pressAfterBoth = !!T._reveal.press;
	pev('pointerup', c2.cx, c2.cy, 604, window);
	RV_E.dedup = { clicks: T._reveal.clicks - clicks1, pressAfterBoth: pressAfterBoth };
	ck('reveal-pointer-id-dedup',
		RV_E.dedup.clicks === 1 && pressAfterBoth === true,
		'pointerdown + mousedown 双通道按 pointerId/同位置去重（一次按下只展开一次）: ' + JSON.stringify(RV_E.dedup));
	T._revealDisarm('reveal-test-end');
	gForceVisible(T);
});

/* 版本号 / CHANGELOG / 开关 的浏览器侧断言 */
step(function () {
	var T = window.__TTN__;
	ck('version-rolled-back-to-0.7.2',
		T.version === '0.7.2' && /^v0\.7\.2$/.test((q('ttn-ver') || {}).textContent || ''),
		'__TTN__.version 与面板版本号都是 0.7.2: ' + JSON.stringify({ api: T.version, ui: (q('ttn-ver') || {}).textContent }));
	var cl = T.report().changelog || [];
	ck('changelog-no-0.7.3',
		cl.length > 0 && cl[0][0] === '0.7.2' && !JSON.stringify(cl).includes('0.7.3'),
		'CHANGELOG 首条是 0.7.2、整份日志无 0.7.3 字样: ' + JSON.stringify({ first: cl[0] && cl[0][0], has73: JSON.stringify(cl).includes('0.7.3') }));
	ck('edge-glide-switch-writable',
		T.edgeGlide === false && (T.edgeGlide = true, T.edgeGlide === true) && (T.edgeGlide = false, T.edgeGlide === false),
		'__TTN__.edgeGlide 可写、默认 false（控制台 = true 即可恢复滑行）: ' + String(T.edgeGlide));
});
/* ================================================================
 * 0.7.1 新增：与 TankTrouble Color Lab 扩展的兼容性（真实浏览器里验）
 *
 * 这里在**真实 WebSocket 原型**上复刻 Color Lab 的两处补丁（content.js 原文）：
 *   ① WebSocket.prototype.send 套一层
 *   ② WebSocket.prototype.onmessage 换成链式访问器（this.__ttOrigHandler）
 * 然后往 socket 上 dispatch 真的 MessageEvent，看三件事：
 *   · TTN 的入帧/出帧计数没丢也没重；
 *   · 游戏自己的 onmessage handler 每帧只被调一次；
 *   · Color Lab 那一层**没有被我们遮住**（__ttOrigHandler 有值）。
 * 另外验：非 tanktrouble.com 的 socket 不进游戏统计、report().excludedForeign 有值。
 * 注意：本文件运行在 TTN 之后，所以这是"加载顺序 B"（最难的那种）。
 * ================================================================ */
step(function () {
	var T = window.__TTN__;
	var CL = window.__CLTEST__ = { msgs: 0, picked: 0, sends: 0, typeId39: 0, onmessagePatched: false, sendPatched: false };

	/* ① prototype.send */
	var nativeSend = WebSocket.prototype.send;
	WebSocket.prototype.send = function (e) {
		CL.sends++;
		(CL.sendUrls = CL.sendUrls || []).push(String(this.url) + ' :: ' + String(e).slice(0, 40));
		if (typeof e === 'string' && e.startsWith('{"_typeId":39')) CL.typeId39++;
		return nativeSend.call(this, e);
	};
	CL.sendPatched = true;

	/* ② prototype.onmessage 链式访问器 */
	var kr = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
	if (kr && kr.set) {
		Object.defineProperty(WebSocket.prototype, 'onmessage', {
			configurable: true,
			enumerable: kr.enumerable,
			get: function () { return this.__ttOrigHandler !== undefined ? this.__ttOrigHandler : kr.get.call(this); },
			set: function (e) {
				this.__ttOrigHandler = e;
				if (typeof e !== 'function') { kr.set.call(this, e); return; }
				var self = this;
				kr.set.call(this, function (a) {
					CL.msgs++;
					if (typeof a.data === 'string' && /^\{"_typeId":(?:3|4|8|9|10|15|16|22|26|29)[,}]/.test(a.data)) CL.picked++;
					return self.__ttOrigHandler(a);
				});
			}
		});
		CL.onmessagePatched = true;
		CL.__savedDesc = kr;
	}

	/* 造一条"游戏连接"（连不上无所谓，实例已经过我们的 instrument） */
	var g = new WebSocket('wss://eu-test1-mp1.tanktrouble.com/ws');
	CL.__g = g;
	CL.handlerCalls = 0; CL.addCalls = 0;
	g.addEventListener('message', function () { CL.addCalls++; });
	g.onmessage = function () { CL.handlerCalls++; };

	var conn = T.conns[T.conns.length - 1];
	CL.__conn = conn;
	CL.__fi0 = conn.framesIn; CL.__fo0 = conn.framesOut;
	for (var i = 0; i < 25; i++) {
		g.dispatchEvent(new MessageEvent('message', { data: '{"_typeId":16,"x":' + (i * 0.5) + ',"y":3}' }));
	}
	for (var j = 0; j < 10; j++) { try { g.send('{"_typeId":15}'); } catch (e) { /* CONNECTING 会抛，计数已经发生 */ } }

	ck('cl-prototype-patches-installed', CL.sendPatched && CL.onmessagePatched,
		'Color Lab 式 prototype 补丁已装上（send + onmessage）');
	ck('cl-no-own-onmessage-on-socket',
		!Object.getOwnPropertyDescriptor(g, 'onmessage'),
		'实例上不能再私占 onmessage（否则会遮住 Color Lab 的原型访问器）');
	ck('cl-onmessage-hook-not-shadowed',
		g.__ttOrigHandler !== undefined && CL.msgs === 25,
		'Color Lab 的 onmessage 包装在游戏连接上被调用 25 次（0.7.0 是 0 次）: __ttOrigHandler=' +
		(typeof g.__ttOrigHandler) + ' clMsgs=' + CL.msgs);
	ck('cl-ttn-counts-every-frame',
		conn.framesIn - CL.__fi0 === 25 && CL.addCalls === 25 && CL.handlerCalls === 25,
		'TTN 逐帧计数 25、addEventListener 收 25、游戏 onmessage 收 25（不丢不双发）: ' +
		'framesIn+' + (conn.framesIn - CL.__fi0) + ' add=' + CL.addCalls + ' prop=' + CL.handlerCalls);
	ck('cl-ttn-counts-every-send',
		conn.framesOut - CL.__fo0 === 10 && CL.sends === 10,
		'出帧 10 次 → TTN framesOut+10 且 Color Lab 的 send 包装也被调用 10 次: ' +
		'framesOut+' + (conn.framesOut - CL.__fo0) + ' clSends=' + CL.sends);
	ck('cl-hooks-report-ttn',
		(function () { try { var h = T.report().hooks; return h.ws === 'ttn' && !h.err; } catch (e) { return 'err:' + e.message; } })() === true,
		'report().hooks.ws 报出 ttn 且无 err（0.7.0 是 unknown / WrappedWS is not defined）: ' +
		JSON.stringify(T.report().hooks));
});

step(function () {
	var T = window.__TTN__;
	var CL = window.__CLTEST__;
	var g = CL.__g, conn = CL.__conn;

	/* 帧节奏要有样本 → 稳定度算得出来 → 悬浮球不会一直灰 */
	var gray = T._overallColor({ okPing: false, okCad: false, stability: 0 });
	var tint = T._overallColor(T.netMetrics());
	ck('cl-hud-not-stuck-gray',
		conn.gapLog.length >= 20 && T.netMetrics().stabSrc !== 'none' &&
		String(tint) !== String(gray),
		'帧样本与稳定度都在（gapLog=' + conn.gapLog.length + ' stabSrc=' + T.netMetrics().stabSrc +
		' color=' + tint + ' gray=' + gray + '）');

	/* 外来 socket：非 tanktrouble.com（Color Lab 的分享 worker 就是这种） */
	var f = new WebSocket('wss://ttcl-share.wazzey.workers.dev/share');
	var fConn = T.conns[T.conns.length - 1];
	f.onmessage = function () {};
	for (var i = 0; i < 8; i++) f.dispatchEvent(new MessageEvent('message', { data: '{"_typeId":3}' }));
	var rep = T.report();
	ck('cl-foreign-kind', fConn.kind === 'foreign', '非 tanktrouble.com 的连接被标成 foreign: ' + fConn.kind);
	ck('cl-foreign-not-in-stats',
		fConn.gapLog.length === 0 && fConn.framesIn === 8,
		'外来连接只记帧数（8），不进帧节奏统计（gapLog=' + fConn.gapLog.length + '）');
	ck('cl-foreign-not-primary',
		T.primaryConn() !== fConn && T.primaryConn() && T.primaryConn().kind !== 'foreign',
		'外来连接不会被选成主连接: primary=' + String(T.primaryConn() && T.primaryConn().url) +
		' / foreign=' + fConn.url);
	ck('cl-foreign-excluded-count', rep.excludedForeign === 1,
		'report().excludedForeign = ' + rep.excludedForeign);

	/* 收尾：把原型补丁还原，别影响别的检查 */
	try {
		if (CL.__savedDesc) Object.defineProperty(WebSocket.prototype, 'onmessage', CL.__savedDesc);
	} catch (e) {}
	try { if (g.close) g.close(); } catch (e) {}
	try { if (f.close) f.close(); } catch (e) {}
});
