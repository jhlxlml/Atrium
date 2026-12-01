/* ============================================================
   Atrium · lightbox.js
   大图查看：居中最大化 / 切换 / ±预加载 / 缩放平移 / 收藏 /
   缩略图条 / 全屏幻灯片（自动播放）
   ============================================================ */
(function (global) {
  'use strict';

  const Util = global.Util;
  const T = global.Transform;  // 纯几何层（js/transform.js），本文件只负责把结果写进 DOM
  // 无障碍共用件（焦点陷阱）。缺失时降级为"不装陷阱"，不影响灯箱本身可用。
  const A11y = global.A11y;
  const MAX_SCALE = 14;   // 手动放大上限
  const MAX_FIT = 3;      // “适应”放大上限（小图最大放到 3 倍原始像素）
  const PLAY_MS = 3800;   // 幻灯片间隔
  const INFO_W = 300;     // 信息面板宽
  /* 条带缩略图的在途并发。取 2 而不是更大：条带是纯后台活，
     而"你正在等的那一帧"用的是浏览器自己的解码器（不经过我们的调度槽），
     这里多发一个请求就是实打实多抢一份 CPU。实测（1000 张目录）：
     2 个在途时可见段 20 格 60ms 内填满，再往上加对可见段没有可测收益。 */
  const STRIP_CONC = 2;

  const Lightbox = {
    el: null, stage: null, img: null, spin: null, errBox: null,
    nameEl: null, countEl: null, pctEl: null, favBtn: null, stripBtn: null, strip: null,
    fsBtn: null, playBtn: null, cmpBtn: null,
    cmpPane: null, cmpImg: null, cmpNameEl: null, cmpFavBtn: null, cmpSyncBtn: null, cmpSwapBtn: null, cmpCloseBtn: null,
    compareOn: false, cmpSync: true, cmpMeta: null, _cmpPinnedURL: null, _cmpNw: 0, _cmpNh: 0,
    fsSupported: false,
    list: [],          // 快照（打开时的展示列表）
    i: -1,
    meta: null,
    nw: 0, nh: 0,
    scale: 1, base: 1, tx: 0, ty: 0,
    rot: 0,                       // 当前旋转角度（0/90/180/270）
    wheelMode: 'zoom',           // 滚轮功能：'zoom'=缩放，'nav'=切换图片
    playMs: null,                // 幻灯片间隔（毫秒）；null = 用 PLAY_MS 默认
    autoStrip: false,            // 打开时自动展开缩略图条（设置项）
    autoInfo: false,             // 打开时自动显示信息面板（设置项）
    openFlag: false,
    openedMeta: null,
    stripOn: false,
    playing: false, playTimer: null,
    dragging: false, moved: false, lastX: 0, lastY: 0,
    _pinch: 0,                    // 双指缩放时的上一帧指距（0 = 未在捏合）
    _hintRot: -1,                 // 上一次提示过的旋转角度（避免同一角度反复弹提示）
    idleTimer: null, IDLE_MS: 2600,
    onClose: null,

    init(opts) {
      this.onClose = opts.onClose || null;
      this.onDelete = opts.onDelete || null;
      this.el = Util.$('#lightbox');
      this.stage = Util.$('#lbStage');
      this.img = Util.$('#lbImg');
      if (this.stage && this.img && document.createElement) {
        this.holdImg = document.createElement('img');
        this.holdImg.className = 'lb-img lb-hold';
        this.holdImg.alt = '';
        this.holdImg.setAttribute('aria-hidden', 'true');
        // 插在主图之后，保证 querySelector('#lightbox img') 仍优先命中 #lbImg，层级由 z-index 控制
        this.stage.insertBefore(this.holdImg, this.img.nextSibling);
      }
      this.spin = Util.$('#lbSpin');
      this.errBox = Util.$('#lbErr');
      this.nameEl = Util.$('#lbName');
      this.countEl = Util.$('#lbCount');
      this.pctEl = Util.$('#lbPct');
      this.favBtn = Util.$('#lbFav');
      this.stripBtn = Util.$('#lbStripBtn');
      this.strip = Util.$('#lbStrip');
      this.playBtn = Util.$('#lbPlay');
      this.fsBtn = Util.$('#lbFs');
      this.infoBtn = Util.$('#lbInfo');
      this.infoPane = Util.$('#lbInfoPane');
      this.infoBody = Util.$('#lbInfoBody');
      this.rotRBtn = Util.$('#lbRotR');
      this.cmpBtn = Util.$('#lbCompare');
      this.cmpPane = Util.$('#lbCmpPane');
      this.cmpImg = Util.$('#lbCmpImg');
      this.cmpNameEl = Util.$('#lbCmpName');
      this.cmpFavBtn = Util.$('#lbCmpFav');
      this.cmpSyncBtn = Util.$('#lbCmpSync');
      this.cmpSwapBtn = Util.$('#lbCmpSwap');
      this.cmpCloseBtn = Util.$('#lbCmpClose');
      this.wheelBtn = Util.$('#lbWheel');
      /* v1.20.3：这一行以前**漏了**。`#lbDel` 在 index.html 里存在、可点、可聚焦、
         标题还写着「删除（Delete）」，但 `this.delBtn` 从未被赋值，于是下面
         `if (this.delBtn)` 的绑定永远不执行 —— 按钮和 Delete 键都是死的，
         按下去没有任何反应也没有提示。门禁只断言了"按钮存在且可聚焦"，
         所以一直没红。 */
      this.delBtn = Util.$('#lbDel');
      this.fsSupported = !!(document.fullscreenEnabled);

      Util.$('#lbClose').addEventListener('click', () => this.close());
      Util.$('#lbPrev').addEventListener('click', () => this.nav(-1));
      Util.$('#lbNext').addEventListener('click', () => this.nav(1));
      Util.$('#lbZoomIn').addEventListener('click', () => { const c = this._center(); this.zoomAt(1.4, c.x, c.y); });
      Util.$('#lbZoomOut').addEventListener('click', () => { const c = this._center(); this.zoomAt(1 / 1.4, c.x, c.y); });
      Util.$('#lbFit').addEventListener('click', () => this.fit(true));
      if (this.rotRBtn) this.rotRBtn.addEventListener('click', () => this.rotate(1));
      if (this.cmpBtn) this.cmpBtn.addEventListener('click', () => this.toggleCompare());
      if (this.cmpFavBtn) this.cmpFavBtn.addEventListener('click', () => this.toggleCompareFav());
      if (this.cmpSyncBtn) this.cmpSyncBtn.addEventListener('click', () => this.toggleCompareSync());
      if (this.cmpSwapBtn) this.cmpSwapBtn.addEventListener('click', () => this.swapCompare());
      if (this.cmpCloseBtn) this.cmpCloseBtn.addEventListener('click', () => this.toggleCompare());
      if (this.wheelBtn) this.wheelBtn.addEventListener('click', () => this.toggleWheel());
      this.pctEl.addEventListener('click', () => this.toggleScale());
      this.favBtn.addEventListener('click', () => this.toggleFav());
      this.stripBtn.addEventListener('click', () => this.toggleStrip());
      // 鼠标悬停在缩略图条上时，纵向滚轮切换上一张/下一张；横向滚动（触控板横滑/Shift+滚轮）仍交给条内自身滚动
      this.strip.addEventListener('wheel', (e) => {
        if (!this.openFlag || this.list.length < 2) return;
        const dy = e.deltaY, dx = e.deltaX;
        if (Math.abs(dy) < Math.abs(dx) || e.shiftKey) return; // 横向滚动留给条内
        e.preventDefault();
        this.nav(dy < 0 ? -1 : 1);
      }, { passive: false });
      // 缩略图条滚动位置检测：滚到最右端时添加 strip-at-end 类（沉浸模式下可据此显现）；
      // 同时把"此刻可见的那一段"纳入填充窗口 —— 否则用户滚到第 800 张，那里永远是空白。
      this.strip.addEventListener('scroll', () => {
        this._checkStripEnd();
        this._fillStripVisible();
      }, { passive: true });
      if (this.infoBtn) this.infoBtn.addEventListener('click', () => this.toggleInfo());
      this.playBtn.addEventListener('click', () => this.togglePlay());
      if (this.delBtn) this.delBtn.addEventListener('click', () => { if (this.onDelete && this.meta) this.onDelete(this.meta); });
      if (this.fsSupported && this.fsBtn) {
        this.fsBtn.addEventListener('click', () => this.toggleFs());
        document.addEventListener('fullscreenchange', () => this._onFsChange());
      } else if (this.fsBtn) {
        this.fsBtn.hidden = true;
      }
      if (global.ResizeObserver && this.el) {
        this._ro = new ResizeObserver(() => {
          if (!this.openFlag || !this.nw || this.dragging) return;
          if (Math.abs(this.scale - this.base) < 0.002) this.fit(false);
        });
        this._ro.observe(this.el);
      }
      this.el.addEventListener('click', (e) => {
        if (e.target === this.el || e.target === Util.$('.lb-bg')) this.close();
      });

      // 拖拽 / 点击 / 滚轮（pointer 事件统一处理触摸）
      this.stage.addEventListener('pointerdown', (e) => this._pd(e));
      global.addEventListener('pointermove', (e) => this._pm(e));
      global.addEventListener('pointerup', (e) => this._pu(e));
      global.addEventListener('pointercancel', (e) => this._pu(e));
      this.stage.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
      // 触摸屏双指缩放（触控板捏合走上面的 ctrlKey wheel 分支）
      this.stage.addEventListener('touchstart', (e) => this._tstart(e), { passive: false });
      this.stage.addEventListener('touchmove', (e) => this._tmove(e), { passive: false });
      this.stage.addEventListener('touchend', (e) => this._tend(e), { passive: false });
      this.stage.addEventListener('touchcancel', (e) => this._tend(e), { passive: false });
      this.img.addEventListener('dblclick', (e) => { e.preventDefault(); this.toggleScale(e); });
      this.stage.addEventListener('dblclick', (e) => { if (e.target !== this.img) { e.preventDefault(); this.toggleScale(); } });
      // 右键：桌面版弹原生菜单（上一张/下一张/缩放/旋转/收藏/全屏/导出/删除）；
      // 拿不到原生菜单时退回"屏蔽网页默认菜单"，保持原来的观感。
      this.stage.addEventListener('contextmenu', (e) => {
        if (global.App && global.App.lightboxContext && global.Native && global.Native.canContextMenu) {
          global.App.lightboxContext(e);
          return;
        }
        e.preventDefault();
      });

      // 沉浸式：鼠标移动/操作控件时显现对应区域控件 + 光标，离开控件停手后自动隐藏
      this.el.addEventListener('mousemove', (e) => this._fsActivity(e));
      this.el.addEventListener('pointerdown', (e) => {
        if (e.target && e.target.closest && e.target.closest('.lb-hud, .lb-nav, .lb-close, .lb-strip, .lb-info')) {
          this._fsActivity(e);
        }
      }, { passive: true });
      this.el.addEventListener('mouseleave', () => {
        this._overUi = false;
        this._lastPt = null;
        if (!this.openFlag) return;
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => {
          if (!this._isOverControls()) this.el.classList.add('fs-idle');
        }, this.IDLE_MS);
      });

      // 键盘（仅打开时生效）
      document.addEventListener('keydown', (e) => this._key(e));

      // 初始化滚轮模式按钮外观
      this._setWheelUI();
    },

    /* ---------- 打开 / 关闭 ---------- */
    open(list, meta) {
      this.stopPlay();
      this.list = list;
      this.i = list.indexOf(meta);
      this.meta = meta;
      this.openedMeta = meta;
      this.openFlag = true;
      this._navDir = 1;
      this._clearHold();
      this._clearCompare();
      this.rot = State.rotationOf ? State.rotationOf(meta) : 0;   // P1-4：先取回该图的旋转
      this.el.hidden = false;
      this.el.setAttribute('aria-hidden', 'false');
      if (this._lbSettleT) { clearTimeout(this._lbSettleT); this._lbSettleT = 0; }
      if (global.document && document.body) {
        document.body.classList.remove('lb-settled');
        document.body.classList.add('lb-open');
        const settleDelay = (Util && Util.reducedMotion && Util.reducedMotion()) ? 0 : 240;
        if (settleDelay === 0) {
          document.body.classList.add('lb-settled');
        } else {
          this._lbSettleT = setTimeout(() => {
            this._lbSettleT = 0;
            if (this.openFlag && document.body) document.body.classList.add('lb-settled');
          }, settleDelay);
        }
      }
      // 设置项：打开大图时是否自动展开缩略图条 / 信息面板
      if (this.autoStrip !== undefined) this.stripOn = !!this.autoStrip;
      this.strip.hidden = !this.stripOn;
      this.el.classList.toggle('with-strip', !!this.stripOn);
      this.stripBtn.classList.toggle('is-on', !!this.stripOn);
      // 信息面板：默认关闭；开了「自动显示图片信息」则一起展开
      this.infoOn = !!this.autoInfo;
      this.el.classList.toggle('with-info', this.infoOn);
      if (this.infoPane) this.infoPane.hidden = !this.infoOn;
      if (this.infoBtn) { this.infoBtn.classList.toggle('is-on', this.infoOn); this.infoBtn.setAttribute('aria-pressed', String(this.infoOn)); }
      this._setFsIcon();
      this._buildStrip();
      /* 只有"打开灯箱"这一下淡入；切上一张/下一张不淡（见 render 里的 toggle）。
         180ms 的淡入叠在解码后面，每次切图都要多等小半秒。 */
      this._fadeIn = true;
      this.render();
      this._navAt = 0; // 打开灯箱不计入连翻节流起点，避免首次翻页误判为按住连翻
      if (this.infoOn) this._renderInfo();
      // 进入沉浸式：默认隐藏所有控件，仅底部 HUD 短暂提示后自动隐藏
      this.el.classList.add('lb-immersive');
      this.el.classList.add('fs-bottom');
      this._fsActivity(null);
      // 焦点陷阱：移入灯箱 → Tab 圈住 → 关闭还原到网格里那张瓦片。
      // 灯箱是整屏 role="dialog" aria-modal="true"，不装陷阱的话 Tab 会直接穿到
      // 背后的顶栏和瓦片 —— 它们都还在 Tab 序里，而屏幕上什么都看不出来。
      // 初始焦点给容器本身：读屏先播报「图片查看，对话框」，再按 Tab 才进控件。
      // 容器带不带 tabindex 由 A11y.trap 统一保证，这里不重复。
      if (A11y && A11y.trap) this._releaseTrap = A11y.trap(this.el, { initial: this.el });
    },

    close() {
      if (!this.openFlag) return;
      this.stopPlay();
      this.openFlag = false;
      this._pinch = 0;      // 清掉捏合残留，避免下次打开用旧指距算缩放比
      this._hintRot = -1;   // 下次打开重新允许弹一次旋转提示
      this.dragging = false;
      if (this._preT) { clearTimeout(this._preT); this._preT = 0; }
      if (this._spinT) { clearTimeout(this._spinT); this._spinT = 0; }
      if (this._settleT) { clearTimeout(this._settleT); this._settleT = 0; }
      if (this._holdThumbT) { clearTimeout(this._holdThumbT); this._holdThumbT = 0; }
      if (this._lbSettleT) { clearTimeout(this._lbSettleT); this._lbSettleT = 0; }
      if (this._stripT) { clearTimeout(this._stripT); this._stripT = 0; }
      this._stripGen = (this._stripGen || 0) + 1;   // 旧世代的在途结果作废
      this._stripBusy = 0;
      this._stripWant = null;
      this._lastNavAt = 0;
      this._stripOrder = null;
      this._stripSlots = null;
      /* 关灯箱：把正在显示的那个 URL 解钉（这时才允许缓存层回收它），
         并作废"还没跑"的后台预取 —— 用户已经走了，没必要再为几张图解码。 */
      this._clearHold();
      this._clearCompare();
      if (this._pinnedURL && global.Thumbs && global.Thumbs.unpinURL) {
        global.Thumbs.unpinURL(this._pinnedURL);
        this._pinnedURL = null;
      }
      if (global.Thumbs && global.Thumbs.cancelPrefetch) global.Thumbs.cancelPrefetch(true);
      // 若处于全屏，先退出全屏（异步），再隐藏
      if (document.fullscreenElement === this.el) {
        const done = () => {
          document.removeEventListener('fullscreenchange', done);
          this._hide();
        };
        document.addEventListener('fullscreenchange', done);
        document.exitFullscreen().catch(() => this._hide());
      } else {
        this._hide();
      }
    },

    _hide() {
      if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
      if (this._lbSettleT) { clearTimeout(this._lbSettleT); this._lbSettleT = 0; }
      this._overUi = false;
      this._lastPt = null;
      // 先恢复背景可见性再释放焦点陷阱，确保 A11y.trap 把焦点还给可见的原触发瓦片
      if (global.document && document.body) document.body.classList.remove('lb-settled', 'lb-open');
      // 解陷阱必须在隐藏之前：拦截器挂在 document 上，漏解会让 Tab 一直被圈住。
      // 而且"关闭还原焦点"的判断依赖此刻容器状态，顺序反过来会走错分支。
      if (this._releaseTrap) { this._releaseTrap(); this._releaseTrap = null; }
      this.el.classList.remove('lb-immersive', 'fs-idle', 'fs-top', 'fs-left', 'fs-right', 'fs-bottom');
      this.el.hidden = true;
      this.el.setAttribute('aria-hidden', 'true');
      if (this.onClose) {
        const changed = this.meta !== this.openedMeta;
        this.onClose(changed ? this.meta : null);
      }
    },

    isOpen() { return this.openFlag; },

    /* ---------- 全屏 ---------- */
    toggleFs() {
      if (!this.openFlag || !this.fsSupported) return;
      const d = document;
      if (d.fullscreenElement === this.el) {
        d.exitFullscreen().catch(() => {});
      } else if (!d.fullscreenElement) {
        this.el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      }
    },

    /** 全屏变化后立即同步适配视口（消除 80ms 延迟跳变），进入时收起多余控件并按新视口尺寸补全预取 */
    _onFsChange() {
      const fs = document.fullscreenElement === this.el;
      this._setFsIcon();
      if (fs) {
        this._overUi = false;
        this.el.classList.remove('fs-top', 'fs-left', 'fs-right', 'fs-bottom', 'fs-idle');
      }
      if (this.openFlag && this.nw) this.fit(false);
      if (this.openFlag && global.Thumbs && global.Thumbs.preloadScreen) this._preloadNeighbors();
      if (fs) this._fsActivity(null);
    },

    _setFsIcon() {
      if (!this.fsBtn) return;
      const fs = document.fullscreenElement === this.el;
      this.fsBtn.innerHTML = Util.icon(fs ? 'i-collapse' : 'i-expand');
      this.fsBtn.title = fs ? '退出全屏（Esc）' : '全屏显示（幻灯片大屏）';
      this.fsBtn.setAttribute('aria-label', fs ? '退出全屏' : '全屏显示');
    },

    /* ---------- 幻灯片播放 ---------- */
    startPlay() {
      if (this.playing || this.list.length < 2) return;
      this.playing = true;
      this._setPlayUI();
      this.playTimer = setInterval(() => {
        if (!this.openFlag) { this.stopPlay(); return; }
        this.nav(1);
      }, this.playMs || PLAY_MS);
    },

    stopPlay() {
      if (!this.playing) return;
      this.playing = false;
      if (this.playTimer) { clearInterval(this.playTimer); this.playTimer = null; }
      this._setPlayUI();
    },

    togglePlay() { this.playing ? this.stopPlay() : this.startPlay(); },

    _setPlayUI() {
      if (!this.playBtn) return;
      const on = this.playing;
      this.playBtn.classList.toggle('is-play', on);
      this.playBtn.innerHTML = Util.icon(on ? 'i-pause' : 'i-play');
      this.playBtn.title = on ? '暂停（P）' : '幻灯片播放（P）';
      this.playBtn.setAttribute('aria-pressed', String(on));
    },

    /* ---------- 渲染当前项 ---------- */
    render() {
      const meta = this.meta;
      if (!meta) return;
      /* 连翻判定：两次切图间隔 < 100ms 就算"在按住方向键"。
         Windows 的键盘重复是"约 500ms 后开始、每 ~33ms 一次"，所以按住时每次都在 33ms 上下；
         而人手动连点两下通常 200ms 以上 —— 100ms 这条线把两者分得很开。
         阈值不能取宽（试过 150ms）：一旦误判成连翻，铺上去的是占位小图，
         画面会先糊一下；而"糊一下"比"多等 100ms"更让人难受。 */
      const nowMs = (global.performance && performance.now) ? performance.now() : Date.now();
      const fast = nowMs - (this._navAt || 0) < 100;
      this._navAt = nowMs;
      // P1-4：恢复这张图此前保存过的旋转（没有记录即 0），重开保持一致
      this.rot = State.rotationOf ? State.rotationOf(meta) : 0;
      const n = this.list.length;
      this.nameEl.textContent = meta.name;
      this.countEl.textContent = n > 1 ? `${this.i + 1} / ${n}` : '';

      // 收藏状态
      const on = State.isFav(meta.id);
      this.favBtn.classList.toggle('is-fav', on);
      this.favBtn.innerHTML = Util.icon(on ? 'i-star-fill' : 'i-star');
      this.favBtn.setAttribute('aria-pressed', String(on));

      // 删除可用性：仅当来源具备写能力时可用（文案区分「回收站 / 永久」）
      if (this.delBtn) {
        const cap = global.Loader.canDelete(meta);
        this.delBtn.disabled = !cap;
        this.delBtn.classList.toggle('disabled', !cap);
        this.delBtn.title = cap === 'trash' ? '删除（移入回收站 · Delete）'
          : cap === 'fs' ? '删除（永久删除 · Delete）'
            : '该来源不支持删除';
      }

      Util.$('#lbPrev').classList.toggle('disabled', n <= 1);
      Util.$('#lbNext').classList.toggle('disabled', n <= 1);
      this.playBtn && this.playBtn.classList.toggle('disabled', n <= 1);
      if (this.cmpBtn) {
        this.cmpBtn.disabled = n <= 1;
        this.cmpBtn.classList.toggle('disabled', n <= 1);
      }

      /* ---- 切图时**留住上一帧**，不要先清空 ----
         从 v1.13.0 到 v1.20.5，每次切图都是先 `removeAttribute('src')` 再把 .ld 摘掉：
         屏幕立刻变空、转圈出现，130–300ms 之后新图才"啪"地出来。这段空白是最刺眼的
         "卡"—— 用户看不到任何进度，只觉得"按了没反应"。实测（真实 exe）这段空白和
         转圈加起来正好是 tPainted 的前半段，占了用户感知的一大半。

         现在改成：**不摘 .ld、不清 src**，让浏览器继续画旧帧，等新图解码好再换
         （Chromium 本来就是这个行为：新帧没准备好之前一直保留上一帧）。
         转圈也**延后 250ms** 才出现 —— 快的切图根本不该看到转圈。
         这一改不动解码时间，改的是"中间那段什么都没有"。

         **放大过的不走这条路**（scale≠1）：旧帧带着旧缩放，新图第一帧会先按旧缩放
         出现一下，看着像跳一下。缩放过就直接清空，和以前完全一样。 */
      // 双缓冲保留上一帧：把上一张快照复制到底层 holdImg（带它自己的 transform），
      // 主 img 立即摘除 .ld/.anim 并清空，等新图加载、同步算好居中 transform 且 decode() 完成后再同时显形与撤底帧。
      // 既消除未命中缓存时的黑闪/等待感，又彻底杜绝沿用旧 transform 导致的偏位跳变。
      const cssW = this._needPx(meta);
      const peek = (!meta.bad && global.Thumbs && Thumbs.screenPeek) ? Thumbs.screenPeek(meta, cssW) : null;
      const isWarm = !!(peek && peek.url && global.Thumbs && Thumbs.isWarm && Thumbs.isWarm(peek.url));
      const prevUrl = this._pinnedURL || this.img.getAttribute('src');
      const imgReady = this.img.classList.contains('ld') && !!prevUrl;
      const keepExistingHold = !imgReady && !!(this.holdImg && this.holdImg.classList.contains('ld') && this._holdPinnedURL);
      const canHold = !fast && (Math.abs(this.scale - this.base) < 0.002 || Math.abs(this.scale - 1) < 0.002) && !this._fadeIn
        && (imgReady || keepExistingHold);
      if (canHold && this.holdImg) {
        if (imgReady) {
          if (this._holdPinnedURL && this._holdPinnedURL !== prevUrl && global.Thumbs && global.Thumbs.unpinURL) {
            global.Thumbs.unpinURL(this._holdPinnedURL);
          }
          this._holdPinnedURL = prevUrl;
          if (prevUrl && global.Thumbs && global.Thumbs.pinURL) global.Thumbs.pinURL(prevUrl);
          this.holdImg.style.width = this.img.style.width || 'auto';
          this.holdImg.style.height = this.img.style.height || 'auto';
          this.holdImg.style.transform = this.img.style.transform || '';
          if (this.holdImg.getAttribute('src') !== prevUrl) this.holdImg.src = prevUrl;
          this.holdImg.classList.add('ld');
        }
        // keepExistingHold 时继续保留当前已居中的 holdImg，不在连切未就绪图时闪白
      } else {
        this._clearHold();
      }
      this.img.classList.remove('ld', 'anim');
      if (!isWarm) this.img.removeAttribute('src');
      this.img.classList.toggle('fadein', !!this._fadeIn);
      this._fadeIn = false;
      this.errBox.hidden = true;
      if (this._spinT) { clearTimeout(this._spinT); this._spinT = 0; }
      if (canHold || peek) {
        // 缓存未命中时尽早（80ms）给出加载反馈，避免长时间停在旧画面让人感觉卡顿；命中缓存延后 250ms 防闪烁
        this._spinT = setTimeout(() => {
          this._spinT = 0;
          this.spin.classList.remove('hide');
        }, peek ? 250 : 80);
      } else {
        this.spin.classList.remove('hide');
      }
      if (this._preT) { clearTimeout(this._preT); this._preT = 0; }
      if (this._settleT) { clearTimeout(this._settleT); this._settleT = 0; }
      if (this._holdThumbT) { clearTimeout(this._holdThumbT); this._holdThumbT = 0; }
      // 若 <=4MP 小图恰好在途预取中，先提权再清理其他过时预取；大图/慢图(>4MP)直接中止后台编码让原图直解上屏
      const curMp = (meta.w > 0 && meta.h > 0) ? (meta.w * meta.h) : 0;
      const inflightQuick = (!peek && !fast && curMp > 0 && curMp <= 4e6 && global.Thumbs && Thumbs.screenInflight)
        ? Thumbs.screenInflight(meta, cssW)
        : null;
      if (global.Thumbs && global.Thumbs.cancelPrefetch) global.Thumbs.cancelPrefetch(false);
      this._updateStripSel();
      /* 条带的填充窗口要跟着当前张走：翻到第 500 张时，第 500±30 这一段才值得解码。
         连翻期间这里会被 _fillStrip 里的"让路"分支挡住（延后 140ms 再来），
         正好实现"快速连翻时不生成无关的后台缩略图"。 */
      this._fillStrip();

      if (meta.bad) { this._showErr(this._badReason(meta)); return; }

      /* ---- 按「屏幕尺寸」解码，而不是原图 ----
         灯箱按「自然尺寸 + transform 缩放」显示，6000×4000 的照片在窗口里实际只占
         938px，可浏览器必须先把整张 24MP 解出来才画得出第一帧。实测（真实 exe）：
         解 24MP 要 130ms、48MP 要 265ms，而且冷热一样慢 —— 这么大的位图留不住缓存，
         来回翻每次都重解。于是"切一张"要白等 150–300ms，表现就是转圈半天。
         先上一代屏幕尺寸的位图（同一套 createImageBitmap 降采样，2–15ms 就能显示），
         真要放大看 1:1 时再由 _upgradeToFull() 换回原图。
         这里用 token 兜住"晚到的结果"：快速连按下一张时，前一张的 promise 可能后到，
         不认 token 的话会把已经切走的那张又贴回来。 */
      this._full = false;
      this._rec = null;
      this._upgrading = false;
      const token = (this._renderToken = (this._renderToken || 0) + 1);
      const still = () => this.openFlag && this.meta === meta && token === this._renderToken;

      const start = (rec) => {
        if (!still()) return;
        const url = (rec && rec.url) || Thumbs.bigURL(meta, true);
        if (!url && meta.file && global.Util && Util.isRawExt && Util.isRawExt(meta.name) && Thumbs.bigURLAsync) {
          Thumbs.bigURLAsync(meta).then((u) => {
            if (!still()) return;
            if (!u) { this._showErr('无法读取该文件'); return; }
            start({ url: u, full: true });
          });
          return;
        }
        if (!url) { this._showErr('无法读取该文件'); return; }
        this._rec = rec || null;
        this.img.onload = () => {
          if (!still()) return;
          this._adoptNatural(meta);
          /* 这张就是原图（没走代，或者代本来就跟原图一样大）→ 不必再"升级" */
          this._full = !rec || !!rec.full;
          // 同步算好新图的居中 transform（此时主 img 仍透明，不会露出未居中的状态）
          this.img.style.width = 'auto'; this.img.style.height = 'auto';
          this.fit(false);
          const dim = this.origW && this.origH ? `${this.origW}×${this.origH}` : '';
          this.countEl.textContent = n > 1
            ? `${this.i + 1} / ${n}${dim ? ' · ' + dim : ''}`
            : dim;
          if (this.infoOn) this._renderInfo();
          const reveal = () => {
            if (!still()) return;
            if (this._spinT) { clearTimeout(this._spinT); this._spinT = 0; }
            this.spin.classList.add('hide');
            this.img.classList.add('ld');
            this._clearHold();
            /* 占位小图（连翻过渡）不为它预取相邻图；真图解码上屏 55ms 后（或刚结束连翻取 120ms）
               触发定向预取，加快慢图序列切换下的下一张准备速度，同时不抢按住方向键连翻时的 CPU。 */
            if (!rec || !rec.thumb) {
              this._preT = setTimeout(() => {
                this._preT = 0;
                if (still()) this._preloadNeighbors();
              }, fast ? 120 : 55);
            }
          };
          if (typeof this.img.decode === 'function') {
            this.img.decode().then(reveal, reveal);
          } else {
            reveal();
          }
        };
        this.img.onerror = () => {
          if (!still()) return;
          /* 占位小图的 blob URL 可能已被 LRU 回收（revoke）→ 别报"无法解码"，
             直接退回真图。真图也失败才报错。 */
          if (rec && rec.thumb) { start(null); return; }
          this._showErr('浏览器无法解码这张图片');
        };
        if (this.img.getAttribute('src') === url && this.img.complete && this.img.naturalWidth > 0) {
          this.img.onload();
        } else {
          this._setSrc(url);
        }
      };

      this.scale = 1; this.tx = 0; this.ty = 0; this.base = 1;
      this.nw = 0; this.nh = 0;
      this.img.style.transform = '';
      this.img.style.width = 'auto'; this.img.style.height = 'auto';

      /* 代已备好 → 直接上（切图 2–15ms）；没备好 → **先上原图**，别让用户等生成。
         生成一代要 130–630ms（48MP 比直接解原图还贵），为了"用上代"先等这一段是本末倒置。
         原图先顶上，相邻两张的代在后台备着，下次翻过去/翻回来就都是 2ms 级了。
         **当前这张不生成代**：它已经在屏幕上了，此刻生成只会在你正等这一帧的时候抢 CPU
         —— 实测把 24MP 的首次显示从 89ms（v1.13.0 的水平）拖到 188ms、48MP 从 288ms 拖到 438ms。
         等真正空闲时再补（见下面的 idle 那一支），供下次翻回来用。 */
      if (peek) {
        start(peek);
      } else if (fast) {
        /* ---- 按住方向键连翻：先上**占位小图**，停手后再上真图 ----
           为什么需要这一支（用户报"住方向键连翻慢"）：键盘重复是每 ~33ms 一次，
           而一张 24MP 要 130ms、48MP 要 245ms 才解完 —— 于是每按一次就把上一次
           还没解完的加载**掐掉**（换 src 就等于取消），一直掐到松手为止。
           结果就是：按住的时候屏幕基本不动，松手之后还要再等一次完整解码。
           实测（真实 exe、冷状态）：45 次 nav 里只有 30 次 load 真的完成，
           而且多数因为已经切走而没被显示；松手后还要 284ms 画面才更新。

           改法：连翻期间铺**缩略图**。条带（`_buildStrip`）在打开时就已经为每个条目
           解好了 320px 的缩略图，`thumbURL` 在内存里一命中就是微任务级 ——
           每按一次都能立刻看到下一张（糊，但认得出），不再有"按了没反应"。
           停手 140ms 后（`_settleT`）再换成真图，这一次是干净的、不被中途掐断的加载。

           注意用 148 而不是更大的宽度：`thumbURL` 会按 dpr 向上取档，
           148×2 → 320 档，正好是条带已经生成并落盘的那一档 —— 命中缓存，
           既不会重解，也不会为翻过的每一张多写一份缩略图到磁盘。

           **只用 peek，不等生成**（v1.20.8）：原来这里是 `await thumbURL(...)`，
           没命中就当场解码原图 + 缩放 + 编码（24MP 约 30–50ms、48MP 几百 ms）。
           等它 resolve 时用户往往已经又按了一下，`still()` 变假 → 这份工作**整个白做**，
           却实实在在抢了 CPU。实测 Downloads（15 张图）连翻 45 次 miss 了 25 次，
           全是白干，而 miss 期间屏幕什么也没变 —— 这正是"快速切换很慢"的直接来源。
           现在没命中就退回原图：小图（≤2MP）解原图只要 10–20ms，比现场生成缩略图
           更快，画面还更清晰（不再是一张糊的 320px）。 */
        const peekThumb = Thumbs.thumbPeek
          ? (Thumbs.thumbPeek(meta, 148) || (Thumbs.thumbPeekBest && Thumbs.thumbPeekBest(meta)))
          : null;
        /* 小图**不铺缩略图**，直接解原图。
           这是 v1.20.8 针对"Downloads 里都是小图却还嫌慢"改的：
           铺缩略图的代价不是解码，而是**用户看到的是"先糊、140ms 后才清晰"**——
           本来一张 1.8MP 的图解码只要 13ms、画面一直是清晰的，非要先糊一下反而更难受。
           判据用 4MP：4MP 解码约 20–30ms，能跟上 33ms 的按键节奏，清晰度还保住了。
           超过 4MP（12/24/48MP）才值得用缩略图顶 —— 那些图解码要 65–260ms，
           不铺的话按住方向键时屏幕会一直不动。 */
        const mp = (meta.w > 0 && meta.h > 0) ? (meta.w * meta.h) : 0;
        const small = mp > 0 && mp <= 4e6;
        if (peekThumb && !small) {
          start({
            url: peekThumb, side: 0, w: 0, h: 0,
            tw: meta.w > 0 ? meta.w : 0, th: meta.h > 0 ? meta.h : 0,
            full: false, thumb: true,
          });
        } else {
          /* 没有现成的缩略图（或者本身就是小图）→ 直接解原图。
             **不要**在这里 await 生成缩略图：生成一份要 30–600ms，
             而按住方向键时下一次按键 33ms 后就来，生成完也没人用得上。 */
          start(null);
        }
        this._settleT = setTimeout(() => {
          this._settleT = 0;
          if (!still()) return;
          if (!this._rec || !this._rec.thumb) return;   // 已直接走原图或屏幕代，别重来
          start(Thumbs.screenPeek ? Thumbs.screenPeek(meta, cssW) : null);
        }, 140);
      } else {
        // 慢图未命中屏幕代：超过阈值（或大尺寸/RAW/HEIC）优先铺当前图的内存缩略图到 holdImg 垫底，
        // 避免长时间定格在上一张或转圈；同时若上一轮预取已启动 screenMake 则直接提权复用
        const mp = (meta.w > 0 && meta.h > 0) ? (meta.w * meta.h) : 0;
        const isRaw = !!(global.Util && Util.isRawExt && Util.isRawExt(meta.name));
        const isSlow = (mp > 4e6) || ((meta.size || 0) > 4 * 1024 * 1024) || !!meta.heic || isRaw;
        const bestThumb = (global.Thumbs && Thumbs.thumbPeekBest) ? Thumbs.thumbPeekBest(meta) : null;
        if (bestThumb && this.holdImg && T) {
          this._holdThumbT = setTimeout(() => {
            this._holdThumbT = 0;
            if (!still() || this.img.classList.contains('ld')) return;
            this._showHoldThumb(meta, bestThumb, still);
          }, isSlow ? 0 : 50);
        }
        if (inflightQuick) {
          inflightQuick.then((rec) => { if (still()) start(rec); });
        } else {
          start(null);
        }
      }
      /* 当前这张**不生成代**，一个定时器都不留。
         试过"等空闲再生成"（requestIdleCallback）：它会在页面一闲下来的**下一帧**
         就触发，等于什么都没等 —— 实测切图后 250ms 内就抢着开工了。
         也没必要：`_preloadNeighbors` 已经把上一张/下一张都备好了，
         用户回头翻必然经过它们；单张文件夹本来也不需要代。 */
    },

    /**
     * 这张图"实际会占多少 CSS 像素宽" —— 用来决定解码多大的代。
     * 不能拿舞台宽度了事：横图在横屏里是**高度**先撞线（844×563 的框，舞台却有 1300 宽），
     * 按 1300 取档会白算近一倍像素（实测多花 40ms/张）。
     */
    _needPx(meta) {
      const aw = (this.availW ? this.availW() : 0) || global.innerWidth;
      const ah = (this.availH ? this.availH() : 0) || global.innerHeight;
      const w = (meta && meta.w > 0) ? meta.w : 0;
      const h = (meta && meta.h > 0) ? meta.h : 0;
      if (!w || !h) return Math.max(320, Math.min(aw, ah) * 1.6);
      // 按目标图片自身的旋转角计算，避免预取邻图时误套当前张旋转角造成缓存档位失配
      const rot = (meta === this.meta)
        ? this.rot
        : ((global.State && State.rotationOf) ? State.rotationOf(meta) : 0);
      const ar = (rot % 180 === 0) ? (w / h) : (h / w);
      return Math.max(320, Math.min(aw, ah * ar));
    },

    /**
     * 换图统一入口：钉住新 URL、放掉旧 URL，再写 src。
     *
     * 为什么要"钉"：缓存层（thumbs/bigs/screens 三个 LRU）在淘汰或尺寸升级时
     * 会 revoke 掉被替换的 blob URL，而那个 URL 可能正是此刻屏幕上这一帧。
     * 被 revoke 的 blob 一旦需要重新取资源，画面就碎了。
     * pinURL/unpinURL 让"正在显示"的 URL 延后回收，换图/关闭时再补做。
     */
    /** 清空双缓冲垫底旧帧并释放其 URL 钉住计数 */
    _clearHold() {
      if (this._holdThumbT) { clearTimeout(this._holdThumbT); this._holdThumbT = 0; }
      if (this.holdImg) {
        this.holdImg.onload = null;
        this.holdImg.classList.remove('ld');
        this.holdImg.removeAttribute('src');
        this.holdImg.style.transform = '';
      }
      if (this._holdPinnedURL && global.Thumbs && global.Thumbs.unpinURL) {
        global.Thumbs.unpinURL(this._holdPinnedURL);
      }
      this._holdPinnedURL = null;
    },

    /** 慢图加载等待期间，用目标图已缓存的内存缩略图替代旧帧垫底并居中适配 */
    _showHoldThumb(meta, thumbUrl, still) {
      if (!this.holdImg || !thumbUrl || !still || !still()) return;
      const hi = this.holdImg;
      if (this._holdPinnedURL && this._holdPinnedURL !== thumbUrl && global.Thumbs && global.Thumbs.unpinURL) {
        global.Thumbs.unpinURL(this._holdPinnedURL);
      }
      this._holdPinnedURL = thumbUrl;
      if (global.Thumbs && global.Thumbs.pinURL) global.Thumbs.pinURL(thumbUrl);
      const applyFit = () => {
        if (!still() || this.img.classList.contains('ld')) return;
        const cw = hi.naturalWidth || (meta.w > 0 ? meta.w : 0);
        const ch = hi.naturalHeight || (meta.h > 0 ? meta.h : 0);
        if (!cw || !ch) return;
        const b = T.fitScale({
          baseW: cw, baseH: ch, rot: this.rot,
          availW: this.availW(), availH: this.availH(),
          min: 0.05, max: MAX_FIT,
        });
        const g = this._stageGeom();
        const r = T.computeTransform({
          baseW: cw, baseH: ch, scale: b, rot: this.rot,
          tx: 0, ty: 0, stageCx: g.x, stageCy: g.y,
          originX: g.left, originY: g.top,
        });
        hi.style.width = 'auto';
        hi.style.height = 'auto';
        hi.style.transform = r.transform;
        hi.classList.add('ld');
        if (this._spinT) { clearTimeout(this._spinT); this._spinT = 0; }
        this.spin.classList.add('hide');
      };
      hi.onload = applyFit;
      if (hi.getAttribute('src') !== thumbUrl) {
        hi.classList.remove('ld');
        hi.src = thumbUrl;
      }
      if (hi.complete && hi.naturalWidth > 0) applyFit();
    },

    _setSrc(url) {
      const T = global.Thumbs;
      if (this._pinnedURL && this._pinnedURL !== url && T && T.unpinURL) T.unpinURL(this._pinnedURL);
      this._pinnedURL = url || null;
      if (url && T && T.pinURL) T.pinURL(url);
      this.img.src = url;
    },

    /**
     * 记下当前这张图的尺寸。
     * 关键：屏幕上那张**可能是缩小过的"代"**，它的 naturalWidth 绝不是原图尺寸 ——
     * 直接写进尺寸库会污染网格（thumbURL 那边专门为此加了 `res.tw !== res.dw` 判断）。
     * 所以原图尺寸优先取 rec.tw/th（解码时顺手探到的），其次 meta.w/h，最后才退回 naturalWidth。
     */
    _adoptNatural(meta) {
      const rec = this._rec;
      const natW = this.img.naturalWidth, natH = this.img.naturalHeight;
      this.nw = natW; this.nh = natH;
      /* 已知的原图尺寸：解码时探到的 → 条目里记着的 → 都拿不到就**留空**。
         绝不能在这里退回 naturalWidth —— 屏幕上那张可能是 2560 宽的"代"，
         一旦把它的尺寸写进 meta.w，网格的尺寸显示与尺寸库就永久错了
         （而且下次再算"代"时会按错的尺寸算缩放比）。 */
      const knownW = (rec && rec.tw) || (meta.w > 0 ? meta.w : 0) || 0;
      const knownH = (rec && rec.th) || (meta.h > 0 ? meta.h : 0) || 0;
      const isFull = !rec || rec.full;
      this.origW = knownW || (isFull ? natW : 0);
      this.origH = knownH || (isFull ? natH : 0);
      if (isFull) {
        /* <img> 的 naturalWidth 是**转正后**的尺寸（Chromium 会应用 EXIF 方向），
           所以这里写进去的是"显示方向的宽高"，要打上 disp 标记 —— 否则
           thumb.js 会把它当成"文件里存的原始宽高"再互换一次。 */
        meta.w = natW; meta.h = natH; meta.disp = true;
        Loader.recordDims(meta, natW, natH);
      } else if (knownW > 0 && knownH > 0) {
        meta.w = knownW; meta.h = knownH;
        if (rec && rec.tw) meta.disp = true;   // rec.tw/th 是解码时探到的显示方向尺寸
        Loader.recordDims(meta, knownW, knownH);
      }
    },

    /**
     * 把"代"换成原图（只在用户放大到超过代的 1:1 时才调）。
     * 换 src 期间浏览器会一直显示旧帧，所以画面不闪；
     * 换完按 oldNat/newNat 等比缩小 scale 与 base，屏幕上尺寸分毫不动。
     */
    _upgradeToFull() {
      const meta = this.meta;
      if (!meta || this._full || this._upgrading || !this.nw) return;
      const runWith = (url) => {
        if (!url || !this.openFlag || this.meta !== meta) { this._upgrading = false; return; }
        const oldNat = this.nw, oldBase = this.base;
        const prev = this.img.onload;
        const prevErr = this.img.onerror;
        this.img.onload = () => {
          this.img.onload = prev;
          this.img.onerror = prevErr;
          this._upgrading = false;
          if (!this.openFlag || this.meta !== meta) return;
          const newNat = this.img.naturalWidth;
          if (!newNat || !oldNat) return;
          const k = oldNat / newNat;
          this.nw = newNat; this.nh = this.img.naturalHeight;
          this.origW = newNat; this.origH = this.nh;
          // 基于当前实时的 this.scale 比例折算，保留加载期间用户继续缩放后的倍率
          this.scale = this.scale * k;
          this.base = oldBase * k;
          this._full = true;
          this._rec = null;
          if (Loader && Loader.recordDims) Loader.recordDims(meta, newNat, this.nh);
          this.apply();          // 只重算 transform：不动类名、不动 src 之外的东西 → 视觉零跳变
        };
        this.img.onerror = () => {
          this.img.onload = prev;
          this.img.onerror = prevErr;
          this._upgrading = false;
        };
        this._setSrc(url);
      };
      const url = Thumbs.bigURL(meta, true);
      if (url) { this._upgrading = true; runWith(url); return; }
      if (meta.file && global.Util && Util.isRawExt && Util.isRawExt(meta.name) && Thumbs.bigURLAsync) {
        this._upgrading = true;
        Thumbs.bigURLAsync(meta).then(runWith, () => { this._upgrading = false; });
      }
    },

    /** 灯箱里「为什么打不开」的人话解释（P1-2：区分格式不支持 / 文件损坏 / 环境缺解码器） */
    _badReason(meta) {
      if (meta && meta.heic) {
        const st = global.Util && Util.heicStatus ? Util.heicStatus() : false;
        if (st === false) {
          return '本机缺少 HEIC/HEIF 解码器。换一台支持 HEVC 的机器、'
            + '或在系统里安装「HEVC 视频扩展」后即可正常浏览。';
        }
        return 'HEIC/HEIF 解码失败，文件可能已损坏。';
      }
      return '格式不受支持或文件已损坏。';
    },

    _showErr(msg) {
      /* 转圈是**延后**出现的（见 render 里 keepFrame 的注释），
         这里必须把那个定时器撤掉，否则报错 250ms 后转圈又冒出来盖住错误提示。 */
      if (this._spinT) { clearTimeout(this._spinT); this._spinT = 0; }
      this._clearHold();
      this.spin.classList.add('hide');
      this.img.classList.remove('ld');
      this.img.removeAttribute('src');
      this.errBox.hidden = false;
      Util.$('#lbErrName').textContent = this.meta.name;
      const why = Util.$('#lbErrWhy');
      if (why) why.textContent = msg ? '（' + msg + '）' : '';
    },

    /* ---------- 切换与预载 ---------- */
    nav(delta) {
      if (!this.openFlag) return;   // 灯箱已关闭时不翻页（防止定时器在 close 后继续 pin URL）
      const n = this.list.length;
      if (n <= 1) return;
      this.i = (this.i + delta + n) % n;
      this.meta = this.list[this.i];
      this._navDir = delta < 0 ? -1 : 1;
      /* 只有**真正的切图**才打这个点：条带的"连翻让路"看它（见 _fillStrip）。
         render() 里那个 _navAt 是给"连翻判定"用的，打开灯箱时也会被写，
         拿它当"刚切过图"会让条带在打开瞬间白等 140ms。 */
      this._lastNavAt = (global.performance && performance.now) ? performance.now() : Date.now();
      this.render();
    },

    /** 当前项已被删除：从快照移除并切到下一张（无剩余则关闭） */
    dropCurrent(meta) {
      const idx = this.list.indexOf(meta);
      if (idx < 0) return;
      this.list.splice(idx, 1);
      // 同步移除缩略图条中对应的一项（保持 children 索引与 list 对齐）
      const el = this.strip.children[idx];
      if (el && el.parentNode) el.parentNode.removeChild(el);
      /* 槽位数组必须**跟着左移**，否则 `slots[k]` 与 `list[k]` 从此错位：
         删掉第 3 张之后，条带上第 4 格会拿到第 3 张的缩略图，
         越往后越错 —— 而且因为槽位被标成 filled，错了就再也不会自愈。
         （v1.20.9 之前只挪了 list 和 DOM，没挪这个数组。） */
      if (this._stripSlots && idx < this._stripSlots.length) {
        this._stripSlots.splice(idx, 1);
        if (this._stripWant) this._stripWant.clear();   // 索引整体左移，旧位置作废
        for (let k = idx; k < this._stripSlots.length; k++) {
          const s = this._stripSlots[k];
          if (s) { s.filled = false; s.m = this.list[k] || s.m; }   // 重新取（多半是内存/磁盘命中）
        }
      }
      if (!this.list.length) { this.close(); return; }
      if (this.list.length < 2) {
        this.stripBtn.classList.add('disabled');
        if (this.cmpBtn) { this.cmpBtn.disabled = true; this.cmpBtn.classList.add('disabled'); }
      }
      this.i = idx < this.list.length ? idx : 0;  // 顺位显示“下一张”，末位则回到首张
      this.meta = this.list[this.i];
      if (this.compareOn) {
        if (this.list.length < 2) this._clearCompare();
        else if (this.cmpMeta === meta) this._loadCompare(this.meta);
      }
      this._stripCur = -1;
      this.render();
    },

    /**
     * 打开灯箱时**不要**预取附近几张的代 —— 试过，退化了。
     *
     * 想法很自然："用户快速切换时不停留，900ms 的停留预取触发不了，那就打开时就备好"。
     * 实测（v1.20.8，Downloads 15 张，冷连翻 45 次按键）：
     *   不预取 → 画面变化 32/45，松手后清晰 381ms
     *   ±3 预取 → 画面变化 22/45，松手后清晰 288ms
     * 也就是**按住时的跟手程度掉了三成**，换来的只是松手后快 90ms。
     * 而用户报的就是"快速切换慢"，按住时动不动才是他的痛点 —— 所以这条回退了。
     *
     * 这是 v1.20.5 同一个坑的第二次：**任何后台解码都会和"你正在等的那一帧"抢 CPU**，
     * 包括 requestIdleCallback（页面在连翻时并不空闲，它照样会插进来）。
     * 以后想"提前备好"之前，先量 `paints`（按住时画面变化次数），别只看松手后的耗时。
     */
    _preloadNeighbors() {
      /* 只预取紧邻的两张（上一张/下一张），不再管 ±2：
         生成一代是**重活**（24MP 约 170ms、48MP 能到 900ms 以上），同时铺开四张会把
         CPU 抢爆 —— 实测 48MP 那张从 365ms 涨到 971ms，还会把正在显示的原图读盘拖慢 6 倍。
         紧邻两张已经覆盖"连续翻页"这个主场景，隔一张的那步退回原图即可（和旧版一样快）。

         两张还分先后：**下一张**最可能是用户马上要的，排前面；上一张等空闲再备。
         `Thumbs.preloadScreen` 内部还有一条串行链，保证同一时刻只生成一代 ——
         否则两张并发同样会压到"正在等的那一帧"上。

         **必须环绕**（v1.20.9）。`nav()` 是 `(i + delta + n) % n`，在最后一张按"下一张"
         会回到第 0 张；这里原来直接取 `list[i + 1]`，在最后一张拿到 undefined 就什么
         也不做 —— 于是"第二轮"的第一张（第 0 张）从来没被预取过，而它多半已经被
         `screens` 那个 8 槽 LRU 淘汰，绕回去时只能整张解原图。
         实测（12 张 24MP、每张停 3 秒、连走两圈，两次复现）：
           普通切一张    peek=Y/1920  解 9–16ms
           绕回第 0 张   peek=N       解 144.6 / 147.6ms（natW=6000，真解原图）
         差一个数量级，而且正好落在"第二轮"的起点上 —— 用户说的"第二轮打开就很慢"
         就是这一下。预取这一步只要 3 秒，远比"停下来才补"划算。 */
      const n = this.list.length;
      if (n < 2) return;
      const dir = this._navDir === -1 ? -1 : 1;
      const i1 = (this.i + dir + n) % n;
      const iPrev = (this.i - dir + n) % n;
      const m1 = this.list[i1];
      const mPrev = this.list[iPrev];
      // 1) 按当前浏览方向优先预取下一张（1 级优先）
      if (m1 && i1 !== this.i) Thumbs.preloadScreen(m1, this._needPx(m1), true);
      // 2) 反方向相邻张仅在未命中缓存时补预取，避免多路并发重编码抢占当前帧/下一张资源
      if (mPrev && iPrev !== this.i && iPrev !== i1) {
        const wPrev = this._needPx(mPrev);
        if (!Thumbs.screenPeek || !Thumbs.screenPeek(mPrev, wPrev)) {
          Thumbs.preloadScreen(mPrev, wPrev, false);
        }
      }
    },

    /* ---------- 缩放（居中 + 尽量放大整张可见） ---------- */
    BOX_L() { return 64; },
    /** 是否处于全屏：全屏时图片贴边最大化，不留控件留白 */
    isFs() { return !!(this.el && document.fullscreenElement === this.el); },
    /** 可用区右边界：打开信息面板时让出右侧区域 */
    availX1() {
      if (this.isFs()) return global.innerWidth;   // 全屏：贴到右边缘
      return Math.max(200, global.innerWidth - 56 - (this.infoOn ? INFO_W + 30 : 0));
    },
    availW() {
      if (this.compareOn) {
        const half = Math.floor(global.innerWidth / 2);
        if (this.isFs()) return Math.max(140, half);
        return Math.max(140, this.availX1() - half - 24);
      }
      if (this.isFs()) return Math.max(140, global.innerWidth);  // 全屏：占满整宽
      return Math.max(140, this.availX1() - this.BOX_L());
    },
    availH() {
      if (this.isFs()) return Math.max(160, global.innerHeight); // 全屏：占满整高
      return Math.max(160, global.innerHeight - 150);
    },

    /**
     * 舞台几何（用于定位/居中的基准矩形）。
     * 全屏时即整个视口（图片贴边最大化）；常规时沿用 .lb-stage 实测矩形。
     */
    _stageGeom() {
      if (this.isFs()) {
        const fw = global.innerWidth, h = global.innerHeight;
        if (this.compareOn) {
          const left = Math.floor(fw / 2), w = fw - left;
          return { x: left + w / 2, y: h / 2, w, h, left, top: 0 };
        }
        return { x: fw / 2, y: h / 2, w: fw, h, left: 0, top: 0 };
      }
      const r = this.stage && this.stage.getBoundingClientRect ? this.stage.getBoundingClientRect() : null;
      const w = (r && r.width) || global.innerWidth;
      const h = (r && r.height) || global.innerHeight;
      // left/top：舞台左上角在视口里的位置。图片的包含块就是它，而 CSS transform
      // 以包含块左上角为原点 —— 所以 apply() 必须把这两个值交给 computeTransform，
      // 否则舞台一旦不与视口原点重合（Windows 标题栏把灯箱下压 34px），图片整体偏掉。
      return { x: (r ? r.left : 0) + w / 2, y: (r ? r.top : 0) + h / 2, w, h,
               left: (r ? r.left : 0), top: (r ? r.top : 0) };
    },

    /** 舞台中心 —— 一切居中计算的基准 */
    _stageC() { const g = this._stageGeom(); return { x: g.x, y: g.y }; },

    fit(animate) {
      if (!this.nw || !this.nh) return;
      const b = this._baseSize();
      // 「适应」缩放：旋转 90°/270° 时长宽互换（由 Transform 内部处理）
      this.base = T.fitScale({
        baseW: b.w, baseH: b.h, rot: this.rot,
        availW: this.availW(), availH: this.availH(),
        min: 0.05, max: MAX_FIT,
      });
      this.scale = this.base;
      // 重置平移量：图片中心与舞台中心重合 → 上下左右都居中（旋转任意角度亦然）
      this.tx = 0;
      this.ty = 0;
      if (animate) this.img.classList.add('anim');
      this.apply();
      if (animate) setTimeout(() => this.img.classList.remove('anim'), 200);
    },

    /**
     * 以视口坐标 (cx,cy) 为不动点缩放（数学见 Transform.zoomAt）。
     */
    zoomAt(f, cx, cy) {
      if (!this.nw) return;
      const c = this._stageC();
      const r = T.zoomAt(
        { scale: this.scale, tx: this.tx, ty: this.ty },
        { f: f, cx: cx, cy: cy, stageCx: c.x, stageCy: c.y, min: this.base * 0.25, max: MAX_SCALE }
      );
      if (!r.changed) return;
      this.scale = r.scale; this.tx = r.tx; this.ty = r.ty;
      this._clampPan();   // 缩小时自动回正：一旦装得下就平滑归中，不会停在半空
      this.apply();
      /* 放大到超过"代"的 1:1（scale > 1，即一个代像素要铺到一个以上 CSS 像素）时
         画面开始靠插值撑大，这时才去取原图。换 src 期间旧帧继续显示，
         换完按比例补偿 scale，屏幕上尺寸分毫不动（见 _upgradeToFull）。 */
      if (!this._full && this.scale > 1.02) this._upgradeToFull();
    },

    /**
     * 当前图片的「1× 基准尺寸」（未缩放的布局尺寸）。
     * 用 offsetWidth/offsetHeight 而非 getBoundingClientRect：后者含 scale，
     * 会把缩放重复计入。
     */
    _baseSize() {
      const w = this.img.offsetWidth || this.nw || 0;
      const h = this.img.offsetHeight || this.nh || 0;
      return { w, h };
    },

    /** 把纯几何层算出的 transform 串写入 DOM（定位/旋转/缩放数学全部在 Transform 中） */
    apply() {
      const b = this._baseSize();
      const g = this._stageGeom();
      const t = T.computeTransform({
        baseW: b.w, baseH: b.h, scale: this.scale, rot: this.rot,
        tx: this.tx, ty: this.ty, stageCx: g.x, stageCy: g.y,
        originX: g.left, originY: g.top,   // 舞台原点：transform 是相对包含块左上角的
      });
      this.img.style.transform = t.transform;
      if (this.compareOn) this._syncCompareTransform();
      this._updPct();
    },

    /* ---------- 双图对比模式（2-up） ---------- */
    toggleCompare() {
      if (!this.openFlag || this.list.length < 2) return;
      this.compareOn = !this.compareOn;
      if (this.el) this.el.classList.toggle('is-compare', this.compareOn);
      if (this.cmpBtn) {
        this.cmpBtn.classList.toggle('is-on', this.compareOn);
        this.cmpBtn.setAttribute('aria-pressed', String(this.compareOn));
      }
      if (this.compareOn) {
        this._loadCompare(this.meta);
        if (this.nw) this.fit(false);
      } else {
        this._clearCompare();
        if (this.nw) this.fit(false);
      }
    },

    /** 交换左侧参考图与右侧当前图 */
    swapCompare() {
      if (!this.openFlag || !this.compareOn || !this.cmpMeta || !this.meta) return;
      const oldCmp = this.cmpMeta;
      const oldCur = this.meta;
      if (oldCmp === oldCur) return;
      const idx = this.list.indexOf(oldCmp);
      this._loadCompare(oldCur);
      if (idx >= 0) {
        this.i = idx;
        this.meta = this.list[idx];
        this._stripCur = -1;
        this.render();
      }
    },

    _loadCompare(meta) {
      if (!meta || !this.cmpPane || !this.cmpImg) return;
      this.cmpMeta = meta;
      this.cmpPane.hidden = false;
      if (this.cmpNameEl) this.cmpNameEl.textContent = meta.name || '';
      this._syncCompareFav();
      const T = global.Thumbs;
      const cssW = this._needPx(meta);
      const rec = (!meta.bad && T && T.screenPeek) ? T.screenPeek(meta, cssW) : null;
      const url = (rec && rec.url) || (T && T.bigURL ? T.bigURL(meta, true) : '');
      const applyUrl = (u) => {
        if (!u || !this.compareOn || this.cmpMeta !== meta) return;
        if (this._cmpPinnedURL && this._cmpPinnedURL !== u && T && T.unpinURL) T.unpinURL(this._cmpPinnedURL);
        this._cmpPinnedURL = u;
        if (T && T.pinURL) T.pinURL(u);
        this._cmpNw = (rec && rec.w) || (rec && rec.tw) || meta.w || 0;
        this._cmpNh = (rec && rec.h) || (rec && rec.th) || meta.h || 0;
        this.cmpImg.classList.remove('ld');
        this.cmpImg.onload = () => {
          if (!this.compareOn || this.cmpMeta !== meta) return;
          this._cmpNw = this._cmpNw || this.cmpImg.naturalWidth || 0;
          this._cmpNh = this._cmpNh || this.cmpImg.naturalHeight || 0;
          this.cmpImg.classList.add('ld');
          this._syncCompareTransform();
        };
        this.cmpImg.src = u;
        if (this.cmpImg.complete && this.cmpImg.naturalWidth > 0) {
          this._cmpNw = this._cmpNw || this.cmpImg.naturalWidth;
          this._cmpNh = this._cmpNh || this.cmpImg.naturalHeight;
          this.cmpImg.classList.add('ld');
          this._syncCompareTransform();
        }
      };
      if (url) { applyUrl(url); return; }
      if (meta.file && global.Util && Util.isRawExt && Util.isRawExt(meta.name) && T && T.bigURLAsync) {
        T.bigURLAsync(meta).then(applyUrl);
      }
    },

    _syncCompareTransform() {
      if (!this.compareOn || !this.cmpPane || !this.cmpImg || !this.cmpMeta) return;
      const cw = this.cmpImg.offsetWidth || this._cmpNw || 0;
      const ch = this.cmpImg.offsetHeight || this._cmpNh || 0;
      if (!cw || !ch) return;
      const cmpRot = State.rotationOf ? State.rotationOf(this.cmpMeta) : 0;
      const cmpBase = T.fitScale({
        baseW: cw, baseH: ch, rot: cmpRot,
        availW: this.availW(), availH: this.availH(),
        min: 0.05, max: MAX_FIT,
      });
      const ratio = (this.cmpSync && this.base) ? (this.scale / this.base) : 1;
      const panX = this.cmpSync ? this.tx : 0;
      const panY = this.cmpSync ? this.ty : 0;
      const r = this.isFs() ? null : (this.cmpPane.getBoundingClientRect ? this.cmpPane.getBoundingClientRect() : null);
      const fw = global.innerWidth, fh = global.innerHeight;
      const cg = this.isFs()
        ? { x: Math.floor(fw / 2) / 2, y: fh / 2, left: 0, top: 0 }
        : {
            x: (r ? r.left : 0) + ((r && r.width) || Math.floor(fw / 2)) / 2,
            y: (r ? r.top : 0) + ((r && r.height) || fh) / 2,
            left: r ? r.left : 0,
            top: r ? r.top : 0,
          };
      const t = T.computeTransform({
        baseW: cw, baseH: ch, scale: cmpBase * ratio, rot: cmpRot,
        tx: panX, ty: panY, stageCx: cg.x, stageCy: cg.y,
        originX: cg.left, originY: cg.top,
      });
      this.cmpImg.style.transform = t.transform;
    },

    /** 切换双图对比时是否同步缩放与平移 */
    toggleCompareSync() {
      if (!this.openFlag || !this.compareOn) return;
      this.cmpSync = !this.cmpSync;
      if (this.cmpSyncBtn) {
        this.cmpSyncBtn.classList.toggle('is-on', this.cmpSync);
        this.cmpSyncBtn.setAttribute('aria-pressed', String(this.cmpSync));
      }
      this._syncCompareTransform();
    },

    _clearCompare() {
      this.compareOn = false;
      this.cmpSync = true;
      if (this.cmpSyncBtn) {
        this.cmpSyncBtn.classList.add('is-on');
        this.cmpSyncBtn.setAttribute('aria-pressed', 'true');
      }
      this.cmpMeta = null;
      this._cmpNw = 0;
      this._cmpNh = 0;
      if (this.el) this.el.classList.remove('is-compare');
      if (this.cmpBtn) {
        this.cmpBtn.classList.remove('is-on');
        this.cmpBtn.setAttribute('aria-pressed', 'false');
      }
      if (this.cmpPane) this.cmpPane.hidden = true;
      if (this.cmpImg) {
        this.cmpImg.classList.remove('ld');
        this.cmpImg.removeAttribute('src');
        this.cmpImg.style.transform = '';
      }
      if (this._cmpPinnedURL && global.Thumbs && global.Thumbs.unpinURL) {
        global.Thumbs.unpinURL(this._cmpPinnedURL);
      }
      this._cmpPinnedURL = null;
    },

    /** 切换并同步左侧对比参考图的收藏状态 */
    toggleCompareFav() {
      if (!this.compareOn || !this.cmpMeta) return;
      State.toggleFav(this.cmpMeta.id);
      this._syncCompareFav();
      if (this.meta === this.cmpMeta && this.favBtn) {
        const on = State.isFav(this.meta.id);
        this.favBtn.classList.toggle('is-fav', on);
        this.favBtn.innerHTML = Util.icon(on ? 'i-star-fill' : 'i-star');
        this.favBtn.setAttribute('aria-pressed', String(on));
      }
    },

    _syncCompareFav() {
      if (!this.cmpFavBtn || !this.cmpMeta) return;
      const on = State.isFav(this.cmpMeta.id);
      this.cmpFavBtn.classList.toggle('is-fav', on);
      this.cmpFavBtn.innerHTML = Util.icon(on ? 'i-star-fill' : 'i-star');
      this.cmpFavBtn.setAttribute('aria-pressed', String(on));
    },

    /** 当前图片显示中心（舞台坐标系）；未平移时即舞台中心 */
    _center() {
      const g = this._stageGeom();
      return { x: g.x + this.tx, y: g.y + this.ty };
    },

    /** 当前旋转后图片占用的显示包围盒（与 apply 同源：_baseSize） */
    _imgRect() {
      const b = this._baseSize();
      const g = this._stageGeom();
      return T.displayBox({
        baseW: b.w, baseH: b.h, scale: this.scale, rot: this.rot,
        tx: this.tx, ty: this.ty, stageCx: g.x, stageCy: g.y,
      });
    },

    /** 图片是否大于舞台（任一边超出）。仅用于状态判断，不作拖动门槛 */
    _canPan() {
      if (!this.nw) return false;
      const g = this._stageGeom();
      return T.canPan(this._imgRect(), g.w, g.h);
    },

    /* ---------- 旋转 ---------- */
    rotate(dir) {
      if (!this.openFlag || !this.nw) return;
      const next = (this.rot + dir * 90 + 360) % 360;
      // P1-4：写回状态层（按文件路径持久化），下次打开仍是这个朝向
      if (this.meta && State.setRotation) State.setRotation(this.meta, next);
      this.rot = State.rotationOf && this.meta ? State.rotationOf(this.meta) : next;
      // 旋转后按新朝向重新“适应”，保证整图可见且严格居中（fit 会复位平移量）
      this.img.classList.add('anim');
      this.fit(false);
      setTimeout(() => this.img.classList.remove('anim'), 200);
      if (this._hintRot !== this.rot) {
        this._hintRot = this.rot;
        if (global.App && App.toast) App.toast(this.rot ? `已旋转 ${this.rot}°（已记住）` : '已恢复原始朝向');
      }
    },

    /** 清除当前图片的旋转记录（快捷键 Shift+R），回到原始朝向 */
    resetRot() {
      if (!this.openFlag || !this.nw || !this.meta) return;
      if (!State.rotationOf(this.meta)) return;
      State.setRotation(this.meta, 0);
      this.rot = 0;
      this._hintRot = -1;
      this.img.classList.add('anim');
      this.fit(false);
      setTimeout(() => this.img.classList.remove('anim'), 200);
      if (global.App && App.toast) App.toast('已恢复原始朝向');
    },

    /* ---------- 滚轮功能切换（缩放 / 切换图片） ---------- */
    toggleWheel() {
      this.wheelMode = this.wheelMode === 'zoom' ? 'nav' : 'zoom';
      this._setWheelUI();
    },
    _setWheelUI() {
      if (!this.wheelBtn) return;
      const nav = this.wheelMode === 'nav';
      this.wheelBtn.innerHTML = Util.icon(nav ? 'i-arrows-h' : 'i-wheel');
      this.wheelBtn.title = nav
        ? '滚轮：切换上/下一张（点击切换为缩放）'
        : '滚轮：缩放图片（点击切换为切换图片）';
      this.wheelBtn.setAttribute('aria-label', nav ? '滚轮模式：切换图片' : '滚轮模式：缩放');
      this.wheelBtn.classList.toggle('is-on', nav);
    },

    toggleScale(e) {
      const cx = e ? e.clientX : global.innerWidth / 2;
      const cy = e ? e.clientY : global.innerHeight / 2;
      if (this.scale > this.base * 1.02) { this.fit(true); return; }
      const one = this._oneToOne();
      if (this.base > one) {
        // 图比舞台小：适应时已经被放大（base 超过 1:1）→ 在「适应」与「100%」之间切换
        const cur1 = Math.abs(this.scale - one) < one * 0.02;
        const t = cur1 ? this.base : one;
        this.zoomAt(t / this.scale, cx, cy);
      } else {
        const target = Math.max(one, this.base * 2);
        this.zoomAt(target / this.scale, cx, cy);
      }
    },

    _updPct() {
      /* 百分比一律相对**原图**：屏幕上那张可能是缩小过的"代"，
         直接拿 scale 报数会在换原图时突然从 49% 跳到 16%。 */
      const k = this.origW && this.nw ? this.nw / this.origW : 1;
      this.pctEl.textContent = Math.round(this.scale * k * 100) + '%';
    },

    /** 「原图 1:1」对应的 scale（屏幕上那张是缩小代时要放大 origW/nw 倍） */
    _oneToOne() { return this.origW && this.nw ? this.origW / this.nw : 1; },

    /**
     * 把平移量夹回合法范围（约束数学见 Transform.clampPan）。
     * freeLimit = 半屏：小图可自由拖动，但不会被拖出视野。
     */
    _clampPan() {
      if (!this.nw) return;
      const g = this._stageGeom();
      const r = T.clampPan(
        { tx: this.tx, ty: this.ty },
        { box: this._imgRect(), stageW: g.w, stageH: g.h, freeLimit: global.innerHeight * 0.5 }
      );
      this.tx = r.tx; this.ty = r.ty;
    },

    /* ---------- 指针交互 ---------- */
    _pd(e) {
      if (e.button !== 0) return;
      this.dragging = true; this.moved = false;
      this.lastX = e.clientX; this.lastY = e.clientY;
      if (this.img.setPointerCapture) {
        try { this.img.setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
      }
      // 任意倍率都可拖动：光标准确反馈为「抓取」态
      this.stage.classList.add('grabbing');
      e.preventDefault();
    },
    _pm(e) {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
      this.lastX = e.clientX; this.lastY = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 2) this.moved = true;
      this.tx += dx; this.ty += dy;
      this._clampPan();
      this.apply();
    },
    _pu() {
      if (!this.dragging) return;
      this.dragging = false;
      this.stage.classList.remove('grabbing');
    },
    _wheel(e) {
      if (!this.openFlag) return;
      e.preventDefault();
      // 触控板双指捏合：浏览器会把捏合手势合成为「带 ctrlKey 的 wheel 事件」。
      // 捏合在任何滚轮模式下都应当是缩放（它是明确的缩放手势，不该被 nav 模式劫持）。
      // 用指数映射保证连续、平滑，并按事件夹取幅度以防设备给出极端 delta。
      if (e.ctrlKey) {
        const k = Math.exp(-e.deltaY * 0.012);
        this.zoomAt(Util.clamp(k, 0.6, 1.67), e.clientX, e.clientY);
        return;
      }
      if (this.wheelMode === 'nav') {
        if (this.list.length < 2) return;
        this.nav(e.deltaY < 0 ? -1 : 1);
      } else {
        this.zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
      }
    },

    /* ---------- 触摸屏双指缩放 ---------- */
    _pinchDist(t) {
      const dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    },
    _pinchMid(t) {
      return { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
    },
    _tstart(e) {
      if (!this.openFlag) return;
      if (e.touches.length === 2) {
        // 第二根手指落下：立刻中止可能已开始的单指拖动，改走双指缩放
        this.dragging = false;
        this.stage.classList.remove('grabbing');
        this._pinch = this._pinchDist(e.touches);
        e.preventDefault();
      }
    },
    _tmove(e) {
      if (!this.openFlag || e.touches.length !== 2 || !this._pinch) return;
      e.preventDefault();
      const d = this._pinchDist(e.touches);
      if (!d) return;
      const k = d / this._pinch;
      this._pinch = d;
      // 与捏合中心为不动点，手指下的内容保持不动（复用同一条 zoomAt 公式）
      const c = this._pinchMid(e.touches);
      this.zoomAt(Util.clamp(k, 0.5, 2), c.x, c.y);
    },
    _tend(e) {
      if (!e.touches || e.touches.length < 2) this._pinch = 0;
    },

    /* ---------- 沉浸式活动检测（光标 / 控件显现与自动隐藏） ---------- */
    _isOverControls() {
      if (this._overUi) return true;
      const el = this.el;
      if (!el) return false;
      // .lb-hud 本体为 pointer-events: none，停在文件名与右侧按钮之间的空隙时也应视为悬停在控件区内
      const pt = this._lastPt;
      if (pt && el.classList.contains('fs-bottom') && el.querySelector) {
        const hud = el.querySelector('.lb-hud');
        if (hud && hud.getBoundingClientRect) {
          const r = hud.getBoundingClientRect();
          if (r.width > 0 && pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom) return true;
        }
      }
      if (!el.querySelector) return false;
      try {
        return !!el.querySelector('.lb-hud:hover, .lb-nav:hover, .lb-close:hover, .lb-strip:hover, .lb-info:hover');
      } catch (err) { return false; }
    },

    _fsActivity(e) {
      if (!this.openFlag) return;
      const el = this.el;
      el.classList.remove('fs-idle');
      if (e) {
        const W = global.innerWidth, H = global.innerHeight;
        const x = e.clientX, y = e.clientY;
        this._lastPt = (typeof x === 'number' && typeof y === 'number') ? { x, y } : null;
        const tgt = e.target && e.target.closest ? e.target : null;
        this._overUi = !!(tgt && tgt.closest('.lb-hud, .lb-nav, .lb-close, .lb-strip, .lb-info'));
        const bottomEdge = this.stripOn ? 184 : 160;
        // 鼠标位于热区或直接停在控件按钮本身时保持该处控件显现
        el.classList.toggle('fs-top', y <= 96 || !!(tgt && tgt.closest('.lb-close')));
        el.classList.toggle('fs-left', (x <= 112 && y > 96) || !!(tgt && tgt.closest('.lb-prev')));
        el.classList.toggle('fs-right', (x >= W - 112 && y > 96) || !!(tgt && tgt.closest('.lb-next')));
        el.classList.toggle('fs-bottom', y >= H - bottomEdge || !!(tgt && tgt.closest('.lb-hud, .lb-strip')));
      }
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        if (this._isOverControls()) return;
        el.classList.add('fs-idle');
      }, this.IDLE_MS);
    },

    /* ---------- 收藏 ---------- */
    toggleFav() {
      const on = State.toggleFav(this.meta.id);
      this.favBtn.classList.toggle('is-fav', on);
      this.favBtn.innerHTML = Util.icon(on ? 'i-star-fill' : 'i-star');
      this.favBtn.setAttribute('aria-pressed', String(on));
      if (this.compareOn && this.cmpMeta === this.meta) this._syncCompareFav();
      this._updateStripSel();
      this._checkStripEnd();
    },

    /* ---------- 信息面板 ---------- */
    toggleInfo() {
      if (!this.openFlag) return;
      this.infoOn = !this.infoOn;
      if (this.infoPane) this.infoPane.hidden = !this.infoOn;
      this.el.classList.toggle('with-info', this.infoOn);
      if (this.infoBtn) {
        this.infoBtn.classList.toggle('is-on', this.infoOn);
        this.infoBtn.setAttribute('aria-pressed', String(this.infoOn));
      }
      if (this.infoOn) this._renderInfo();
      if (this.nw) this.fit(true);
    },

    _renderInfo() {
      const body = this.infoBody;
      const meta = this.meta;
      if (!body || !meta) return;

      if (!meta._exifP) {
        const p = meta.bad
          ? Promise.resolve(null)
          : global.Exif.parse(meta).catch(() => null);
        meta._exifP = p;
        p.then((r) => {
          meta._exif = r && r.ok ? r : null;
          meta._exifDone = true;
          if (this.infoOn && this.meta === meta) this._renderInfo();
        });
      }

      const dim = (meta.w && meta.h)
        ? meta.w + ' × ' + meta.h + ' px'
        : (meta._exif && meta._exif.pxW ? meta._exif.pxW + ' × ' + meta._exif.pxH + ' px' : '读取中…');
      const rows = [];
      rows.push(['文件', meta.name]);
      rows.push(['尺寸', dim]);
      rows.push(['大小', Util.fmtBytes(meta.size)]);
      if (meta.lastModified) rows.push(['修改时间', Util.fmtDate(meta.lastModified)]);
      const ex = meta._exif;
      if (ex) {
        if (ex.ts) rows.push(['拍摄时间', Util.fmtDate(ex.ts)]);
        const cam = [ex.make, ex.model].filter(Boolean).join(' ');
        if (cam) rows.push(['相机', cam]);
        if (ex.lens) rows.push(['镜头', ex.lens]);
        const par = [];
        if (ex.focal) par.push(this._fmtFocal(ex.focal));
        if (ex.fnum) par.push('ƒ/' + this._fmtNum(ex.fnum, 1));
        if (ex.exposure) par.push(this._fmtExp(ex.exposure));
        if (ex.iso) par.push('ISO ' + ex.iso);
        if (par.length) rows.push(['曝光', par.join(' · ')]);
        if (ex.gps) rows.push(['位置', ex.gps.lat.toFixed(6) + ', ' + ex.gps.lon.toFixed(6)]);
      }
      let html = '<h4>图片信息</h4>';
      for (const [k, v] of rows) {
        html += '<div class="lb-info-row"><span class="lb-info-k">' + Util.esc(k) + '</span><span class="lb-info-v">' + Util.esc(String(v)) + '</span></div>';
      }
      if (!ex) {
        const note = meta._exifDone
          ? '该文件不含可读的 EXIF 元数据'
          : '正在读取元数据…';
        html += '<div class="lb-info-note">' + note + '</div>';
      }
      body.innerHTML = html;
    },

    _fmtNum(v, dp) {
      const f = Number(v);
      if (!isFinite(f)) return '';
      const s = f.toFixed(dp);
      return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
    },
    _fmtFocal(v) { return this._fmtNum(v, 1) + ' mm'; },
    _fmtExp(s) {
      if (!(s > 0)) return '';
      const inv = 1 / s;
      const r = Math.round(inv);
      if (Math.abs(inv - r) < 0.02 && r <= 4000) return '1/' + r + ' s';
      return (s >= 10 ? Math.round(s) : Math.round(s * 100) / 100) + ' s';
    },

    /* ---------- 缩略图条 ---------- */
    _buildStrip() {
      this.strip.textContent = '';
      if (this._stripT) { clearTimeout(this._stripT); this._stripT = 0; }
      const n = this.list.length;
      if (n < 2) { this.stripBtn.classList.add('disabled'); this._stripSlots = null; return; }
      this.stripBtn.classList.remove('disabled');
      // 超长列表条带截断，保证打开开销可接受
      const shown = Math.min(n, 1200);
      /* 分两段：先**同步**把 DOM 建完（很快，纯 createElement），
         缩略图另外**分批**填 —— 原来是一个循环里直接调 1200 次 `thumbURL`，
         等于打开灯箱的瞬间同时发起 1200 份「解码原图 + 缩放 + 编码」，
         把主线程和 CPU 一起打满，紧接着的第一次切图就被拖慢（v1.20.8）。 */
      const slots = new Array(shown);
      const frag = document.createDocumentFragment();
      for (let k = 0; k < shown; k++) {
        const m = this.list[k];
        const b = document.createElement('button');
        b.className = 'lb-strip-item';
        b.setAttribute('aria-label', m.name);
        b.title = m.name;
        const ic = document.createElement('span');
        ic.className = 'tile-err-ic';
        ic.style.cssText = 'position:absolute;inset:0;margin:auto;width:15px;height:15px;';
        let img = null;
        if (!m.bad) {
          img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          img.decoding = 'async';
          b.appendChild(img);
        }
        b.appendChild(ic);
        b.addEventListener('click', () => {
          const idx = this.list.indexOf(m);
          if (idx < 0) return;
          this.i = idx; this.meta = m;
          this._lastNavAt = (global.performance && performance.now) ? performance.now() : Date.now();
          this.render();
          b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: Util.scrollBehavior() });
        });
        b._idx = k;
        frag.appendChild(b);
        slots[k] = { b: b, ic: ic, img: img, m: m };
      }
      this.strip.appendChild(frag);
      this._stripSlots = slots;
      this._stripGen = (this._stripGen || 0) + 1;   // 世代：旧世代的在途结果不再回写
      this._stripBusy = 0;
      this._stripCur = -1;
      this._stripWant = new Set();      // 本窗口内"想要"的槽位（按需扩展）
      this._updateStripSel();
      this._checkStripEnd();
      this._fillStrip();
    },

    /* ---------- 条带缩略图：有背压的按需填充 ----------
       旧实现：每批 6 个请求，setTimeout(...,0) 接着发下一批，**不等上一批完成**。
       两个后果：
         ① 没有背压 —— 1200 个槽位在几十毫秒内全部发起，等于同时排 1200 份
            「读盘 + 解码 + 编码」，把解码槽和主线程一起打满；
         ② 不分远近 —— 1000 张的目录里，用户只看第一张，也要为全部 1000 张
            各读一遍文件（实测 3 秒内已解 98 张、填了 119 个槽位，而且还会继续）。

       现在：
         · **背压**：同时最多 STRIP_CONC 个在途，回来一个才发下一个；
         · **按需**：只填"当前张 ± STRIP_WIN"这个窗口 + 条带此刻**真正可见**的那一段，
           用户翻到别处 / 滚到别处时窗口跟着走；
         · **优先**：距离 0（当前张）走 0 级、1（邻张）走 1 级、近处 2 级、远处 3 级后台
           （分级见 thumb.js 的调度器注释）；
         · **连翻让路**：两次切图间隔 < 120ms（按住方向键）时暂停发新请求，
           免得条带填充去抢"你正在等的那一帧"；
         · **条带收起时不填**：看不见的东西不值得解码（按 H 展开时才开工）。 */
    _stripWin() { return 30; },

    /** 启动/续跑填充：一直补到"在途数 = STRIP_CONC"为止，回来一个再补一个 */
    _fillStrip() {
      if (!this.openFlag) return;
      const slots = this._stripSlots;
      if (!slots || !slots.length) return;
      if (this.strip.hidden) return;                     // 条带收起：不填
      /* 连翻期间不发新请求：此刻 CPU 应该全给"当前这一张"。
         判据是**真正的切图**（nav / 点条带），不是每次 render —— 打开灯箱时的
         首次 render 也走 render()，拿它当"刚切过图"会让条带白等 140ms。
         用一个定时器延后重试，而不是每次 nav 都新起一条链。 */
      const nowMs = (global.performance && performance.now) ? performance.now() : Date.now();
      if (nowMs - (this._lastNavAt || 0) < 120) {
        if (this._stripT) clearTimeout(this._stripT);
        this._stripT = setTimeout(() => { this._stripT = 0; this._fillStrip(); }, 140);
        return;
      }
      while (this._stripBusy < STRIP_CONC) {
        const k = this._nextStripSlot();
        if (k < 0) return;
        this._issueStrip(k);
      }
    },

    /** 发一个条带缩略图请求（背压计数 + 世代校验都在这里） */
    _issueStrip(k) {
      const slots = this._stripSlots;
      const s = slots && slots[k];
      if (!s || !s.img || s.filled) return;
      s.filled = true;
      const d = Math.abs(k - this.i);
      const prio = d === 0 ? 0 : (d === 1 ? 1 : (d <= 6 ? 2 : 3));
      const gen = this._stripGen;
      this._stripBusy++;
      const m = this.list[k] || s.m;   // 以 list 为准（删图后槽位与 list 已重新对齐）
      Thumbs.thumbURL(m, 148, prio).then((url) => {
        /* 期间条带被重建/关闭过（gen 变了）→ 这一份结果作废，也别去改 DOM */
        if (gen !== this._stripGen) return;
        if (url && s.b && s.b.isConnected) { s.img.src = url; s.ic.remove(); }
      }).catch(() => {}).then(() => {
        if (gen !== this._stripGen) return;              // 旧世代的计数不再回写
        this._stripBusy--;
        if (this.openFlag) this._fillStrip();
      });
    },

    /** 下一个该填的槽位：可见区优先，其次离当前张由近及远 */
    _nextStripSlot() {
      const slots = this._stripSlots;
      if (!slots || !slots.length) return -1;
      const n = slots.length;
      const usable = (k) => { const s = slots[k]; return !!s && !!s.img && !s.filled; };
      /* ① 先补"此刻真在条带视口里"的槽位 —— 用户把条带滚到哪儿就填哪儿。
         顺手把已填/已无 img 的项从 _stripWant 里剔掉（否则集合只增不减）。 */
      let best = -1, bestD = Infinity;
      for (const k of this._stripWant) {
        if (!usable(k)) { this._stripWant.delete(k); continue; }
        const d = Math.abs(k - this.i);
        if (d < bestD || (d === bestD && k < best)) { best = k; bestD = d; }
      }
      if (best >= 0) return best;
      /* ② 否则按"离当前张由近及远"补窗口（先左后右，和视觉上的接近程度一致） */
      const win = this._stripWin();
      const lo = Math.max(0, this.i - win);
      const hi = Math.min(n - 1, this.i + win);
      for (let d = 0; d <= win; d++) {
        const a = this.i - d, b = this.i + d;
        if (a >= lo && a < n && usable(a)) return a;
        if (d && b <= hi && b < n && usable(b)) return b;
      }
      return -1;
    },

    /** 条带被滚动到别处：把那里的槽位也纳入窗口（否则远端永远是空白） */
    _fillStripVisible() {
      const slots = this._stripSlots;
      if (!slots || !slots.length || this.strip.hidden) return;
      const el = this.strip;
      const avg = el.scrollWidth / slots.length || 64;
      const first = Math.max(0, Math.floor(el.scrollLeft / avg) - 4);
      const last = Math.min(slots.length - 1, Math.ceil((el.scrollLeft + el.clientWidth) / avg) + 4);
      let added = false;
      for (let k = first; k <= last; k++) {
        const s = slots[k];
        if (s && s.img && !s.filled && !this._stripWant.has(k)) { this._stripWant.add(k); added = true; }
      }
      if (added) this._fillStrip();
    },

    _updateStripSel() {
      const items = this.strip.children;
      if (this._stripCur >= 0 && this._stripCur < items.length) {
        items[this._stripCur].classList.remove('is-cur');
      } else {
        for (let k = 0; k < items.length; k++) {
          const el = items[k];
          el.classList.toggle('is-cur', k === this.i);
          const m = this.list[k];
          el.classList.toggle('is-fav', !!m && State.isFav(m.id));
        }
      }
      const cur = items[this.i];
      if (cur) {
        cur.classList.add('is-cur');
        const m = this.list[this.i];
        cur.classList.toggle('is-fav', !!m && State.isFav(m.id));
        if (this.openFlag && this.strip.hidden === false) {
          const raf = global.requestAnimationFrame || ((fn) => fn());
          const targetIdx = this.i;
          raf(() => {
            if (!this.openFlag || this.strip.hidden || this.i !== targetIdx) return;
            cur.scrollIntoView({ inline: 'center', block: 'nearest', behavior: Util.scrollBehavior() });
            this._checkStripEnd();
          });
        }
      }
      this._stripCur = this.i;
    },

    toggleStrip() {
      this.stripOn = !this.stripOn;
      this.strip.hidden = !this.stripOn;
      this.el.classList.toggle('with-strip', this.stripOn);
      this.stripBtn.classList.toggle('is-on', this.stripOn);
      if (this.stripOn) { this._updateStripSel(); this._checkStripEnd(); this._fillStrip(); }
    },

    /** 检测缩略图条是否滚到最右端，切换 strip-at-end 类 */
    _checkStripEnd() {
      const el = this.strip;
      if (!el || el.hidden) return;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
      this.el.classList.toggle('strip-at-end', atEnd);
    },

    /* ---------- 键盘 ---------- */
    _key(e) {
      if (!this.openFlag) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      switch (e.key) {
        case 'ArrowLeft': case 'a': case 'A': e.preventDefault(); this.nav(-1); break;
        case 'ArrowRight': case 'd': case 'D': e.preventDefault(); this.nav(1); break;
        case ' ': e.preventDefault(); this.nav(1); break;
        case 'Escape': e.preventDefault(); this.close(); break;
        case 'f': case 'F': this.toggleFav(); break;
        case 'i': case 'I': this.toggleInfo(); break;
        case 'h': case 'H': this.toggleStrip(); break;
        case 'c': case 'C': this.toggleCompare(); break;
        case 's': case 'S': if (this.compareOn) this.toggleCompareSync(); break;
        case 'x': case 'X': if (this.compareOn) this.swapCompare(); break;
        case 'p': case 'P': this.togglePlay(); break;
        case 'r': case 'R': this.rotate(e.shiftKey ? -1 : 1); break;
        /* Delete / Backspace：删除当前这张。按钮的 title 一直写着「删除（Delete）」，
           但这里从来没有这个分支 —— 承诺的快捷键其实不存在。 */
        case 'Delete': case 'Backspace':
          e.preventDefault();
          if (this.onDelete && this.meta) this.onDelete(this.meta);
          break;
        case 'z': case 'Z': this.resetRot(); break;   // 清除这张图的旋转记录（P1-4）
        case 'w': case 'W': this.toggleWheel(); break;
        case '+': case '=': e.preventDefault(); { const c = this._center(); this.zoomAt(1.4, c.x, c.y); } break;
        case '-': case '_': e.preventDefault(); { const c = this._center(); this.zoomAt(1 / 1.4, c.x, c.y); } break;
        case '0': this.fit(true); break;
      }
    },
  };

  global.Lightbox = Lightbox;
})(window);
