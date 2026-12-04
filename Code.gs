/**
 * Hệ thống điểm danh nhân viên bằng QR + selfie + GPS + đồng bộ PMCC
 * Công Ty Cổ Phần Liwayway VN
 */

var TZ = 'Asia/Ho_Chi_Minh';
var SHEET_LOG = 'ChamCong';
var SHEET_STAFF = 'NhanVien';
var SHEET_CANCEL = 'DaHuy';
var SHEET_SQLQ = 'HangDoiSQL';
var FOLDER_NAME = 'DiemDanh_Anh';
var SPREADSHEET_ID = ''; // Để trống nếu script gắn trực tiếp vào Sheet

var STALE_SECONDS = 180;
var MIN_GAP_SECONDS = 60;
var MAX_SHIFT_HOURS = 16;
var BREAK_MINUTES = 0;
var SHIFT_START_TIME = '08:00';
var GEOFENCE_RADIUS_M = 100;

var C = {
  DATE:1, CODE:2, NAME:3, IN:4, OUT:5, HOURS:6, PHOTO_IN:7, PHOTO_OUT:8, WARN:9,
  DEV_IN:10, DEV_OUT:11, LAT:12, LNG:13, ACCURACY:14, DISTANCE:15,
  LAT_IN:16, LNG_IN:17, ACC_IN:18, DIST_IN:19, LAT_OUT:20, LNG_OUT:21, ACC_OUT:22, DIST_OUT:23
};
var HEADERS = [
  'Ngày','Mã NV','Họ tên','Giờ vào','Giờ ra','Số giờ','Ảnh vào','Ảnh ra','Cảnh báo',
  'Thiết bị vào','Thiết bị ra','Vĩ độ gần nhất','Kinh độ gần nhất','Sai số GPS gần nhất (m)','Khoảng cách gần nhất (m)',
  'Vĩ độ vào','Kinh độ vào','Sai số GPS vào (m)','Khoảng cách vào (m)',
  'Vĩ độ ra','Kinh độ ra','Sai số GPS ra (m)','Khoảng cách ra (m)'
];
var SQLQ_HEADERS = ['EventId', 'Thời điểm', 'Loại', 'Dữ liệu (JSON)', 'Trạng thái', 'Số lần thử', 'Lỗi gần nhất', 'Gửi lúc'];
var SQL_BATCH = 20, SQL_MAX_BATCHES = 5, SQL_MAX_ATTEMPTS = 20, SQL_KEEP_DAYS = 3;

// Khuyên chạy setAdminCredentials() một lần để lưu thông tin thật trong ScriptProperties
const ADMIN_CONFIG = { username: "admin", password: "Admin123" };

function getSS_() {
  var id = SPREADSHEET_ID || PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(String(id).trim());
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw new Error('Chưa cấu hình SPREADSHEET_ID trong Code.gs.');
  return active;
}

function cacheJson_(key, ttlSec, loader) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var val = loader();
  if (val !== null && val !== undefined) {
    try {
      var s = JSON.stringify(val);
      if (s.length < 90000) cache.put(key, s, ttlSec);
    } catch (e) {}
  }
  return val;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = String(p.action || '');
  var callback = String(p.callback || 'callback').replace(/[^\w.$]/g, '');
  var result;
  try {
    if (action === 'getName') result = getName(p.code);
    else if (action === 'getPublicConfig') result = getPublicConfig();
    else if (action === 'health') result = { ok: true, service: 'attendance-api' };
    else result = { success: false, message: 'API action không hợp lệ.' };
  } catch (err) { result = { success: false, message: String(err) }; }
  return ContentService.createTextOutput(callback + '(' + JSON.stringify(result) + ');')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

function doPost(e) {
  var payload = {}, nonce = '';
  try {
    var rawPayload = '';
    if (e && e.parameter && e.parameter.payload) rawPayload = e.parameter.payload;
    else if (e && e.postData && e.postData.contents) {
      rawPayload = e.postData.contents.indexOf('payload=') === 0
        ? decodeURIComponent(e.postData.contents.substring(8))
        : e.postData.contents;
    }
    payload = JSON.parse(rawPayload || '{}');
    nonce = String(payload.nonce || '');
    var action = String(payload.action || '');

    if (action === 'sqlPull' || action === 'sqlAck') {
      return ContentService.createTextOutput(JSON.stringify(sqlAgentApi_(action, payload)))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var d = payload.data || {}, result;
    if (action === 'checkAdminLogin') result = checkAdminLogin(d.username, d.password);
    else if (action === 'logoutAdmin') result = logoutAdmin(d.token);
    else if (action === 'getAdminDashboardData') result = getAdminDashboardData(d.token, d.date);
    else if (action === 'submitCheckin') result = submitCheckin(d);
    else if (action === 'getName') result = getName(d.code);
    else if (action === 'getPhoto') result = getPhoto(d.token, d.fileId);
    else if (action === 'getThumbs') result = getThumbs(d.token, d.ids);
    else if (action === 'cancelAttendance') result = cancelAttendance(d);
    else if (action === 'saveGeofence') result = saveGeofence(d.token, d.lat, d.lng, d.radius);
    else if (action === 'exportPmcc') result = exportPmcc(d.token, d.from, d.to, d.skipWarned);
    else if (action === 'exportAttlogDat') result = exportAttlogDat_(d.token, d.from, d.to, d.skipWarned);
    else if (action === 'getPresentEmployees') result = getPresentEmployees_(d.token, d.date, d.mode);
    else result = { success: false, ok: false, message: 'API action không hợp lệ.' };

    return postMessageHtml_(nonce, result);
  } catch (err) {
    return postMessageHtml_(nonce, { success: false, ok: false, message: 'Lỗi hệ thống: ' + err.toString() });
  }
}

function postMessageHtml_(nonce, result) {
  var html = '<!doctype html><meta charset="utf-8"><body><script>' +
    'var m={type:"DD_API_RESULT",nonce:' + JSON.stringify(nonce) + ',result:' + JSON.stringify(result).replace(/</g, '\\u003c') + '};' +
    'try{window.top.postMessage(m,"*")}catch(e){}' +
    'try{window.parent.postMessage(m,"*")}catch(e){}' +
    '<\/script></body>';
  return HtmlService.createHtmlOutput(html).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getAdminCredentials_() {
  var props = PropertiesService.getScriptProperties();
  return {
    username: props.getProperty('ADMIN_USERNAME') || ADMIN_CONFIG.username,
    password: props.getProperty('ADMIN_PASSWORD') || ADMIN_CONFIG.password
  };
}

function checkAdminLogin(username, password) {
  var c = getAdminCredentials_();
  if (String(username || '').trim() === c.username && String(password || '') === c.password) {
    var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put('admin:' + token, '1', 21600);
    return { success: true, token: token };
  }
  Utilities.sleep(500);
  return { success: false, message: 'Sai tài khoản hoặc mật khẩu!' };
}

function isAdminTokenValid_(token) {
  return !!token && CacheService.getScriptCache().get('admin:' + String(token)) === '1';
}

function logoutAdmin(token) {
  if (token) CacheService.getScriptCache().remove('admin:' + String(token));
  return { success: true };
}

function setAdminCredentials() {
  var username = 'admin';
  var password = 'THAY_BANG_MAT_KHAU_MOI_DAI_VA_KHO_DOAN';
  if (!username || !password || password === 'THAY_BANG_MAT_KHAU_MOI_DAI_VA_KHO_DOAN' || password.length < 6) {
    throw new Error('Hãy sửa username/password trong setAdminCredentials(); mật khẩu cần ít nhất 6 ký tự.');
  }
  PropertiesService.getScriptProperties().setProperties({ ADMIN_USERNAME: username, ADMIN_PASSWORD: password }, false);
  return 'Đã cập nhật thông tin đăng nhập Admin.';
}

function setup() {
  getSS_().setSpreadsheetTimeZone(TZ);
  getLogSheet_();
  getStaffSheet_();
  getFolder_();
  return 'Đã sẵn sàng';
}

function getLogSheet_() {
  var ss = getSS_(), sh = ss.getSheetByName(SHEET_LOG);
  if (!sh) {
    sh = ss.insertSheet(SHEET_LOG);
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sh.getRange('A:A').setNumberFormat('dd/MM/yyyy');
    sh.getRange('D:E').setNumberFormat('dd/MM/yyyy HH:mm:ss');
    sh.getRange('F:F').setNumberFormat('0.00');
    sh.setColumnWidth(C.NAME, 180);
    sh.setColumnWidth(C.IN, 150);
    sh.setColumnWidth(C.OUT, 150);
    sh.setColumnWidth(C.WARN, 280);
  }
  return sh;
}

function getStaffSheet_() {
  var ss = getSS_(), sh = ss.getSheetByName(SHEET_STAFF);
  if (!sh) {
    sh = ss.insertSheet(SHEET_STAFF);
    sh.appendRow(['Mã NV', 'Họ tên', 'Phòng ban', 'Bộ phận', 'Chức vụ', 'Mã AC']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6).setFontWeight('bold');
  }
  return sh;
}

function getCancelSheet_() {
  var ss = getSS_(), sh = ss.getSheetByName(SHEET_CANCEL);
  if (!sh) {
    sh = ss.insertSheet(SHEET_CANCEL);
    sh.appendRow(['Thời điểm hủy', 'Người hủy', 'Loại hủy', 'Lý do'].concat(HEADERS));
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADERS.length + 4).setFontWeight('bold');
    sh.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  }
  return sh;
}

function getFolder_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var folder = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

function normHeader_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
}

