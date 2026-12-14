/**
 * 팀 예산관리 — Apps Script 웹앱
 * 데이터는 모두 가상 데이터다. 실제 예산 데이터를 넣지 않는다 (prd.md 7절 보안 한계 참고).
 */

// ===== 상수 =====
var SHEET = { BUDGET: '예산', EXPENSE: '지출', HISTORY: '변경이력', USERS: '사용자' };

var HEADERS = {
  BUDGET: ['부서', '항목', '연간예산'],
  EXPENSE: ['ID', '일자', '부서', '항목', '금액', '내용', '작성자', '상태', '수정일시'],
  HISTORY: ['일시', '작업', '대상ID', '이전값', '새값', '작업자'],
  USERS: ['이름', '비밀번호', '상태', '생성일시']
};

// 로그인
var USER_ACTIVE = '사용';
var USER_STOPPED = '중지';
var SESSION_TTL_SEC = 6 * 60 * 60;   // 세션 6시간 (CacheService 최대치)
var FAIL_LIMIT = 5;                  // 연속 실패 허용 횟수
var FAIL_LOCK_SEC = 15 * 60;         // 초과 시 잠금 15분
var PENALTY_SEC = 5 * 60;            // 비밀번호가 틀리면 그 이름은 5분 동안 로그인 불가 (화면에서는 블록 게임 벌칙)

/** code 를 붙인 오류 (화면이 code 로 벌칙 화면을 띄운다) */
function codedError_(message, code, retryAfter) {
  var e = new Error(message);
  e.code = code;
  if (retryAfter) e.retryAfter = retryAfter;
  return e;
}

var STATUS = { ACTIVE: '정상', DELETED: '삭제' };
var TZ = 'Asia/Seoul';

// ===== 공통 =====
function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** 날짜 셀이 Date 로 읽혀도 문자열로 맞춘다 */
function str_(v, pattern) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, pattern || 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

// ===== 2단계: 웹앱 진입점 =====

// 로그인 없이 부를 수 있는 action
var PUBLIC_ACTIONS = {
  login: function (p) { return login_(p); }
};

// 유효한 세션 토큰이 있어야 부를 수 있는 action. ctx = { user, token }
var ACTIONS = {
  me: function (p, ctx) { return { data: { name: ctx.user } }; },
  logout: function (p, ctx) { return logout_(ctx); },
  getMeta: function () { return getMeta_(); },
  listExpenses: function (p) { return listExpenses_(p); },
  getSummary: function (p) { return getSummary_(p); },
  createExpense: function (p, ctx) { return createExpense_(p, ctx); },
  updateExpense: function (p, ctx) { return updateExpense_(p, ctx); },
  deleteExpense: function (p, ctx) { return deleteExpense_(p, ctx); },
  listHistory: function (p) { return listHistory_(p); }
};

/** 동작 확인용 */
function doGet() {
  return json_({ ok: true, data: 'alive' });
}

/**
 * 화면은 POST + Content-Type: text/plain 으로 JSON 문자열을 보낸다.
 * 본문: { action: '...', token: '...', payload: {...} }
 * login 을 뺀 모든 요청은 서버가 토큰을 검사한다. 토큰이 없거나 틀리면 code: 'AUTH' 로 거부.
 */
function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var payload = body.payload || {};
    var result;
    if (PUBLIC_ACTIONS.hasOwnProperty(body.action)) {
      result = PUBLIC_ACTIONS[body.action](payload);
    } else {
      var user = sessionUser_(body.token);
      if (!user) return json_({ ok: false, code: 'AUTH', error: '로그인이 필요합니다. 다시 로그인하세요.' });
      if (!ACTIONS.hasOwnProperty(body.action)) return json_({ ok: false, error: '알 수 없는 요청입니다: ' + body.action });
      result = ACTIONS[body.action](payload, { user: user, token: body.token });
    }
    var res = { ok: true, data: result.data };
    if (result.warnings && result.warnings.length) res.warnings = result.warnings;
    return json_(res);
  } catch (err) {
    var out = { ok: false, error: err.message || String(err) };
    if (err.code) out.code = err.code;               // BAD_LOGIN, PENALTY, LOCKED
    if (err.retryAfter) out.retryAfter = err.retryAfter;
    return json_(out);
  }
}

