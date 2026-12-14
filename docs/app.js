// 팀 예산관리 화면 로직. 외부 라이브러리 없음.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var state = { meta: null, list: [], editingId: null };

  // ===== API =====
  // POST + text/plain: CORS 사전 요청(preflight)이 생기지 않아 Apps Script 가 받을 수 있다.
  // 사용자 정의 헤더를 추가하지 말 것.
  function api(action, payload) {
    if (!window.WEBAPP_URL) return Promise.reject(new Error('config.js 에 WEBAPP_URL 이 없습니다.'));
    return fetch(window.WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, payload: payload || {} })
    })
      .then(function (r) {
        if (!r.ok) throw new Error('서버 응답 오류 (' + r.status + ')');
        return r.json();
      })
      .then(function (res) {
        if (!res.ok) throw new Error(res.error || '알 수 없는 오류');
        return res;
      });
  }

  // ===== 표시 도우미 =====
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR'); }

  // lines: 추가로 목록으로 보여줄 문구 (경고 등)
  function showMessage(text, kind, lines) {
    var el = $('message');
    if (!text) { el.hidden = true; return; }
    var html = esc(text);
    if (lines && lines.length) {
      html += '<ul>' + lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>';
    }
    el.innerHTML = html;
    el.className = 'msg ' + (kind || 'info');
    el.hidden = false;
  }

  function setBusy(busy) {
    $('btnSearch').disabled = busy;
    $('btnReset').disabled = busy;
    $('btnSave').disabled = busy;
    Array.prototype.forEach.call(document.querySelectorAll('#expenseBody button'), function (b) { b.disabled = busy; });
  }

  function fillSelect(select, values) {
    values.forEach(function (v) {
      var o = document.createElement('option');
      o.value = v; o.textContent = v;
      select.appendChild(o);
    });
  }

  function currentFilter() {
    return { dept: $('fDept').value, item: $('fItem').value, from: $('fFrom').value, to: $('fTo').value };
  }

  // ===== 렌더링 =====
  function summaryRow(label, r, cls) {
    var over = r.rate !== null && r.rate > 100;
    var pct = r.rate === null ? '-' : r.rate.toFixed(1) + '%';
    var width = r.rate === null ? 0 : Math.min(r.rate, 100);
    return '<tr class="' + (cls || '') + (over ? ' over' : '') + '">' +
      '<td>' + esc(label) + '</td>' +
      '<td class="num">' + won(r.budget) + '</td>' +
      '<td class="num">' + won(r.spent) + '</td>' +
      '<td class="num">' + won(r.remain) + '</td>' +
      '<td class="num rate">' + pct + '<span class="bar"><i style="width:' + width + '%"></i></span></td>' +
      '</tr>';
  }

  function renderSummary(data) {
    var html = data.rows.map(function (r) { return summaryRow(r.item, r); }).join('');
    html += summaryRow('합계', data.total, 'total');
    $('summaryBody').innerHTML = html;
  }

  function renderExpenses(list) {
    state.list = list;
    $('expenseCount').textContent = list.length + '건';
    if (!list.length) {
      $('expenseBody').innerHTML = '<tr><td colspan="9" class="msg info">조건에 맞는 지출이 없습니다.</td></tr>';
      return;
    }
    $('expenseBody').innerHTML = list.map(function (x) {
      return '<tr' + (x.id === state.editingId ? ' class="editing"' : '') + '>' +
        '<td>' + esc(x.id) + '</td>' +
        '<td>' + esc(x.date) + '</td>' +
        '<td>' + esc(x.dept) + '</td>' +
        '<td>' + esc(x.item) + '</td>' +
        '<td class="num">' + won(x.amount) + '</td>' +
        '<td class="memo">' + esc(x.memo) + '</td>' +
        '<td>' + esc(x.author) + '</td>' +
        '<td>' + esc(x.updatedAt) + '</td>' +
        '<td><button type="button" class="small" data-edit="' + esc(x.id) + '">수정</button> ' +
        '<button type="button" class="small danger" data-delete="' + esc(x.id) + '">삭제</button> ' +
        '<button type="button" class="small" data-history="' + esc(x.id) + '">이력</button></td>' +
        '</tr>';
    }).join('');
  }

  // ===== 동작 =====
  // keepMessage: 저장 결과 메시지를 지우지 않고 목록만 새로고침
  function refresh(keepMessage) {
    loadHistory($('historyId').value.trim().toUpperCase());
    var f = currentFilter();
    if (f.from && f.to && f.from > f.to) {
      showMessage('시작일이 종료일보다 늦습니다.', 'error');
      return Promise.resolve();
    }
    setBusy(true);
    if (!keepMessage) showMessage('불러오는 중…', 'info');
    return Promise.all([api('getSummary', f), api('listExpenses', f)])
      .then(function (res) {
        renderSummary(res[0].data);
        renderExpenses(res[1].data);
        if (!keepMessage) showMessage('');
      })
      .catch(function (err) { showMessage('불러오지 못했습니다: ' + err.message, 'error'); })
      .then(function () { setBusy(false); });
  }

  // ===== 등록 =====
  var AUTHOR_KEY = 'teamBudget.author';

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function readForm() {
    return {
      date: $('eDate').value,
      dept: $('eDept').value,
      item: $('eItem').value,
      amount: Number($('eAmount').value),
      memo: $('eMemo').value.trim(),
      author: $('eAuthor').value.trim()
    };
  }

  // 화면 쪽 사전 검증 (서버도 같은 검증을 한다)
  function checkForm(v) {
    var errors = [];
    if (!v.date) errors.push('일자를 입력하세요.');
    if (!v.dept) errors.push('부서를 고르세요.');
    if (!v.item) errors.push('항목을 고르세요.');
    if (!Number.isInteger(v.amount) || v.amount <= 0) errors.push('금액은 0보다 큰 정수여야 합니다.');
    if (!v.author) errors.push('작성자를 입력하세요.');
    if (v.dept && v.item && state.meta && !state.meta.budgets.some(function (b) {
      return b.dept === v.dept && b.item === v.item;
    })) errors.push('예산에 없는 부서·항목 조합입니다.');
    return errors;
  }

  function clearForm() {
    $('eAmount').value = '';
    $('eMemo').value = '';
  }

  // ===== 수정 모드 =====
  function startEdit(id) {
    var x = state.list.filter(function (r) { return r.id === id; })[0];
    if (!x) return;
    state.editingId = id;
    $('eDate').value = x.date;
    $('eDept').value = x.dept;
    $('eItem').value = x.item;
    $('eAmount').value = x.amount;
    $('eMemo').value = x.memo;
    $('eAuthor').value = x.author;
    $('formTitle').textContent = '지출 수정 (' + id + ')';
    $('btnSave').textContent = '수정 저장';
    $('btnCancel').hidden = false;
    markEditingRow();
    showMessage(id + ' 수정 중입니다. 값을 고친 뒤 "수정 저장"을 누르세요.', 'info');
    $('expenseForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function endEdit() {
    state.editingId = null;
    $('formTitle').textContent = '지출 등록';
    $('btnSave').textContent = '등록';
    $('btnCancel').hidden = true;
    $('eDate').value = today();
    $('eAuthor').value = localStorage.getItem(AUTHOR_KEY) || '';
    clearForm();
    markEditingRow();
  }

  function markEditingRow() {
    Array.prototype.forEach.call(document.querySelectorAll('#expenseBody tr'), function (tr) {
      var btn = tr.querySelector('[data-edit]');
      tr.classList.toggle('editing', !!btn && btn.getAttribute('data-edit') === state.editingId);
    });
  }

  // ===== 변경이력 =====
  var HISTORY_FIELDS = ['일자', '부서', '항목', '금액', '내용', '작성자', '상태'];

  function fmtField(k, v) {
    if (v === undefined || v === null || v === '') return '(빈칸)';
    return k === '금액' ? won(v) + '원' : String(v);
  }

  // 등록: 새 값 요약 / 수정·삭제: 바뀐 칸만 "이전 → 새"
  function describeChange(h) {
    if (!h.before && h.after) {
      return [h.after.일자, h.after.부서, h.after.항목, fmtField('금액', h.after.금액), h.after.내용, h.after.작성자]
        .filter(Boolean).map(esc).join(' · ');
    }
    if (!h.before || !h.after) return '';
    var diffs = HISTORY_FIELDS.filter(function (k) { return String(h.before[k]) !== String(h.after[k]); });
    if (!diffs.length) return '(바뀐 값 없음)';
    return diffs.map(function (k) {
      return '<b>' + esc(k) + '</b> ' + esc(fmtField(k, h.before[k])) + ' → ' + esc(fmtField(k, h.after[k]));
    }).join('<br>');
  }

  function loadHistory(id) {
    $('historyId').value = id || '';
    $('historyBody').innerHTML = '<tr><td colspan="4" class="msg info">불러오는 중…</td></tr>';
    return api('listHistory', { id: id || '', limit: 50 })
      .then(function (res) {
        var list = res.data;
        $('historyCount').textContent = (id ? id + ' · ' : '최근 ') + list.length + '건';
        if (!list.length) {
          $('historyBody').innerHTML = '<tr><td colspan="4" class="msg info">변경이력이 없습니다.</td></tr>';
          return;
        }
        $('historyBody').innerHTML = list.map(function (h) {
          return '<tr><td>' + esc(h.at) + '</td>' +
            '<td><span class="act act-' + esc(h.action) + '">' + esc(h.action) + '</span></td>' +
            '<td>' + esc(h.id) + '</td>' +
            '<td class="memo">' + describeChange(h) + '</td></tr>';
        }).join('');
      })
      .catch(function (err) {
        $('historyBody').innerHTML = '<tr><td colspan="4" class="msg error">이력을 불러오지 못했습니다: ' + esc(err.message) + '</td></tr>';
      });
  }

  // ===== 삭제 =====
  function remove(id) {
    var x = state.list.filter(function (r) { return r.id === id; })[0];
    if (!x) return;
    var ok = window.confirm(id + ' 지출을 삭제할까요?\n\n' + x.date + ' · ' + x.dept + ' · ' + x.item + ' · ' +
      won(x.amount) + '원\n' + x.memo + '\n\n(시트에서 행은 남고 상태만 \'삭제\'로 바뀝니다.)');
    if (!ok) return;
    if (state.editingId === id) endEdit();
    setBusy(true);
    showMessage('삭제 중…', 'info');
    api('deleteExpense', { id: id })
      .then(function () {
        showMessage(id + ' 삭제했습니다.', 'success');
        return refresh(true);
      })
      .catch(function (err) {
        setBusy(false);
        showMessage('삭제하지 못했습니다: ' + err.message, 'error');
      });
  }

  function save(e) {
    e.preventDefault();
    var v = readForm();
    var errors = checkForm(v);
    if (errors.length) { showMessage('입력을 확인하세요.', 'error', errors); return; }

    var editing = state.editingId;
    if (editing) v.id = editing;
    else localStorage.setItem(AUTHOR_KEY, v.author);
    setBusy(true);
    showMessage('저장 중…', 'info');
    api(editing ? 'updateExpense' : 'createExpense', v)
      .then(function (res) {
        var x = res.data;
        var text = x.id + (editing ? ' 수정했습니다' : ' 등록했습니다') +
          ' (' + x.dept + ' / ' + x.item + ' / ' + won(x.amount) + '원).';
        if (res.warnings) showMessage(text + ' 예산 초과 경고:', 'warn', res.warnings);
        else showMessage(text, 'success');
        if (editing) endEdit(); else clearForm();
        return refresh(true);
      })
      .catch(function (err) {
        setBusy(false);
        showMessage('저장하지 못했습니다: ' + err.message, 'error');
      });
  }

  function init() {
    $('filterForm').addEventListener('submit', function (e) { e.preventDefault(); refresh(); });
    $('expenseForm').addEventListener('submit', save);
    $('btnCancel').addEventListener('click', function () { endEdit(); showMessage(''); });
    $('historyForm').addEventListener('submit', function (e) {
      e.preventDefault();
      loadHistory($('historyId').value.trim().toUpperCase());
    });
    $('btnHistoryAll').addEventListener('click', function () { loadHistory(''); });
    $('expenseBody').addEventListener('click', function (e) {
      if (!e.target.getAttribute) return;
      var editId = e.target.getAttribute('data-edit');
      var deleteId = e.target.getAttribute('data-delete');
      var historyId = e.target.getAttribute('data-history');
      if (historyId) {
        loadHistory(historyId);
        $('historySection').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (editId) startEdit(editId);
      if (deleteId) remove(deleteId);
    });
    $('eDate').value = today();
    $('eAuthor').value = localStorage.getItem(AUTHOR_KEY) || '';
    $('btnReset').addEventListener('click', function () {
      $('filterForm').reset();
      refresh();
    });

    setBusy(true);
    api('getMeta')
      .then(function (res) {
        state.meta = res.data;
        fillSelect($('fDept'), res.data.depts);
        fillSelect($('fItem'), res.data.items);
        fillSelect($('eDept'), res.data.depts);
        fillSelect($('eItem'), res.data.items);
        return refresh();
      })
      .catch(function (err) {
        setBusy(false);
        showMessage('초기 정보를 불러오지 못했습니다: ' + err.message, 'error');
      });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