function staffColumns_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 5);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(normHeader_);
  function find(names, def) {
    for (var i = 0; i < head.length; i++) if (names.indexOf(head[i]) !== -1) return i;
    return def;
  }
  return {
    code: find(['manv', 'manhanvien', 'ma'], 0),
    name: find(['hoten', 'hovaten', 'ten'], 1),
    phongban: find(['phongban'], 2),
    bophan: find(['bophan'], 3),
    chucvu: find(['chucvu'], 4),
    ac: find(['maac', 'ac', 'acno', 'acid', 'macc', 'machamcong'], 5)
  };
}

function loadAllStaff_() {
  return cacheJson_('staff:all:v1', 600, function () {
    var sh = getStaffSheet_(), last = sh.getLastRow();
    if (last < 2) return null;
    var cols = staffColumns_(sh);
    var width = Math.min(Math.max(sh.getLastColumn(), cols.ac + 1, 5), sh.getMaxColumns());
    var rows = sh.getRange(2, 1, last - 1, width).getValues();
    var cell = function (r, i) { return i < r.length && r[i] !== undefined && r[i] !== null ? String(r[i]).trim() : ''; };
    var out = {};
    rows.forEach(function (r) {
      var code = cell(r, cols.code).toUpperCase();
      if (!code) return;
      out[code] = {
        id: code,
        name: cell(r, cols.name),
        phongban: cell(r, cols.phongban),
        bophan: cell(r, cols.bophan),
        chucvu: cell(r, cols.chucvu),
        ac: cell(r, cols.ac)
      };
    });
    return Object.keys(out).length ? out : null;
  });
}

function staffMap_() {
  var all = loadAllStaff_();
  if (!all) return null;
  var map = {};
  Object.keys(all).forEach(function (k) { map[k] = all[k].name; });
  return map;
}

function staffAcMap_() {
  var all = loadAllStaff_(), map = {};
  if (!all) return map;
  Object.keys(all).forEach(function (k) { if (all[k].ac) map[k] = all[k].ac; });
  return map;
}

function staffAcCode_(code) {
  var map = staffAcMap_();
  return map[String(code || '').trim().toUpperCase()] || '';
}

function getGeofence_() {
  return cacheJson_('cfg:geofence', 1800, function () {
    var sh = getSS_().getSheetByName('CauHinh'), out = { lat: null, lng: null, radius: GEOFENCE_RADIUS_M };
    if (!sh || sh.getLastRow() < 1) return out;
    sh.getRange(1, 1, sh.getLastRow(), 2).getValues().forEach(function (r) {
      var key = String(r[0] || '').trim(), raw = r[1];
      if (key === 'GEOFENCE_LAT') out.lat = raw === '' || raw === null ? null : Number(raw);
      if (key === 'GEOFENCE_LNG') out.lng = raw === '' || raw === null ? null : Number(raw);
    });
    if (out.lat === null || !isFinite(out.lat) || out.lat < -90 || out.lat > 90) out.lat = null;
    if (out.lng === null || !isFinite(out.lng) || out.lng < -180 || out.lng > 180) out.lng = null;
    out.radius = GEOFENCE_RADIUS_M;
    return out;
  });
}

function getPublicConfig() {
  var g = getGeofence_();
  return { success: true, geofence: { lat: g.lat, lng: g.lng, radius: g.radius, enabled: g.lat !== null && g.lng !== null } };
}

function saveGeofence(token, lat, lng, radius) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn.' };
  lat = Number(lat); lng = Number(lng); radius = Number(radius);
  if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lng) || lng < -180 || lng > 180 || radius !== GEOFENCE_RADIUS_M)
    return { success: false, message: 'Tọa độ không hợp lệ. Bán kính hệ thống cố định ' + GEOFENCE_RADIUS_M + ' m.' };
  var ss = getSS_(), sh = ss.getSheetByName('CauHinh') || ss.insertSheet('CauHinh');
  sh.clearContents();
  sh.getRange(1, 1, 3, 2).setValues([['GEOFENCE_LAT', lat], ['GEOFENCE_LNG', lng], ['GEOFENCE_RADIUS', radius]]);
  CacheService.getScriptCache().remove('cfg:geofence');
  return { success: true, message: 'Đã lưu vị trí và bán kính điểm danh.', geofence: { lat: lat, lng: lng, radius: radius, enabled: true } };
}