// ===== 2단계: 조회 =====

function readBudgets_() {
  var values = ss_().getSheetByName(SHEET.BUDGET).getDataRange().getValues().slice(1);
  return values
    .filter(function (r) { return r[0] !== '' && r[1] !== ''; })
    .map(function (r) { return { dept: String(r[0]), item: String(r[1]), budget: Number(r[2]) || 0 }; });
}

/** 지출 전체 (삭제 포함). row 는 시트의 실제 행 번호 */
function readExpenses_() {
  var values = ss_().getSheetByName(SHEET.EXPENSE).getDataRange().getValues().slice(1);
  return values
    .map(function (r, i) {
      return {
        row: i + 2,
        id: str_(r[0]),
        date: str_(r[1]),
        dept: str_(r[2]),
        item: str_(r[3]),
        amount: Number(r[4]) || 0,
        memo: str_(r[5]),
        author: str_(r[6]),
        status: str_(r[7]),
        updatedAt: str_(r[8], 'yyyy-MM-dd HH:mm:ss')
      };
    })
    .filter(function (x) { return x.id; });
}

function uniq_(arr) {
  var seen = {};
  return arr.filter(function (v) { return seen[v] ? false : (seen[v] = true); });
}

function matches_(x, f) {
  if (f.dept && x.dept !== f.dept) return false;
  if (f.item && x.item !== f.item) return false;
  if (f.from && x.date < f.from) return false;
  if (f.to && x.date > f.to) return false;
  return true;
}

function getMeta_() {
  var budgets = readBudgets_();
  return {
    data: {
      depts: uniq_(budgets.map(function (b) { return b.dept; })),
      items: uniq_(budgets.map(function (b) { return b.item; })),
      budgets: budgets
    }
  };
}

/** 정상 상태 지출만, 필터 적용, 일자 내림차순 */
function listExpenses_(p) {
  var list = readExpenses_()
    .filter(function (x) { return x.status === STATUS.ACTIVE && matches_(x, p); })
    .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1); })
    .map(function (x) { delete x.row; return x; });
  return { data: list };
}

/**
 * 항목별 예산 대비 집행률.
 * 예산: 부서 필터가 있으면 그 부서, 없으면 모든 부서 합. (연간예산 그대로, 기간 환산 없음)
 * 집행액: 부서·항목·기간 필터를 적용한 정상 지출 합.
 */
function getSummary_(p) {
  var budgets = readBudgets_();
  var expenses = readExpenses_().filter(function (x) { return x.status === STATUS.ACTIVE && matches_(x, p); });
  var items = uniq_(budgets.map(function (b) { return b.item; }))
    .filter(function (it) { return !p.item || it === p.item; });

  var rows = items.map(function (it) {
    var budget = budgets
      .filter(function (b) { return b.item === it && (!p.dept || b.dept === p.dept); })
      .reduce(function (s, b) { return s + b.budget; }, 0);
    var spent = expenses
      .filter(function (x) { return x.item === it; })
      .reduce(function (s, x) { return s + x.amount; }, 0);
    return { item: it, budget: budget, spent: spent, remain: budget - spent, rate: rate_(spent, budget) };
  });

  var tb = rows.reduce(function (s, r) { return s + r.budget; }, 0);
  var ts = rows.reduce(function (s, r) { return s + r.spent; }, 0);
  return { data: { rows: rows, total: { budget: tb, spent: ts, remain: tb - ts, rate: rate_(ts, tb) } } };
}

function rate_(spent, budget) {
  return budget > 0 ? Math.round((spent / budget) * 1000) / 10 : null;
}

// ===== 4단계: 쓰기 공통 =====

/** 쓰기 작업은 모두 이 잠금 안에서. 지출 변경과 변경이력 기록을 같은 잠금 안에서 처리한다. */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('다른 저장이 진행 중입니다. 잠시 후 다시 시도하세요.');
  try {
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** 시트가 수식으로 해석하지 않도록 (=, +, -, @ 로 시작하는 문자열) */
function safeText_(s) {
  s = String(s == null ? '' : s).trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function isValidDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var p = s.split('-').map(Number);
  var d = new Date(p[0], p[1] - 1, p[2]);
  return d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2];
}

