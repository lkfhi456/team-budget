/**
 * 팀 예산관리 — Apps Script 웹앱
 * 데이터는 모두 가상 데이터다. 실제 예산 데이터를 넣지 않는다 (prd.md 7절 보안 한계 참고).
 */

// ===== 상수 =====
var SHEET = { BUDGET: '예산', EXPENSE: '지출', HISTORY: '변경이력' };

var HEADERS = {
  BUDGET: ['부서', '항목', '연간예산'],
  EXPENSE: ['ID', '일자', '부서', '항목', '금액', '내용', '작성자', '상태', '수정일시'],
  HISTORY: ['일시', '작업', '대상ID', '이전값', '새값']
};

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

var ACTIONS = {
  getMeta: function () { return getMeta_(); },
  listExpenses: function (p) { return listExpenses_(p); },
  getSummary: function (p) { return getSummary_(p); },
  createExpense: function (p) { return createExpense_(p); },
  updateExpense: function (p) { return updateExpense_(p); },
  deleteExpense: function (p) { return deleteExpense_(p); },
  listHistory: function (p) { return listHistory_(p); }
};

/** 동작 확인용 */
function doGet() {
  return json_({ ok: true, data: 'alive' });
}

/**
 * 화면은 POST + Content-Type: text/plain 으로 JSON 문자열을 보낸다.
 * 본문: { action: '...', payload: {...} }
 */
function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var handler = ACTIONS[body.action];
    if (!handler) return json_({ ok: false, error: '알 수 없는 요청입니다: ' + body.action });
    var result = handler(body.payload || {});
    var res = { ok: true, data: result.data };
    if (result.warnings && result.warnings.length) res.warnings = result.warnings;
    return json_(res);
  } catch (err) {
    return json_({ ok: false, error: err.message || String(err) });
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
  var author = String(p.author || '').trim();
  var amount = Number(p.amount);

  if (!isValidDate_(date)) errors.push('일자는 yyyy-MM-dd 형식의 올바른 날짜여야 합니다.');
  if (!Number.isInteger(amount) || amount <= 0) errors.push('금액은 0보다 큰 정수여야 합니다.');
  else if (amount > 1000000000) errors.push('금액이 너무 큽니다 (10억 원 이하).');
  if (!author) errors.push('작성자를 입력하세요.');
  if (author.length > 30) errors.push('작성자는 30자 이하로 입력하세요.');
  if (memo.length > 200) errors.push('내용은 200자 이하로 입력하세요.');

  var registered = readBudgets_().some(function (b) { return b.dept === dept && b.item === item; });
  if (!registered) errors.push('등록되지 않은 부서·항목입니다: ' + dept + ' / ' + item);

  if (errors.length) throw new Error(errors.join(' '));
  return { date: date, dept: dept, item: item, amount: amount, memo: memo, author: author };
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

function appendHistory_(action, id, before, after) {
  var sheet = ss_().getSheetByName(SHEET.HISTORY);
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS.HISTORY.length)
    .setValues([[now_(), action, id, toHistoryJson_(before), toHistoryJson_(after)]]);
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

function createExpense_(p) {
  var v = validate_(p);
  var saved = withLock_(function () {
    var x = {
      id: nextId_(), date: v.date, dept: v.dept, item: v.item, amount: v.amount,
      memo: v.memo, author: v.author, status: STATUS.ACTIVE, updatedAt: now_()
    };
    var sheet = ss_().getSheetByName(SHEET.EXPENSE);
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS.EXPENSE.length).setValues([toRow_(x)]);
    appendHistory_('등록', x.id, null, x);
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

function updateExpense_(p) {
  var v = validate_(p);
  var saved = withLock_(function () {
    var before = findExpense_(p.id);
    if (before.status === STATUS.DELETED) throw new Error('삭제된 지출은 수정할 수 없습니다: ' + before.id);

    var same = ['date', 'dept', 'item', 'amount', 'memo', 'author']
      .every(function (k) { return before[k] === v[k]; });
    if (same) throw new Error('바뀐 내용이 없습니다.');

    var after = {
      id: before.id, date: v.date, dept: v.dept, item: v.item, amount: v.amount,
      memo: v.memo, author: v.author, status: before.status, updatedAt: now_()
    };
    ss_().getSheetByName(SHEET.EXPENSE)
      .getRange(before.row, 1, 1, HEADERS.EXPENSE.length).setValues([toRow_(after)]);
    delete before.row;
    appendHistory_('수정', after.id, before, after);
    return after;
  });
  return { data: saved, warnings: checkOverBudget_(saved.dept, saved.item, saved.date) };
}

// ===== 6단계: 삭제 (소프트 삭제) =====

/** 행을 지우지 않고 상태만 '삭제'로 바꾼다 */
function deleteExpense_(p) {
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
    appendHistory_('삭제', after.id, before, after);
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
      after: parseJson_(r[4])
    });
  }
  return { data: out };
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