function distanceMeters_(lat1, lon1, lat2, lon2) {
  var R = 6371000, rad = Math.PI / 180;
  var p1 = Number(lat1) * rad, p2 = Number(lat2) * rad;
  var dp = (Number(lat2) - Number(lat1)) * rad, dl = (Number(lon2) - Number(lon1)) * rad;
  var a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
  a = Math.max(0, Math.min(1, a));
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isDate_(v) { return v instanceof Date && !isNaN(v.getTime()); }
function fmt_(d, f) { return Utilities.formatDate(d, TZ, f); }
function rowDateIso_(v) {
  if (isDate_(v)) return fmt_(v, 'yyyy-MM-dd');
  var p = String(v || '').split('/');
  return p.length === 3 ? (p[2] + '-' + p[1].padStart(2, '0') + '-' + p[0].padStart(2, '0')) : '';
}

function hoursFormula_(row) {
  return '=IF(AND(ISNUMBER(D' + row + '),ISNUMBER(E' + row + ')),MAX(0,ROUND((E' + row + '-D' + row + ')*24-' + BREAK_MINUTES + '/60,2)),"")';
}

function addWarn_(sh, row, text) {
  var cell = sh.getRange(row, C.WARN), old = String(cell.getValue() || '').trim();
  cell.setValue(old ? old + '; ' + text : text);
  sh.getRange(row, 1, 1, HEADERS.length).setBackground('#fde8dc');
}

function getName(code) {
  var map = staffMap_(), key = String(code || '').trim().toUpperCase();
  var res = map ? { listed: true, name: map[key] || '' } : { listed: false, name: '' };
  if (key && (!map || map[key])) res.shift = shiftState_(key);
  return res;
}

function shiftState_(code) {
  var sh = getLogSheet_(), last = sh.getLastRow();
  if (last < 2) return { state: 'none' };
  var n = Math.min(last - 1, 1000);
  var rows = sh.getRange(last - n + 1, 1, n, C.OUT).getValues();
  var now = new Date();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][C.CODE - 1]).toUpperCase() !== code) continue;
    var rin = isDate_(rows[i][C.IN - 1]) ? rows[i][C.IN - 1] : null;
    var rout = isDate_(rows[i][C.OUT - 1]) ? rows[i][C.OUT - 1] : null;
    var out = {
      state: 'none',
      timeIn: rin ? fmt_(rin, 'HH:mm') : '', dateIn: rin ? fmt_(rin, 'dd/MM') : '',
      timeOut: rout ? fmt_(rout, 'HH:mm') : '', dateOut: rout ? fmt_(rout, 'dd/MM') : ''
    };
    if (rin && !rout) {
      var h = (now - rin) / 3600000;
      out.state = h >= MAX_SHIFT_HOURS ? 'stale' : 'open';
      out.hours = Math.round(h * 10) / 10;
    } else if (rin && rout) out.state = 'done';
    return out;
  }
  return { state: 'none' };
}