/** 입력 검증. 통과하면 정리된 값을, 아니면 Error 를 던진다. */
function validate_(p) {
  var errors = [];
  var date = String(p.date || '').trim();
  var dept = String(p.dept || '').trim();
  var item = String(p.item || '').trim();
  var memo = String(p.memo || '').trim();
  var amount = Number(p.amount);

  if (!isValidDate_(date)) errors.push('일자는 yyyy-MM-dd 형식의 올바른 날짜여야 합니다.');
  if (!Number.isInteger(amount) || amount <= 0) errors.push('금액은 0보다 큰 정수여야 합니다.');
  else if (amount > 1000000000) errors.push('금액이 너무 큽니다 (10억 원 이하).');
  if (memo.length > 200) errors.push('내용은 200자 이하로 입력하세요.');

  var registered = readBudgets_().some(function (b) { return b.dept === dept && b.item === item; });
  if (!registered) errors.push('등록되지 않은 부서·항목입니다: ' + dept + ' / ' + item);

  if (errors.length) throw new Error(errors.join(' '));
  return { date: date, dept: dept, item: item, amount: amount, memo: memo };
}

function nextId_() {
  var max = readExpenses_().reduce(function (m, x) {
    var n = parseInt(String(x.id).replace(/^E/, ''), 10);
    return isNaN(n) ? m : Math.max(m, n);
  }, 0);
  return 'E' + ('0000' + (max + 1)).slice(-4);
}

/** 지출 객체 → 시트 행 */
function toRow_(x) {
  return [x.id, x.date, x.dept, x.item, x.amount, safeText_(x.memo), safeText_(x.author), x.status, x.updatedAt];
}

/** 변경이력에 남길 형태 (한국어 키) */
function toHistoryJson_(x) {
  if (!x) return '';
  return JSON.stringify({
    ID: x.id, 일자: x.date, 부서: x.dept, 항목: x.item, 금액: x.amount,
    내용: x.memo, 작성자: x.author, 상태: x.status, 수정일시: x.updatedAt
  });
}

function appendHistory_(action, id, before, after, user) {
  var sheet = ss_().getSheetByName(SHEET.HISTORY);
  // 로그인 추가 전에 만든 시트에는 '작업자' 머리글이 없다
  if (sheet.getRange(1, HEADERS.HISTORY.length).getValue() !== '작업자') {
    sheet.getRange(1, 1, 1, HEADERS.HISTORY.length).setValues([HEADERS.HISTORY]).setFontWeight('bold');
  }
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS.HISTORY.length)
    .setValues([[now_(), action, id, toHistoryJson_(before), toHistoryJson_(after), safeText_(user || '')]]);
}

function fmtWon_(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원';
}

/** 같은 해·부서·항목의 정상 지출 합이 연간예산을 넘으면 경고 문구 배열 */
function checkOverBudget_(dept, item, date) {
  var year = String(date).slice(0, 4);
  var budget = readBudgets_().filter(function (b) { return b.dept === dept && b.item === item; })
    .reduce(function (s, b) { return s + b.budget; }, 0);
  var spent = readExpenses_().filter(function (x) {
    return x.status === STATUS.ACTIVE && x.dept === dept && x.item === item && x.date.slice(0, 4) === year;
  }).reduce(function (s, x) { return s + x.amount; }, 0);
  if (budget > 0 && spent > budget) {
    return [dept + ' ' + item + ' ' + year + '년 집행액 ' + fmtWon_(spent) + '이(가) 연간예산 ' +
      fmtWon_(budget) + '을(를) ' + fmtWon_(spent - budget) + ' 초과했습니다 (' + rate_(spent, budget) + '%).'];
  }
  return [];
}

// ===== 4단계: 등록 =====

