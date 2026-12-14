// 벌칙 블록: 비밀번호를 틀리면 정해진 시간 동안 버텨야 하는 블록 낙하 게임.
// 블록이 꼭대기에 닿으면 시간이 처음부터 다시 시작된다. 외부 라이브러리 없음.
(function () {
  'use strict';

  var COLS = 10, ROWS = 20, CELL = 24;

  // 4칸 조각 7개 + 3칸 조각 2개 (3칸 조각이 섞여 조금 덜 가혹하다)
  var PIECES = [
    { color: '#5b7fd6', cells: [[1, 1, 1, 1]] },
    { color: '#d9a441', cells: [[1, 1], [1, 1]] },
    { color: '#9a6cc4', cells: [[0, 1, 0], [1, 1, 1]] },
    { color: '#4fa772', cells: [[0, 1, 1], [1, 1, 0]] },
    { color: '#d0605e', cells: [[1, 1, 0], [0, 1, 1]] },
    { color: '#3f93b8', cells: [[1, 0, 0], [1, 1, 1]] },
    { color: '#d98245', cells: [[0, 0, 1], [1, 1, 1]] },
    { color: '#3aa8a0', cells: [[1, 1, 1]] },
    { color: '#8a94a6', cells: [[1, 0], [1, 1]] }
  ];

  function rotateCW(m) {
    var h = m.length, w = m[0].length, out = [];
    for (var x = 0; x < w; x++) {
      out.push([]);
      for (var y = h - 1; y >= 0; y--) out[x].push(m[y][x]);
    }
    return out;
  }

  function emptyBoard() {
    var b = [];
    for (var y = 0; y < ROWS; y++) { b.push(new Array(COLS).fill(null)); }
    return b;
  }

  function fmt(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  /**
   * opts: { board, next: canvas, timer, progress, stats, message: 요소,
   *         durationMs, onSurvive() }
   */
  function create(opts) {
    var ctx = opts.board.getContext('2d');
    var nctx = opts.next.getContext('2d');
    var duration = opts.durationMs || 5 * 60 * 1000;
    var board, cur, next, bag = [], elapsed, acc, lines, deaths = 0, running = false, last = 0, raf = 0;

    function takePiece() {
      if (!bag.length) {
        bag = PIECES.map(function (p, i) { return i; });
        for (var i = bag.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1)), t = bag[i]; bag[i] = bag[j]; bag[j] = t;
        }
      }
      var p = PIECES[bag.pop()];
      return { color: p.color, cells: p.cells };
    }

    function spawn() {
      cur = next || takePiece();
      next = takePiece();
      cur.x = Math.floor((COLS - cur.cells[0].length) / 2);
      cur.y = 0;
      drawNext();
      if (collides(cur.cells, cur.x, cur.y)) gameOver();
    }

    function collides(cells, px, py) {
      for (var y = 0; y < cells.length; y++) {
        for (var x = 0; x < cells[y].length; x++) {
          if (!cells[y][x]) continue;
          var bx = px + x, by = py + y;
          if (bx < 0 || bx >= COLS || by >= ROWS) return true;
          if (by >= 0 && board[by][bx]) return true;
        }
      }
      return false;
    }

    function move(dx, dy) {
      if (collides(cur.cells, cur.x + dx, cur.y + dy)) return false;
      cur.x += dx; cur.y += dy;
      return true;
    }

    function rotate() {
      var r = rotateCW(cur.cells);
      var kicks = [0, -1, 1, -2, 2];
      for (var i = 0; i < kicks.length; i++) {
        if (!collides(r, cur.x + kicks[i], cur.y)) { cur.cells = r; cur.x += kicks[i]; return; }
      }
    }

    function lock() {
      cur.cells.forEach(function (row, y) {
        row.forEach(function (v, x) { if (v && cur.y + y >= 0) board[cur.y + y][cur.x + x] = cur.color; });
      });
      var cleared = 0;
      for (var y = ROWS - 1; y >= 0; y--) {
        if (board[y].every(Boolean)) {
          board.splice(y, 1);
          board.unshift(new Array(COLS).fill(null));
          cleared++; y++;
        }
      }
      lines += cleared;
      spawn();
    }

    function hardDrop() {
      while (move(0, 1)) { /* 끝까지 */ }
      lock();
      acc = 0;
    }

    function gameOver() {
      deaths++;
      say('블록이 꼭대기에 닿았습니다. 5분을 처음부터 다시 버티세요! (실패 ' + deaths + '회)', 'error');
      reset();
    }

    function reset() {
      board = emptyBoard();
      elapsed = 0; acc = 0; lines = 0;
      next = null;
      spawn();
    }

    function interval() {
      // 1분마다 조금씩 빨라진다: 700ms → 최저 450ms
      return Math.max(450, 700 - Math.floor(elapsed / 60000) * 60);
    }

    function say(text, kind) {
      if (!opts.message) return;
      opts.message.hidden = !text;
      opts.message.textContent = text || '';
      opts.message.className = 'msg ' + (kind || 'info');
    }

    // ----- 그리기 -----
    function cell(c, x, y, color, size, alpha) {
      c.globalAlpha = alpha || 1;
      c.fillStyle = color;
      c.fillRect(x * size + 1, y * size + 1, size - 2, size - 2);
      c.globalAlpha = 1;
    }

    function draw() {
      ctx.fillStyle = '#1f2430';
      ctx.fillRect(0, 0, COLS * CELL, ROWS * CELL);
      ctx.strokeStyle = 'rgba(255,255,255,0.04)';
      for (var gx = 1; gx < COLS; gx++) { ctx.beginPath(); ctx.moveTo(gx * CELL, 0); ctx.lineTo(gx * CELL, ROWS * CELL); ctx.stroke(); }
      for (var gy = 1; gy < ROWS; gy++) { ctx.beginPath(); ctx.moveTo(0, gy * CELL); ctx.lineTo(COLS * CELL, gy * CELL); ctx.stroke(); }

      for (var y = 0; y < ROWS; y++) for (var x = 0; x < COLS; x++) if (board[y][x]) cell(ctx, x, y, board[y][x], CELL);

      // 떨어질 자리 미리보기
      var gyDrop = cur.y;
      while (!collides(cur.cells, cur.x, gyDrop + 1)) gyDrop++;
      cur.cells.forEach(function (row, ry) {
        row.forEach(function (v, rx) { if (v) cell(ctx, cur.x + rx, gyDrop + ry, cur.color, CELL, 0.25); });
      });
      cur.cells.forEach(function (row, ry) {
        row.forEach(function (v, rx) { if (v && cur.y + ry >= 0) cell(ctx, cur.x + rx, cur.y + ry, cur.color, CELL); });
      });

      var remain = duration - elapsed;
      opts.timer.textContent = fmt(remain);
      opts.progress.style.width = Math.min(100, (elapsed / duration) * 100) + '%';
      opts.stats.textContent = '지운 줄 ' + lines + ' · 실패 ' + deaths + '회';
    }

    function drawNext() {
      var size = 20, w = opts.next.width, h = opts.next.height;
      nctx.fillStyle = '#1f2430';
      nctx.fillRect(0, 0, w, h);
      var cw = next.cells[0].length, ch = next.cells.length;
      var ox = (w - cw * size) / 2, oy = (h - ch * size) / 2;
      next.cells.forEach(function (row, y) {
        row.forEach(function (v, x) {
          if (!v) return;
          nctx.fillStyle = next.color;
          nctx.fillRect(ox + x * size + 1, oy + y * size + 1, size - 2, size - 2);
        });
      });
    }

    // ----- 진행 -----
    function frame(t) {
      if (!running) return;
      var dt = Math.min(100, t - last);  // 탭 전환 등으로 크게 튀는 시간은 버린다
      last = t;
      if (!document.hidden) {           // 화면을 안 보는 동안은 시간이 흐르지 않는다
        elapsed += dt;
        acc += dt;
        if (acc >= interval()) {
          acc = 0;
          if (!move(0, 1)) lock();
        }
        if (elapsed >= duration) { finish(); return; }
      }
      draw();
      raf = requestAnimationFrame(frame);
    }

    function finish() {
      stop();
      draw();
      if (opts.onSurvive) opts.onSurvive({ lines: lines, deaths: deaths });
    }

    var KEYS = {
      ArrowLeft: function () { move(-1, 0); },
      ArrowRight: function () { move(1, 0); },
      ArrowDown: function () { if (!move(0, 1)) lock(); acc = 0; },
      ArrowUp: rotate,
      x: rotate,
      X: rotate,
      ' ': hardDrop
    };

    function onKey(e) {
      if (!running) return;
      var fn = KEYS[e.key];
      if (!fn) return;
      e.preventDefault();
      fn();
      draw();
    }

    function act(name) {
      if (!running) return;
      ({ left: KEYS.ArrowLeft, right: KEYS.ArrowRight, down: KEYS.ArrowDown, rotate: rotate, drop: hardDrop })[name]();
      draw();
    }

    function start() {
      reset();
      say('');
      running = true;
      window.addEventListener('keydown', onKey);
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
    }

    return { start: start, stop: stop, act: act };
  }

  window.PenaltyGame = { create: create };
})();