function submitCheckin(data) {
  data = data || {};
  var code = String(data.code || '').trim().toUpperCase().slice(0, 30);
  var name = String(data.name || '').trim().slice(0, 80);
  var isOut = data.type === 'out';
  var device = String(data.device || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  var age = Math.max(0, Math.min(Number(data.photoAgeSec) || 0, 31536000));
  var photo = String(data.photo || '');
  if (!code || !name) return { ok: false, message: 'Hãy nhập họ tên và mã nhân viên.' };

  var m = photo.match(/^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/);
  if (!m) return { ok: false, message: 'Chưa có ảnh selfie hợp lệ. Hãy chụp lại.' };
  if (m[1].length > 600000) return { ok: false, message: 'Ảnh quá lớn. Hãy chụp lại.' };

  var gps = data.location || {};
  var lat = Number(gps.lat), lng = Number(gps.lng), accuracy = Number(gps.accuracy);
  if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lng) || lng < -180 || lng > 180)
    return { ok: false, message: 'Không lấy được vị trí GPS. Hãy bật quyền vị trí và thử lại.' };
  if (!isFinite(accuracy) || accuracy <= 0 || accuracy > 100)
    return { ok: false, message: 'Độ chính xác GPS chưa đạt (cần sai số không quá 100 m). Hãy thử lại ngoài trời.' };

  var fence = getGeofence_();
  if (fence.lat === null || fence.lng === null)
    return { ok: false, message: 'Admin chưa cấu hình vị trí và bán kính điểm danh.' };
  var distance = Math.round(distanceMeters_(lat, lng, fence.lat, fence.lng));
  if (distance > fence.radius)
    return { ok: false, message: 'Bạn đang cách điểm danh ' + distance + ' m, vượt bán kính cho phép ' + fence.radius + ' m.' };

  var map = staffMap_();
  if (map) {
    if (!map[code]) return { ok: false, message: 'Mã nhân viên không có trong danh sách. Hãy kiểm tra lại mã.' };
    name = map[code];
  }

  // Tạo ảnh Drive ngoài ScriptLock để giảm thời gian giữ khóa lúc cao điểm
  var now = new Date();
  var fileName = fmt_(now, 'yyyyMMdd_HHmmss') + '_' + code + '_' + (isOut ? 'ra' : 'vao') + '.jpg';
  var blob = Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/jpeg', fileName);
  var pfile = getFolder_().createFile(blob);
  var trashUploaded = function () { try { pfile.setTrashed(true); } catch (e) {} };

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    trashUploaded();
    return { ok: false, message: 'Hệ thống đang bận, vui lòng thử lại sau vài giây.' };
  }

  try {
    var sh = getLogSheet_();
    now = new Date();
    var nowTxt = fmt_(now, 'HH:mm:ss'), today = fmt_(now, 'dd/MM/yyyy');
    var last = sh.getLastRow();
    var start = last >= 2 ? Math.max(2, last - 1199) : 2;
    var rows = last >= 2 ? sh.getRange(start, 1, last - start + 1, HEADERS.length).getValues() : [];

    var idx = -1;
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][C.CODE - 1]).toUpperCase() === code) { idx = i; break; }
    }
    var prev = idx >= 0 ? rows[idx] : null;
    var prevRow = idx >= 0 ? start + idx : 0;
    var prevIn = prev && isDate_(prev[C.IN - 1]) ? prev[C.IN - 1] : null;
    var prevOut = prev && isDate_(prev[C.OUT - 1]) ? prev[C.OUT - 1] : null;
    var open = !!prevIn && !prevOut;
    var openHours = open ? (now - prevIn) / 3600000 : 0;
    var lastEvent = prevOut || prevIn;

    if (lastEvent && (now - lastEvent) / 1000 < MIN_GAP_SECONDS) {
      trashUploaded();
      return { ok: false, message: 'Bạn vừa điểm danh xong. Vui lòng đợi ' + MIN_GAP_SECONDS + ' giây nếu cần gửi lại.' };
    }
    if (!isOut && open && openHours < MAX_SHIFT_HOURS) {
      trashUploaded();
      return { ok: false, message: 'Bạn đã vào ca lúc ' + fmt_(prevIn, 'HH:mm') + ' ngày ' + fmt_(prevIn, 'dd/MM') + ' và chưa ra ca. Muốn kết thúc ca thì chọn "Ra ca".' };
    }
    if (isOut && !open && prevIn && prevOut && (now - prevOut) / 3600000 < 2) {
      trashUploaded();
      return { ok: false, message: 'Bạn đã ra ca lúc ' + fmt_(prevOut, 'HH:mm') + '. Không cần điểm danh ra ca lần nữa.' };
    }
    if (isOut && !(open && openHours <= MAX_SHIFT_HOURS)) {
      if (open && openHours > MAX_SHIFT_HOURS) addWarn_(sh, prevRow, 'Quên điểm danh ra ca');
      trashUploaded();
      return { ok: false, name: name, message: 'Không tìm thấy lượt vào ca hợp lệ. Vui lòng chọn VÀO CA trước khi chọn RA CA.' };
    }

    var warns = [];
    if (age > STALE_SECONDS) warns.push((isOut ? 'Ảnh ra' : 'Ảnh vào') + ' cũ ' + Math.round(age / 60) + ' phút');
    if (device) {
      var others = {};
      rows.forEach(function (r) {
        var rc = String(r[C.CODE - 1]).toUpperCase();
        if (!rc || rc === code) return;
        var inToday = isDate_(r[C.IN - 1]) && fmt_(r[C.IN - 1], 'dd/MM/yyyy') === today;
        var outToday = isDate_(r[C.OUT - 1]) && fmt_(r[C.OUT - 1], 'dd/MM/yyyy') === today;
        if ((inToday && String(r[C.DEV_IN - 1]) === device) || (outToday && String(r[C.DEV_OUT - 1]) === device)) others[rc] = true;
      });
      var n = Object.keys(others).length;
      if (n > 0) warns.push('Thiết bị này đã điểm danh cho ' + n + ' mã khác hôm nay');
    }

    var url = pfile.getUrl(), link = '=HYPERLINK("' + url + '","Xem ảnh")';
    if (!isOut) {
      if (open && openHours >= MAX_SHIFT_HOURS) addWarn_(sh, prevRow, 'Quên điểm danh ra ca');
      sh.appendRow([now, code, name, now, '', '', '', '', warns.join('; '), device, '', lat, lng, accuracy, distance, lat, lng, accuracy, distance, '', '', '', '']);
      var row = sh.getLastRow();
      sh.getRange(row, C.DATE).setNumberFormat('dd/MM/yyyy');
      sh.getRange(row, C.IN).setNumberFormat('dd/MM/yyyy HH:mm:ss');
      sh.getRange(row, C.OUT).setNumberFormat('dd/MM/yyyy HH:mm:ss');
      sh.getRange(row, C.HOURS).setFormula(hoursFormula_(row)).setNumberFormat('0.00');
      sh.getRange(row, C.PHOTO_IN).setFormula(link);
      if (warns.length) sh.getRange(row, 1, 1, HEADERS.length).setBackground('#fde8dc');
      sqlEnqueueCheckin_('IN', now, fmt_(now, 'yyyy-MM-dd'), code, name, device, pfile.getId(), url, lat, lng, accuracy, distance, warns);
      return { ok: true, name: name, message: 'Đã vào ca lúc ' + nowTxt + ' ngày ' + today + '.' };
    }

    sh.getRange(prevRow, C.OUT).setValue(now).setNumberFormat('dd/MM/yyyy HH:mm:ss');
    sh.getRange(prevRow, C.PHOTO_OUT).setFormula(link);
    sh.getRange(prevRow, C.DEV_OUT).setValue(device);
    sh.getRange(prevRow, C.LAT, 1, 4).setValues([[lat, lng, accuracy, distance]]);
    sh.getRange(prevRow, C.LAT_OUT, 1, 4).setValues([[lat, lng, accuracy, distance]]);
    sh.getRange(prevRow, C.HOURS).setFormula(hoursFormula_(prevRow)).setNumberFormat('0.00');
    warns.forEach(function (w) { addWarn_(sh, prevRow, w); });
    sqlEnqueueCheckin_('OUT', now, fmt_(prevIn, 'yyyy-MM-dd'), code, name, device, pfile.getId(), url, lat, lng, accuracy, distance, warns);

    var worked = Math.max(0, openHours - BREAK_MINUTES / 60);
    var hh = Math.floor(worked), mm = Math.round((worked - hh) * 60);
    if (mm === 60) { hh += 1; mm = 0; }
    return { ok: true, name: name, message: 'Đã ra ca lúc ' + nowTxt + '. Hôm nay bạn làm ' + hh + ' giờ ' + mm + ' phút.' };
  } finally {
    lock.releaseLock();
  }
}