function createExpense_(p, ctx) {
  var v = validate_(p);
  var saved = withLock_(function () {
    var x = {
      id: nextId_(), date: v.date, dept: v.dept, item: v.item, amount: v.amount,
      memo: v.memo, author: ctx.user, status: STATUS.ACTIVE, updatedAt: now_()
    };
    var sheet = ss_().getSheetByName(SHEET.EXPENSE);
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS.EXPENSE.length).setValues([toRow_(x)]);
    appendHistory_('등록', x.id, null, x, ctx.user);
    return x;
  });
  return { data: saved, warnings: checkOverBudget_(saved.dept, saved.item, saved.date) };
}

// ===== 5단계: 수정 =====

/** ID 로 지출 찾기 (잠금 안에서 호출). 없으면 Error */
function findExpense_(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('수정할 지출 ID 가 없습니다.');
  var found = readExpenses_().filter(function (x) { return x.id === id; })[0];
  if (!found) throw new Error('지출을 찾을 수 없습니다: ' + id);
  return found;
}

function updateExpense_(p, ctx) {
  var v = validate_(p);
  var saved = withLock_(function () {
    var before = findExpense_(p.id);
    if (before.status === STATUS.DELETED) throw new Error('삭제된 지출은 수정할 수 없습니다: ' + before.id);

    var same = ['date', 'dept', 'item', 'amount', 'memo']
      .every(function (k) { return before[k] === v[k]; });
    if (same) throw new Error('바뀐 내용이 없습니다.');

    var after = {
      id: before.id, date: v.date, dept: v.dept, item: v.item, amount: v.amount,
      memo: v.memo, author: before.author, status: before.status, updatedAt: now_()  // 작성자는 처음 등록한 사람 유지
    };
    ss_().getSheetByName(SHEET.EXPENSE)
      .getRange(before.row, 1, 1, HEADERS.EXPENSE.length).setValues([toRow_(after)]);
    delete before.row;
    appendHistory_('수정', after.id, before, after, ctx.user);
    return after;
  });
  return { data: saved, warnings: checkOverBudget_(saved.dept, saved.item, saved.date) };
}

// ===== 6단계: 삭제 (소프트 삭제) =====

/** 행을 지우지 않고 상태만 '삭제'로 바꾼다 */
function deleteExpense_(p, ctx) {
  var saved = withLock_(function () {
    var before = findExpense_(p.id);
    if (before.status === STATUS.DELETED) throw new Error('이미 삭제된 지출입니다: ' + before.id);
    var row = before.row;
    delete before.row;
    var after = JSON.parse(JSON.stringify(before));
    after.status = STATUS.DELETED;
    after.updatedAt = now_();
    ss_().getSheetByName(SHEET.EXPENSE)
      .getRange(row, 1, 1, HEADERS.EXPENSE.length).setValues([toRow_(after)]);
    appendHistory_('삭제', after.id, before, after, ctx.user);
    return after;
  });
  return { data: { id: saved.id } };
}

// ===== 7단계: 변경이력 조회 =====

function parseJson_(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch (e) { return { 원문: String(s) }; }
}

/** 최신순. p.id 로 대상 지출만, p.limit 건까지 (기본 50, 최대 500) */
function listHistory_(p) {
  var limit = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 500);
  var id = String(p.id || '').trim();
  var values = ss_().getSheetByName(SHEET.HISTORY).getDataRange().getValues().slice(1);
  var out = [];
  for (var i = values.length - 1; i >= 0 && out.length < limit; i--) {
    var r = values[i];
    if (!r[0] && !r[2]) continue;
    if (id && str_(r[2]) !== id) continue;
    out.push({
      at: str_(r[0], 'yyyy-MM-dd HH:mm:ss'),
      action: str_(r[1]),
      id: str_(r[2]),
      before: parseJson_(r[3]),
      after: parseJson_(r[4]),
      by: str_(r[5])
    });
  }
  return { data: out };
}

// ===== 10단계: 로그인 =====
// 사용자 결정(2026-12-14): 비밀번호를 사용자 시트에 그대로 표시한다.
// 시트의 '비밀번호' 칸이 곧 로그인 비밀번호다. 시트에서 직접 고치거나 행을 추가하면 바로 적용된다.
// 그래서 시트를 볼 수 있는 사람은 모든 비밀번호를 볼 수 있다 (prd.md 7절).

/** 길이가 같은 문자열을 끝까지 비교 (비교 시간으로 정답을 추측하지 못하게) */
function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

var PW_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // 헷갈리는 I O l o 0 1 제외

function randomPassword_(len) {
  var out = '';
  while (out.length < len) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
    for (var i = 0; i < bytes.length && out.length < len; i++) {
      var b = bytes[i] & 0xff;
      if (b < PW_CHARS.length * 4) out += PW_CHARS.charAt(b % PW_CHARS.length); // 치우침 없게 버림 샘플링
    }
  }
  return out;
}

/** 사용자 시트 (없으면 null) */
function usersSheet_() {
  return ss_().getSheetByName(SHEET.USERS);
}

/** 상태 칸이 비어 있으면 '사용'으로 본다 (시트에 행만 추가해도 되게) */
function readUsers_() {
  var sh = usersSheet_();
  if (!sh) return [];
  return sh.getDataRange().getValues().slice(1)
    .map(function (r, i) {
      var status = String(r[2]).trim();
      return { row: i + 2, name: String(r[0]).trim(), password: str_(r[1]), status: status || USER_ACTIVE };
    })
    .filter(function (u) { return u.name; });
}

/**
 * 사용자 시트가 없으면 만든다.
 * 예전 형식(솔트·비밀번호해시)이면 SEED_PASSWORDS(배포 때만 잠시 넣는 파일, git 제외)로
 * 해시가 맞는지 확인한 뒤 비밀번호를 그대로 적는 새 형식으로 바꾼다.
 */
function ensureUsersSheet_() {
  var sh = usersSheet_();
  if (sh && sh.getRange(1, 2).getValue() === '비밀번호') return;
  withLock_(function () {
    var ss = ss_();
    var sheet = ss.getSheetByName(SHEET.USERS);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET.USERS);
      sheet.getRange('A:D').setNumberFormat('@');
      writeHeader_(sheet, HEADERS.USERS);
      return;
    }
    if (sheet.getRange(1, 2).getValue() !== '솔트') return;
    if (typeof SEED_PASSWORDS === 'undefined') return;
    var old = sheet.getDataRange().getValues().slice(1).filter(function (r) { return r[0] !== ''; });
    var rows = old.map(function (r) {
      var name = String(r[0]).trim();
      var pw = SEED_PASSWORDS[name];
      var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(r[1]) + ':' + pw, Utilities.Charset.UTF_8)
        .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
      if (!pw || hash !== String(r[2])) throw new Error('비밀번호 변환 실패: ' + name);
      return [name, pw, String(r[3]) || USER_ACTIVE, str_(r[4], 'yyyy-MM-dd HH:mm:ss')];
    });
    sheet.clear();
    sheet.getRange('A:E').setNumberFormat('@');
    writeHeader_(sheet, HEADERS.USERS);
    if (rows.length) sheet.getRange(2, 1, rows.length, HEADERS.USERS.length).setValues(rows);
    sheet.autoResizeColumns(1, HEADERS.USERS.length);
  });
}

function failKey_(name) {
  return 'fail:' + Utilities.base64EncodeWebSafe(name, Utilities.Charset.UTF_8);
}