function getAdminDashboardData(token, targetDateStr) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.' };
  try {
    var sheetDD = getLogSheet_(), allEmployees = loadAllStaff_() || {};
    var filterDateStr = targetDateStr || fmt_(new Date(), 'yyyy-MM-dd');
    var records = [], checkedInCodes = {}, countIn = 0, countOut = 0, countWarn = 0, countLate = 0;

    var lastRowDD = sheetDD.getLastRow();
    if (lastRowDD >= 2) {
      var dateCol = sheetDD.getRange(2, C.DATE, lastRowDD - 1, 1).getValues();
      var minIdx = -1, maxIdx = -1;
      for (var i = 0; i < dateCol.length; i++) {
        if (rowDateIso_(dateCol[i][0]) === filterDateStr) {
          if (minIdx === -1) minIdx = i;
          maxIdx = i;
        }
      }
      if (minIdx !== -1) {
        var ddRange = sheetDD.getRange(2 + minIdx, 1, maxIdx - minIdx + 1, HEADERS.length);
        var ddData = ddRange.getValues(), ddFormulas = ddRange.getFormulas();
        var shiftParts = SHIFT_START_TIME.split(':');
        var shiftMinutes = Number(shiftParts[0]) * 60 + Number(shiftParts[1]);

        ddData.forEach(function (row, idx) {
          if (rowDateIso_(row[C.DATE - 1]) !== filterDateStr) return;
          var code = String(row[C.CODE - 1] || '').toUpperCase().trim();
          if (!code) return;
          checkedInCodes[code] = true;

          var timeInStr = '--:--', timeOutStr = '--:--', status = 'Đúng giờ';
          if (isDate_(row[C.IN - 1])) {
            timeInStr = fmt_(row[C.IN - 1], 'HH:mm');
            countIn++;
            var tp = timeInStr.split(':');
            if (Number(tp[0]) * 60 + Number(tp[1]) > shiftMinutes) { status = 'Đi trễ'; countLate++; }
          } else status = 'Thiếu giờ vào';

          if (isDate_(row[C.OUT - 1])) {
            timeOutStr = fmt_(row[C.OUT - 1], 'HH:mm');
            countOut++;
            status += ' · Đã ra ca';
          } else if (isDate_(row[C.IN - 1])) status += ' · Đang trong ca';

          var warningText = String(row[C.WARN - 1] || '').trim();
          if (warningText) { countWarn++; status += ' (Có cảnh báo)'; }

          var emp = allEmployees[code];
          var rawIn = ddFormulas[idx][C.PHOTO_IN - 1] || row[C.PHOTO_IN - 1];
          var rawOut = ddFormulas[idx][C.PHOTO_OUT - 1] || row[C.PHOTO_OUT - 1];

          records.push({
            row: 2 + minIdx + idx,
            id: code,
            name: row[C.NAME - 1] || (emp ? emp.name : ''),
            dept: emp ? emp.phongban : 'Nhân sự ngoài danh sách',
            bophan: emp ? emp.bophan : '',
            chucvu: emp ? emp.chucvu : '',
            date: filterDateStr,
            timeIn: timeInStr,
            timeOut: timeOutStr,
            hours: row[C.HOURS - 1] ? Number(row[C.HOURS - 1]).toFixed(2) : '0.00',
            photoIn: driveImageUrl_(rawIn),
            photoOut: driveImageUrl_(rawOut),
            photoInId: driveFileId_(rawIn),
            photoOutId: driveFileId_(rawOut),
            warning: warningText,
            lat: row[C.LAT - 1] || null, lng: row[C.LNG - 1] || null,
            accuracy: row[C.ACCURACY - 1] || null, distance: row[C.DISTANCE - 1] || null,
            latIn: row[C.LAT_IN - 1] || row[C.LAT - 1] || null, lngIn: row[C.LNG_IN - 1] || row[C.LNG - 1] || null,
            accuracyIn: row[C.ACC_IN - 1] || row[C.ACCURACY - 1] || null, distanceIn: row[C.DIST_IN - 1] || row[C.DISTANCE - 1] || null,
            latOut: row[C.LAT_OUT - 1] || null, lngOut: row[C.LNG_OUT - 1] || null,
            accuracyOut: row[C.ACC_OUT - 1] || null, distanceOut: row[C.DIST_OUT - 1] || null,
            status: status
          });
        });
      }
    }

    var allCodes = Object.keys(allEmployees), absentCount = 0;
    allCodes.forEach(function (code) {
      if (!checkedInCodes[code]) {
        absentCount++;
        var emp = allEmployees[code];
        records.push({
          id: code, name: emp.name, dept: emp.phongban, bophan: emp.bophan, chucvu: emp.chucvu,
          date: filterDateStr, timeIn: '--:--', timeOut: '--:--', hours: '0.00',
          photoIn: '', photoOut: '', warning: '', status: 'Vắng mặt'
        });
      }
    });

    var checkedCount = Object.keys(checkedInCodes).length;
    return {
      success: true,
      summary: {
        totalEmployees: allCodes.length || checkedCount,
        totalCheckedIn: checkedCount,
        totalInCa: Math.max(0, countIn - countOut),
        totalLate: countLate,
        totalAbsent: absentCount,
        totalWarning: countWarn
      },
      detailRecords: records
    };
  } catch (error) {
    return { success: false, message: error.toString() };
  }
}

function parseDriveUrl_(cellValue) {
  var value = String(cellValue || '').trim();
  if (!value) return '';
  if (value.charAt(0) === '=' || /HYPERLINK/i.test(value)) {
    var match = value.match(/HYPERLINK\s*\(\s*"([^"]+)"/i);
    if (match && match[1]) return match[1];
  }
  return /^https?:\/\//i.test(value) ? value : '';
}

function driveFileId_(cellValue) {
  var url = parseDriveUrl_(cellValue);
  if (!url) return '';
  var match = url.match(/(?:[?&]id=|\/d\/|\/file\/d\/)([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

function driveImageUrl_(cellValue) {
  var id = driveFileId_(cellValue);
  return id ? 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w1000' : '';
}

function getPhoto(token, fileId) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn.' };
  fileId = String(fileId || '');
  if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return { success: false, message: 'Mã ảnh không hợp lệ.' };
  try {
    var blob = DriveApp.getFileById(fileId).getBlob(), mime = blob.getContentType();
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) return { success: false, message: 'Tệp không phải ảnh hợp lệ.' };
    return { success: true, dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
  } catch (err) { return { success: false, message: 'Không đọc được ảnh. Kiểm tra quyền Drive.' }; }
}

function getThumbs(token, ids) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn.' };
  ids = (Array.isArray(ids) ? ids : []).slice(0, 8);
  var cache = CacheService.getScriptCache(), thumbs = {};
  ids.forEach(function (id) {
    id = String(id || '');
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) return;
    var key = 'thumb:' + id, hit = cache.get(key);
    if (hit) { thumbs[id] = hit; return; }
    try {
      var file = DriveApp.getFileById(id), blob = file.getThumbnail() || file.getBlob(), mime = blob.getContentType();
      if (!/^image\/(jpeg|png|webp)$/.test(mime)) return;
      var dataUrl = 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
      thumbs[id] = dataUrl;
      if (dataUrl.length < 90000) cache.put(key, dataUrl, 21600);
    } catch (err) {}
  });
  return { success: true, thumbs: thumbs };
}

function cancelAttendance(d) {
  d = d || {};
  if (!isAdminTokenValid_(d.token)) return { success: false, message: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.' };
  var row = Number(d.row), code = String(d.code || '').trim().toUpperCase();
  var kind = d.kind === 'out' ? 'out' : (d.kind === 'all' ? 'all' : '');
  var reason = String(d.reason || '').trim().slice(0, 200);
  if (!kind || !code || !isFinite(row) || row < 2) return { success: false, message: 'Yêu cầu hủy không hợp lệ.' };
  if (reason.length < 3) return { success: false, message: 'Hãy nhập lý do hủy.' };

  var actor = getAdminCredentials_().username;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = getLogSheet_();
    if (row > sh.getLastRow()) return { success: false, message: 'Không tìm thấy dòng điểm danh. Hãy tải lại trang.' };
    var rng = sh.getRange(row, 1, 1, HEADERS.length);
    var vals = rng.getValues()[0], forms = rng.getFormulas()[0];
    var rin = isDate_(vals[C.IN - 1]) ? vals[C.IN - 1] : null;
    var rdate = rowDateIso_(vals[C.DATE - 1]);
    var timeIn = String(d.timeIn || '');
    if (String(vals[C.CODE - 1]).toUpperCase() !== code ||
        (d.date && rdate !== String(d.date)) ||
        (timeIn && timeIn !== '--:--' && (!rin || fmt_(rin, 'HH:mm') !== timeIn)))
      return { success: false, message: 'Dữ liệu đã thay đổi. Hãy tải lại trang rồi thử lại.' };
    if (kind === 'out' && !isDate_(vals[C.OUT - 1])) return { success: false, message: 'Dòng này chưa có lượt ra để hủy.' };

    var snap = vals.map(function (v, i) { return forms[i] || v; });
    snap[C.HOURS - 1] = vals[C.HOURS - 1];
    getCancelSheet_().appendRow([new Date(), actor, kind === 'out' ? 'Hủy lượt ra' : 'Hủy cả ca', reason].concat(snap));

    if (kind === 'all') sh.deleteRow(row);
    else {
      sh.getRange(row, C.OUT).clearContent();
      sh.getRange(row, C.PHOTO_OUT).clearContent();
      sh.getRange(row, C.DEV_OUT).clearContent();
      sh.getRange(row, C.LAT_OUT, 1, 4).clearContent();
      sh.getRange(row, C.LAT, 1, 4).setValues([[vals[C.LAT_IN - 1], vals[C.LNG_IN - 1], vals[C.ACC_IN - 1], vals[C.DIST_IN - 1]]]);
    }

    try {
      var evs = [];
      if (kind === 'all' && rin) evs.push({ eventType: 'IN', occurredAt: sqlIso_(rin) });
      if (isDate_(vals[C.OUT - 1])) evs.push({ eventType: 'OUT', occurredAt: sqlIso_(vals[C.OUT - 1]) });
      sqlEnqueue_(kind === 'out' ? 'CANCEL_OUT' : 'CANCEL_ALL', {
        employeeCode: code, workDate: rdate, cancelledEvents: evs,
        reason: reason, cancelledBy: actor, cancelledAt: sqlIso_(new Date())
      });
    } catch (e) { console.error('cancel->sql: ' + e); }

    return { success: true, message: kind === 'out' ? 'Đã hủy lượt ra. Nhân viên có thể ra ca lại.' : 'Đã hủy cả ca. Nhân viên có thể vào ca lại.' };
  } finally {
    lock.releaseLock();
  }
}

// ==================== ĐỒNG BỘ SQL SERVER (HangDoiSQL) ====================
function sqlCfg_() {
  var p = PropertiesService.getScriptProperties();
  var secret = p.getProperty('SQL_API_SECRET');
  if (!secret || p.getProperty('SQL_SYNC') === 'off') return null;
  if (p.getProperty('SQL_MODE') === 'pull') return { mode: 'pull', secret: secret };
  var url = p.getProperty('SQL_API_URL');
  return url ? { mode: 'push', url: url, secret: secret } : null;
}

function sqlIso_(d) { return fmt_(d, "yyyy-MM-dd'T'HH:mm:ssXXX"); }

function getSqlQueueSheet_() {
  var ss = getSS_(), sh = ss.getSheetByName(SHEET_SQLQ);
  if (!sh) {
    sh = ss.insertSheet(SHEET_SQLQ);
    sh.appendRow(SQLQ_HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, SQLQ_HEADERS.length).setFontWeight('bold');
    sh.setColumnWidth(4, 420);
  }
  return sh;
}

function sqlEnqueue_(type, payload) {
  try {
    if (!sqlCfg_()) return;
    var id = Utilities.getUuid();
    payload.eventId = id;
    payload.eventType = type;
    getSqlQueueSheet_().appendRow([id, new Date(), type, JSON.stringify(payload), 'PENDING', 0, '', '']);
  } catch (err) { console.error('sqlEnqueue_: ' + err); }
}

function sqlEnqueueCheckin_(type, now, workDate, code, name, device, fileId, url, lat, lng, accuracy, distance, warns) {
  if (!sqlCfg_()) return;
  var ac = '';
  try { ac = staffAcCode_(code); } catch (e) {}
  sqlEnqueue_(type, {
    occurredAt: sqlIso_(now), workDate: workDate, employeeCode: code, acCode: ac, employeeName: name,
    deviceId: device, photoFileId: fileId, photoUrl: url,
    latitude: lat, longitude: lng, gpsAccuracyM: accuracy, distanceM: distance, warning: (warns || []).join('; ')
  });
}

function sqlSign_(secret, ts, body) {
  var bytes = Utilities.computeHmacSha256Signature(ts + '.' + body, secret);
  return bytes.map(function (b) { return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2); }).join('');
}