function login_(p) {
  var name = String(p.name || '').trim();
  var password = String(p.password || '');
  if (!name || !password) throw new Error('이름과 비밀번호를 입력하세요.');
  if (name.length > 30 || password.length > 100) throw new Error('이름 또는 비밀번호가 맞지 않습니다.');

  var cache = CacheService.getScriptCache();
  var key = failKey_(name);
  var fails = Number(cache.get(key)) || 0;
  if (fails >= FAIL_LIMIT) throw codedError_('로그인 실패가 ' + FAIL_LIMIT + '회를 넘어 잠겼습니다. 15분 뒤 다시 시도하세요.', 'LOCKED');

  // 벌칙 시간 중에는 비밀번호가 맞아도 거부 (서버에서 막으므로 화면을 건너뛰어도 소용없음)
  var penaltyKey = 'penalty:' + key.slice(5);
  var until = Number(cache.get(penaltyKey)) || 0;
  if (until > Date.now()) {
    var sec = Math.ceil((until - Date.now()) / 1000);
    throw codedError_('벌칙 시간이 ' + Math.floor(sec / 60) + '분 ' + (sec % 60) + '초 남았습니다. 블록을 더 버티세요.', 'PENALTY', sec);
  }

  ensureUsersSheet_();
  var user = readUsers_().filter(function (u) { return u.name === name; })[0];
  var ok = !!user && user.status === USER_ACTIVE && user.password !== '' && safeEqual_(password, user.password);
  if (!ok) {
    // 없는 이름도 같은 방식으로 세고 같은 문구를 준다 (어떤 이름이 있는지 알려주지 않음)
    cache.put(key, String(fails + 1), FAIL_LOCK_SEC);
    var left = FAIL_LIMIT - fails - 1;
    if (left <= 0) throw codedError_('이름 또는 비밀번호가 맞지 않습니다. 15분 동안 로그인할 수 없습니다.', 'LOCKED');
    cache.put(penaltyKey, String(Date.now() + PENALTY_SEC * 1000), PENALTY_SEC);
    throw codedError_('이름 또는 비밀번호가 맞지 않습니다. (남은 시도 ' + left + '회)', 'BAD_LOGIN', PENALTY_SEC);
  }
  cache.remove(key);

  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  cache.put('sess:' + token, name, SESSION_TTL_SEC);
  var expires = Utilities.formatDate(new Date(Date.now() + SESSION_TTL_SEC * 1000), TZ, 'yyyy-MM-dd HH:mm:ss');
  return { data: { token: token, name: name, expiresAt: expires } };
}

/** 토큰 → 사용자 이름. 토큰이 없거나 만료됐거나 사용자가 중지됐으면 null */
function sessionUser_(token) {
  token = String(token || '');
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  var name = CacheService.getScriptCache().get('sess:' + token);
  if (!name) return null;
  var active = readUsers_().some(function (u) { return u.name === name && u.status === USER_ACTIVE; });
  return active ? name : null;
}

function logout_(ctx) {
  CacheService.getScriptCache().remove('sess:' + ctx.token);
  return { data: true };
}

// ----- 사용자 관리: 스프레드시트 메뉴 '사용자 관리' (시트 소유자만 사용) -----

function onOpen() {
  SpreadsheetApp.getUi().createMenu('사용자 관리')
    .addItem('사용자 추가', 'menuAddUser')
    .addItem('비밀번호 재발급', 'menuResetPassword')
    .addItem('사용 중지 / 다시 사용', 'menuToggleUser')
    .addToUi();
}