function sqlPost_(cfg, body) {
  var ts = String(Math.floor(Date.now() / 1000));
  return UrlFetchApp.fetch(cfg.url, {
    method: 'post', contentType: 'application/json; charset=utf-8', payload: body,
    headers: { 'X-Timestamp': ts, 'X-Signature': sqlSign_(cfg.secret, ts, body) }, muteHttpExceptions: true
  });
}

function syncSqlQueue() {
  var cfg = sqlCfg_();
  if (!cfg || cfg.mode !== 'push') return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var sh = getSqlQueueSheet_(), last = sh.getLastRow();
    if (last < 2) return;
    var rows = sh.getRange(2, 1, last - 1, SQLQ_HEADERS.length).getValues();
    var acMap = staffAcMap_(), next = 0;

    for (var b = 0; b < SQL_MAX_BATCHES; b++) {
      var idx = [], payloads = [];
      while (next < rows.length && idx.length < SQL_BATCH) {
        if (rows[next][4] === 'PENDING' || rows[next][4] === 'THIEU_AC') {
          try {
            var ev = JSON.parse(rows[next][3]);
            if (!ev.acCode && ev.employeeCode) ev.acCode = acMap[String(ev.employeeCode).toUpperCase()] || '';
            if (!ev.acCode) {
              if (rows[next][4] !== 'THIEU_AC') sh.getRange(next + 2, 5, 1, 3).setValues([['THIEU_AC', Number(rows[next][5]) || 0, 'Thiếu Mã chấm công']]);
            } else {
              idx.push(next);
              payloads.push(JSON.stringify(ev));
            }
          } catch (e) {
            sh.getRange(next + 2, 5, 1, 3).setValues([['FAILED', Number(rows[next][5]) || 0, 'JSON hỏng']]);
          }
        }
        next++;
      }
      if (!idx.length) break;

      var okMap = null, errAll = '';
      try {
        var resp = sqlPost_(cfg, '{"events":[' + payloads.join(',') + ']}'), http = resp.getResponseCode();
        if (http === 200) {
          okMap = {};
          (JSON.parse(resp.getContentText()).results || []).forEach(function (r) { okMap[r.eventId] = r; });
        } else errAll = 'HTTP ' + http + ': ' + resp.getContentText().slice(0, 150);
      } catch (err) { errAll = String(err).slice(0, 200); }

      var nowD = new Date();
      idx.forEach(function (i) {
        var id = rows[i][0], attempts = Number(rows[i][5]) || 0, r = okMap && okMap[id];
        var status, error = '', sent = '';
        if (r && r.ok) { status = 'SENT'; sent = nowD; }
        else {
          attempts++;
          error = r ? String(r.error || 'Lỗi không rõ').slice(0, 200) : (errAll || 'Không có phản hồi');
          status = attempts >= SQL_MAX_ATTEMPTS ? 'FAILED' : 'PENDING';
        }
        sh.getRange(i + 2, 5, 1, 4).setValues([[status, attempts, error, sent]]);
      });
      if (errAll) break;
    }

    var cutoff = Date.now() - SQL_KEEP_DAYS * 86400000, removed = 0;
    for (var j = rows.length - 1; j >= 0 && removed < 100; j--) {
      if (rows[j][4] === 'SENT' && isDate_(rows[j][7]) && rows[j][7].getTime() < cutoff) { sh.deleteRow(j + 2); removed++; }
    }
  } finally {
    lock.releaseLock();
  }
}

function setupSqlSync() {
  var url = 'https://api.congty.vn/api/attendance/events';
  var secret = 'THAY_BANG_CHUOI_BI_MAT_DAI_TU_24_KY_TU';
  if (!/^https:\/\//.test(url) || secret.length < 24 || secret.indexOf('THAY_BANG') === 0)
    throw new Error('Hãy sửa url (https) và secret (từ 24 ký tự) trong setupSqlSync() trước khi chạy.');
  PropertiesService.getScriptProperties().setProperties({ SQL_API_URL: url, SQL_API_SECRET: secret, SQL_MODE: 'push', SQL_SYNC: 'on' }, false);
  getSqlQueueSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncSqlQueue') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncSqlQueue').timeBased().everyMinutes(1).create();
  return 'Đã bật đồng bộ SQL chế độ push.';
}

function setupSqlPull() {
  var p = PropertiesService.getScriptProperties(), secret = p.getProperty('SQL_API_SECRET');
  if (!secret || secret.length < 24 || p.getProperty('SQL_MODE') !== 'pull') secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  p.setProperties({ SQL_API_SECRET: secret, SQL_MODE: 'pull', SQL_SYNC: 'on' }, false);
  getSqlQueueSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncSqlQueue') ScriptApp.deleteTrigger(t); });
  Logger.log('SECRET cho agent: ' + secret);
  return 'Đã bật chế độ pull. Xem SECRET trong Execution log và triển khai phiên bản mới Web App.';
}

function disableSqlSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncSqlQueue') ScriptApp.deleteTrigger(t); });
  PropertiesService.getScriptProperties().setProperty('SQL_SYNC', 'off');
  return 'Đã tắt đồng bộ SQL.';
}

function sqlSafeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function sqlAgentApi_(action, payload) {
  var cfg = sqlCfg_();
  if (!cfg || cfg.mode !== 'pull') return { ok: false, error: 'Chưa bật chế độ pull (chạy setupSqlPull).' };
  var ts = String(payload.ts || ''), dataStr = String(payload.data || '');
  if (!/^\d{9,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return { ok: false, error: 'Thời gian (ts) sai hoặc lệch quá 5 phút.' };
  if (!sqlSafeEq_(sqlSign_(cfg.secret, ts, action + '.' + dataStr), String(payload.sig || ''))) return { ok: false, error: 'Chữ ký không hợp lệ.' };
  var data;
  try { data = JSON.parse(dataStr || '{}'); } catch (e) { return { ok: false, error: 'data không phải JSON.' }; }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return action === 'sqlPull' ? sqlPull_(data) : sqlAck_(data); }
  finally { lock.releaseLock(); }
}

function sqlPull_(data) {
  var limit = Math.max(1, Math.min(Number(data.limit) || 50, 100));
  var sh = getSqlQueueSheet_(), last = sh.getLastRow();
  if (last < 2) return { ok: true, events: [] };
  var rows = sh.getRange(2, 1, last - 1, SQLQ_HEADERS.length).getValues();
  var acMap = null, events = [];
  for (var i = 0; i < rows.length && events.length < limit; i++) {
    var st = rows[i][4];
    if (st !== 'PENDING' && st !== 'THIEU_AC') continue;
    var ev;
    try { ev = JSON.parse(rows[i][3]); }
    catch (e) { sh.getRange(i + 2, 5, 1, 3).setValues([['FAILED', Number(rows[i][5]) || 0, 'Dữ liệu JSON hỏng']]); continue; }
    if (!acMap) acMap = staffAcMap_();
    var code = String(ev.employeeCode || '').trim();
    var ac = acMap[code.toUpperCase()] || '';
    if (!ac) {
      if (st !== 'THIEU_AC') sh.getRange(i + 2, 5, 1, 3).setValues([['THIEU_AC', Number(rows[i][5]) || 0, 'Mã NV ' + code + ' chưa có Mã chấm công']]);
      continue;
    }
    events.push({
      eventId: String(rows[i][0]), eventType: ev.eventType, occurredAt: ev.occurredAt || '', workDate: ev.workDate || '',
      employeeCode: code, acCode: ac, cancelledEvents: ev.cancelledEvents || []
    });
  }
  return { ok: true, events: events };
}

function sqlAck_(data) {
  var results = Array.isArray(data.results) ? data.results.slice(0, 200) : [];
  var sh = getSqlQueueSheet_(), last = sh.getLastRow();
  if (last < 2 || !results.length) return { ok: true, updated: 0 };
  var n = last - 1;
  var ids = sh.getRange(2, 1, n, 1).getValues();
  var st = sh.getRange(2, 5, n, 4).getValues();
  var pos = {};
  ids.forEach(function (r, i) { pos[String(r[0])] = i; });
  var now = new Date(), updated = 0;
  results.forEach(function (r) {
    var i = pos[String(r.eventId)];
    if (i === undefined) return;
    if (r.ok) st[i] = ['SENT', st[i][1], String(r.note || '').slice(0, 200), now];
    else {
      var attempts = (Number(st[i][1]) || 0) + 1;
      st[i] = [attempts >= SQL_MAX_ATTEMPTS ? 'FAILED' : 'PENDING', attempts, String(r.error || 'Lỗi không rõ').slice(0, 200), ''];
    }
    updated++;
  });
  sh.getRange(2, 5, n, 4).setValues(st);
  var cutoff = Date.now() - SQL_KEEP_DAYS * 86400000, removed = 0;
  for (var j = n - 1; j >= 0 && removed < 100; j--) {
    if (st[j][0] === 'SENT' && isDate_(st[j][3]) && st[j][3].getTime() < cutoff) { sh.deleteRow(j + 2); removed++; }
  }
  return { ok: true, updated: updated };
}

function retrySqlFailed() {
  var sh = getSqlQueueSheet_(), last = sh.getLastRow(), n = 0;
  if (last < 2) return 0;
  var st = sh.getRange(2, 5, last - 1, 2).getValues();
  st.forEach(function (r, i) { if (r[0] === 'FAILED') { sh.getRange(i + 2, 5, 1, 2).setValues([['PENDING', 0]]); n++; } });
  return 'Đã đặt lại ' + n + ' sự kiện.';
}

// ==================== XUẤT PMCC, ATTLOG.DAT & BỐC THĂM ====================
function exportPmcc(token, from, to, skipWarned) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.' };
  from = String(from || ''); to = String(to || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return { success: false, message: 'Khoảng ngày không hợp lệ.' };
  if ((new Date(to) - new Date(from)) / 86400000 > 62) return { success: false, message: 'Chỉ xuất tối đa 62 ngày mỗi lần.' };

  var acMap = staffAcMap_(), punches = [], cancels = [], seen = {}, noAc = {}, badAc = {}, warned = 0, skipped = 0;
  function acOf(code, countMiss) {
    var ac = acMap[String(code).trim().toUpperCase()] || '';
    if (!ac) { if (countMiss) noAc[code] = (noAc[code] || 0) + 1; return ''; }
    if (!/^\d{1,9}$/.test(ac)) { if (countMiss) badAc[code] = ac; return ''; }
    return ac;
  }
  function workDay(dateCell, inCell) {
    return isDate_(dateCell) ? fmt_(dateCell, 'yyyy-MM-dd') : (isDate_(inCell) ? fmt_(inCell, 'yyyy-MM-dd') : '');
  }

  var sh = getLogSheet_(), last = sh.getLastRow();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, C.WARN).getValues().forEach(function (r) {
      var code = String(r[C.CODE - 1] || '').trim();
      if (!code) return;
      var wd = workDay(r[C.DATE - 1], r[C.IN - 1]);
      if (!wd || wd < from || wd > to) return;
      if (String(r[C.WARN - 1] || '').trim()) { warned++; if (skipWarned) { skipped++; return; } }
      var ac = acOf(code, true);
      if (!ac) return;
      [['IN', r[C.IN - 1]], ['OUT', r[C.OUT - 1]]].forEach(function (e) {
        if (!isDate_(e[1])) return;
        var t = fmt_(e[1], 'yyyyMMdd HH:mm:ss'), key = ac + '|' + t;
        if (seen[key]) return;
        seen[key] = 1;
        punches.push({ m: code, a: ac, t: t, k: e[0] });
      });
    });
  }

  var csh = getCancelSheet_(), cl = csh.getLastRow(), cseen = {};
  if (cl >= 2) {
    csh.getRange(2, 1, cl - 1, 4 + C.OUT).getValues().forEach(function (r) {
      var code = String(r[3 + C.CODE] || '').trim();
      if (!code) return;
      var wd = workDay(r[3 + C.DATE], r[3 + C.IN]);
      if (!wd || wd < from || wd > to) return;
      var ac = acOf(code, false);
      if (!ac) return;
      var all = String(r[2] || '').indexOf('cả ca') >= 0;
      [all ? r[3 + C.IN] : null, r[3 + C.OUT]].forEach(function (dt) {
        if (!isDate_(dt)) return;
        var t = fmt_(dt, 'yyyyMMdd HH:mm:ss'), key = ac + '|' + t;
        if (seen[key] || cseen[key]) return;
        cseen[key] = 1;
        cancels.push({ m: code, a: ac, t: t });
      });
    });
  }

  return {
    success: true, from: from, to: to, punches: punches, cancels: cancels,
    noAc: Object.keys(noAc).map(function (k) { return { m: k, n: noAc[k] }; }),
    badAc: Object.keys(badAc).map(function (k) { return { m: k, ac: badAc[k] }; }),
    warned: warned, skippedWarned: skipped
  };
}