function promptName_(title) {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt(title, '이름을 입력하세요.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return null;
  var name = res.getResponseText().trim();
  if (!name || name.length > 30) { ui.alert('이름은 1~30자로 입력하세요.'); return null; }
  return name;
}

function showPassword_(name, password) {
  SpreadsheetApp.getUi().alert('비밀번호 발급',
    name + ' 님의 비밀번호: ' + password + '\n\n사용자 시트의 비밀번호 칸에도 적혀 있습니다.',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function menuAddUser() {
  var name = promptName_('사용자 추가');
  if (!name) return;
  ensureUsersSheet_();
  var password = randomPassword_(12);
  var added = withLock_(function () {
    if (readUsers_().some(function (u) { return u.name === name; })) return false;
    var sh = usersSheet_();
    sh.getRange(sh.getLastRow() + 1, 1, 1, HEADERS.USERS.length).setNumberFormat('@')
      .setValues([[safeText_(name), password, USER_ACTIVE, now_()]]);
    return true;
  });
  if (!added) { SpreadsheetApp.getUi().alert('이미 있는 이름입니다: ' + name); return; }
  showPassword_(name, password);
}

function menuResetPassword() {
  var name = promptName_('비밀번호 재발급');
  if (!name) return;
  var password = randomPassword_(12);
  var done = withLock_(function () {
    var u = readUsers_().filter(function (x) { return x.name === name; })[0];
    if (!u) return false;
    usersSheet_().getRange(u.row, 2).setNumberFormat('@').setValue(password);
    return true;
  });
  if (!done) { SpreadsheetApp.getUi().alert('없는 이름입니다: ' + name); return; }
  CacheService.getScriptCache().remove(failKey_(name));
  showPassword_(name, password);
}

function menuToggleUser() {
  var name = promptName_('사용 중지 / 다시 사용');
  if (!name) return;
  var status = withLock_(function () {
    var u = readUsers_().filter(function (x) { return x.name === name; })[0];
    if (!u) return null;
    var next = u.status === USER_ACTIVE ? USER_STOPPED : USER_ACTIVE;
    usersSheet_().getRange(u.row, 3).setValue(next);
    return next;
  });
  SpreadsheetApp.getUi().alert(status ? name + ' 님: ' + status + ' (중지하면 로그인 중인 세션도 바로 막힙니다)' : '없는 이름입니다: ' + name);
}

/** 편집기에서 실행해 보는 테스트 */
function test_read() {
  Logger.log(JSON.stringify(getMeta_().data));
  Logger.log('정상 지출 %s건', listExpenses_({}).data.length);
  Logger.log(JSON.stringify(getSummary_({}).data));
  Logger.log(JSON.stringify(getSummary_({ dept: '디자인팀' }).data));
}

// ===== 1단계: 시트 초기화 =====

/**
 * 시트 3개를 만들고 가상 데이터를 넣는다.
 * 이미 데이터가 있으면 아무것도 바꾸지 않고 멈춘다.
 */
function setupSheets() {
  var ss = ss_();
  ss.setSpreadsheetTimeZone(TZ);

  var budget = getOrCreateSheet_(ss, SHEET.BUDGET);
  var expense = getOrCreateSheet_(ss, SHEET.EXPENSE);
  var history = getOrCreateSheet_(ss, SHEET.HISTORY);

  if (budget.getLastRow() > 1 || expense.getLastRow() > 1 || history.getLastRow() > 1) {
    throw new Error('이미 데이터가 있습니다. 다시 만들려면 세 시트를 직접 지운 뒤 실행하세요.');
  }

  // 문자열로 다뤄야 하는 열은 텍스트 서식 (시트가 날짜로 바꾸지 않게)
  expense.getRange('A:A').setNumberFormat('@'); // ID
  expense.getRange('B:B').setNumberFormat('@'); // 일자
  expense.getRange('I:I').setNumberFormat('@'); // 수정일시
  history.getRange('A:A').setNumberFormat('@'); // 일시
  history.getRange('C:E').setNumberFormat('@'); // 대상ID, 이전값, 새값

  writeHeader_(budget, HEADERS.BUDGET);
  writeHeader_(expense, HEADERS.EXPENSE);
  writeHeader_(history, HEADERS.HISTORY);

  var budgets = sampleBudgets_();
  budget.getRange(2, 1, budgets.length, HEADERS.BUDGET.length).setValues(budgets);
  budget.getRange('C:C').setNumberFormat('#,##0');

  var stamp = now_();
  var expenses = sampleExpenses_().map(function (r, i) {
    var id = 'E' + ('0000' + (i + 1)).slice(-4);
    return [id, r[0], r[1], r[2], r[3], r[4], r[5], STATUS.ACTIVE, stamp];
  });
  expense.getRange(2, 1, expenses.length, HEADERS.EXPENSE.length).setValues(expenses);
  expense.getRange('E:E').setNumberFormat('#,##0');

  // 기본으로 생기는 빈 '시트1' 정리
  ['시트1', 'Sheet1'].forEach(function (name) {
    var s = ss.getSheetByName(name);
    if (s && ss.getSheets().length > 1 && s.getLastRow() === 0) ss.deleteSheet(s);
  });

  Logger.log('완료: 예산 %s행, 지출 %s건', budgets.length, expenses.length);
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function writeHeader_(sheet, header) {
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  sheet.setFrozenRows(1);
}

/** 가상 예산: 부서 3 × 항목 4 */
function sampleBudgets_() {
  return [
    ['기획팀', '회의비', 3000000],
    ['기획팀', '도서구입비', 1000000],
    ['기획팀', '교육비', 5000000],
    ['기획팀', '소모품비', 2000000],
    ['개발팀', '회의비', 2000000],
    ['개발팀', '도서구입비', 2000000],
    ['개발팀', '교육비', 8000000],
    ['개발팀', '소모품비', 3000000],
    ['디자인팀', '회의비', 1500000],
    ['디자인팀', '도서구입비', 1500000],
    ['디자인팀', '교육비', 4000000],
    ['디자인팀', '소모품비', 2500000]
  ];
}

/**
 * 가상 지출 30건: [일자, 부서, 항목, 금액, 내용, 작성자]
 * 시연용: 기획팀 회의비 95%, 개발팀 소모품비 95%, 디자인팀 도서구입비 108%(초과)
 */
function sampleExpenses_() {
  return [
    ['2026-01-15', '기획팀', '회의비', 420000, '신년 기획회의 다과', '홍길동'],
    ['2026-03-10', '기획팀', '회의비', 650000, '분기 전략회의 식대', '홍길동'],
    ['2026-06-20', '기획팀', '회의비', 880000, '상반기 워크숍 회의실 대관', '김철수'],
    ['2026-09-05', '기획팀', '회의비', 900000, '하반기 계획 회의 식대', '홍길동'],
    ['2026-02-11', '기획팀', '도서구입비', 180000, '기획 관련 도서 5권', '김철수'],
    ['2026-11-25', '기획팀', '도서구입비', 95000, '정기 간행물 구독', '홍길동'],
    ['2026-05-22', '기획팀', '교육비', 1200000, '데이터 분석 외부교육', '김철수'],
    ['2026-10-14', '기획팀', '교육비', 900000, '보고서 작성 교육', '홍길동'],
    ['2026-04-03', '기획팀', '소모품비', 230000, '사무용품 일괄 구매', '홍길동'],
    ['2026-08-19', '기획팀', '소모품비', 310000, '프린터 토너', '김철수'],
    ['2026-01-20', '개발팀', '회의비', 300000, '킥오프 미팅 다과', '이영희'],
    ['2026-07-08', '개발팀', '회의비', 450000, '코드 리뷰 데이 식대', '박민수'],
    ['2026-02-25', '개발팀', '도서구입비', 560000, '기술 서적 12권', '박민수'],
    ['2026-06-11', '개발팀', '도서구입비', 740000, '클라우드 관련 도서', '이영희'],
    ['2026-03-18', '개발팀', '교육비', 2500000, '클라우드 자격증 과정', '이영희'],
    ['2026-08-27', '개발팀', '교육비', 1800000, '보안 교육', '박민수'],
    ['2026-11-05', '개발팀', '교육비', 2200000, '컨퍼런스 참가비', '이영희'],
    ['2026-04-14', '개발팀', '소모품비', 890000, '키보드·마우스 교체', '박민수'],
    ['2026-09-23', '개발팀', '소모품비', 1250000, '모니터 받침대·케이블', '이영희'],
    ['2026-12-02', '개발팀', '소모품비', 720000, '테스트용 소모품', '박민수'],
    ['2026-01-28', '디자인팀', '회의비', 210000, '디자인 리뷰 다과', '정수진'],
    ['2026-07-30', '디자인팀', '회의비', 340000, '협업 회의 식대', '최민호'],
    ['2026-03-04', '디자인팀', '도서구입비', 480000, '디자인 레퍼런스 도서', '정수진'],
    ['2026-06-17', '디자인팀', '도서구입비', 620000, '타이포그래피 도서', '최민호'],
    ['2026-10-21', '디자인팀', '도서구입비', 520000, '디자인 연감', '정수진'],
    ['2026-04-22', '디자인팀', '교육비', 1500000, 'UX 리서치 교육', '최민호'],
    ['2026-09-15', '디자인팀', '교육비', 950000, '모션 디자인 강좌', '정수진'],
    ['2026-02-09', '디자인팀', '소모품비', 380000, '드로잉 용품', '최민호'],
    ['2026-05-13', '디자인팀', '소모품비', 270000, '출력 용지', '정수진'],
    ['2026-11-18', '디자인팀', '소모품비', 410000, '색상 견본 구매', '최민호']
  ];
}