function exportAttlogDat_(token, from, to, skipWarned) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.' };
  from = String(from || ''); to = String(to || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return { success: false, message: 'Khoảng ngày không hợp lệ.' };
  if ((new Date(to) - new Date(from)) / 86400000 > 62) return { success: false, message: 'Chỉ xuất tối đa 62 ngày mỗi lần.' };

  var map = staffAcMap_(), sh = getLogSheet_(), last = sh.getLastRow();
  var records = [], missing = {}, invalid = {}, warned = 0, skipped = 0, seen = {};
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, C.WARN).getValues().forEach(function (r) {
      var code = String(r[C.CODE - 1] || '').trim();
      if (!code) return;
      var day = isDate_(r[C.DATE - 1]) ? fmt_(r[C.DATE - 1], 'yyyy-MM-dd') : (isDate_(r[C.IN - 1]) ? fmt_(r[C.IN - 1], 'yyyy-MM-dd') : '');
      if (!day || day < from || day > to) return;
      if (String(r[C.WARN - 1] || '').trim()) { warned++; if (skipWarned) { skipped++; return; } }
      var ac = String(map[code.toUpperCase()] || '').trim();
      if (!ac) { missing[code] = (missing[code] || 0) + 1; return; }
      if (!/^\d{1,9}$/.test(ac)) { invalid[code] = ac; return; }
      [['IN', r[C.IN - 1], 0], ['OUT', r[C.OUT - 1], 1]].forEach(function (e) {
        if (!isDate_(e[1])) return;
        var dt = fmt_(e[1], 'yyyy-MM-dd HH:mm:ss'), key = ac + '|' + dt;
        if (seen[key]) return;
        seen[key] = 1;
        records.push({ ac: ac, datetime: dt, status: e[2], type: e[0], code: code });
      });
    });
  }
  records.sort(function (a, b) { return a.datetime.localeCompare(b.datetime) || Number(a.ac) - Number(b.ac) || a.status - b.status; });
  return {
    success: true, from: from, to: to, records: records,
    missing: Object.keys(missing).map(function (k) { return { code: k, count: missing[k] }; }),
    invalid: Object.keys(invalid).map(function (k) { return { code: k, ac: invalid[k] }; }),
    warned: warned, skippedWarned: skipped
  };
}

function getPresentEmployees_(token, date, mode) {
  if (!isAdminTokenValid_(token)) return { success: false, message: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.' };
  date = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { success: false, message: 'Ngày không hợp lệ.' };

  var sh = getLogSheet_(), last = sh.getLastRow(), by = {}, cancelled = {};
  var cs = getCancelSheet_(), cl = cs.getLastRow();
  if (cl >= 2) {
    cs.getRange(2, 1, cl - 1, 4 + C.OUT).getValues().forEach(function (r) {
      var code = String(r[3 + C.CODE] || '').trim().toUpperCase();
      var all = String(r[2] || '').toLowerCase().indexOf('cả ca') >= 0;
      var tin = r[3 + C.IN], tout = r[3 + C.OUT];
      if (code) {
        if (all && isDate_(tin)) cancelled[code + '|' + tin.getTime()] = 1;
        if (isDate_(tout)) cancelled[code + '|' + tout.getTime()] = 1;
      }
    });
  }
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, C.OUT).getValues().forEach(function (r) {
      var code = String(r[C.CODE - 1] || '').trim(), key = code.toUpperCase();
      if (!code) return;
      var day = isDate_(r[C.DATE - 1]) ? fmt_(r[C.DATE - 1], 'yyyy-MM-dd') : (isDate_(r[C.IN - 1]) ? fmt_(r[C.IN - 1], 'yyyy-MM-dd') : '');
      if (day !== date) return;
      var tin = r[C.IN - 1], tout = r[C.OUT - 1];
      if (isDate_(tin) && !cancelled[key + '|' + tin.getTime()]) {
        by[key] = {
          code: code, name: String(r[C.NAME - 1] || ''),
          inTime: fmt_(tin, 'HH:mm:ss'), outTime: isDate_(tout) ? fmt_(tout, 'HH:mm:ss') : '',
          present: !isDate_(tout)
        };
      }
    });
  }
  var people = Object.keys(by).map(function (k) { return by[k]; }).filter(function (x) { return mode === 'attended' || x.present; });
  people.sort(function (a, b) { return a.code.localeCompare(b.code, undefined, { numeric: true }); });
  return { success: true, date: date, mode: mode || 'onsite', people: people };
}
