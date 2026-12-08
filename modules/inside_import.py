"""
inside_import.py – Import tự động Tồn Bảo Trì từ FPT Inside

Luồng:
  1. Đăng nhập inside.fpt.net (dùng lại login_inside_fpt của Auto Note)
  2. Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab BẢO TRÌ (navigate_to_bao_tri)
  3. Từ ngày = ngày 1 tháng trước ... Đến ngày = ngày cuối tháng hiện tại
  4. Tab TỒN POP → Xem báo cáo
  5. Bấm vào số lượng → Xuất Excel → chờ tải xong
  6. Gọi callback on_file(path) để import file lên Supabase (bảng ton_bao_tri)
"""
import os
import time
import logging
import calendar
from datetime import date

from selenium.webdriver.common.by import By

from modules import inside_fpt

log = logging.getLogger("inside_import")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOWNLOAD_DIR = os.path.join(BASE_DIR, "downloads", "inside_import")
DOWNLOAD_DIR_TK = os.path.join(BASE_DIR, "downloads", "inside_import_tk")
DOWNLOAD_DIR_KPI = os.path.join(BASE_DIR, "downloads", "inside_kpi")
DEBUG_DIR = os.path.join(BASE_DIR, "debug_shots")

# ── Trạng thái job (dùng chung khóa _running để không xung đột Chrome Inside) ──
_running = False
_active_target = ""   # "" | "ton_bao_tri" | "ton_tk"
_status = "idle"      # idle | logging_in | navigating | filtering | exporting | importing | done | error | cancelled
_cancel = False
_percent = 0
_logs = []
_result = {}

_tk_status = "idle"
_tk_percent = 0
_tk_logs = []
_tk_result = {}


class _Cancelled(Exception):
    pass


def _log(msg: str, level: str = "info"):
    entry = {"time": time.strftime("%H:%M:%S"), "level": level, "msg": msg}
    if _active_target == "ton_tk":
        _tk_logs.append(entry)
    else:
        _logs.append(entry)
    getattr(log, "error" if level == "error" else "warning" if level == "warning" else "info")(msg)


def _check_cancel():
    if _cancel:
        raise _Cancelled()


def _set(status: str = None, percent: int = None):
    global _status, _percent, _tk_status, _tk_percent
    if _active_target == "ton_tk":
        if status is not None:
            _tk_status = status
        if percent is not None:
            _tk_percent = percent
    else:
        if status is not None:
            _status = status
        if percent is not None:
            _percent = percent


def get_state() -> dict:
    return {
        "running": _running and _active_target == "ton_bao_tri",
        "any_running": _running,
        "active_target": _active_target,
        "status": _status,
        "percent": _percent,
        "logs": list(_logs),
        "result": dict(_result),
    }


def get_tk_state() -> dict:
    return {
        "running": _running and _active_target == "ton_tk",
        "any_running": _running,
        "active_target": _active_target,
        "status": _tk_status,
        "percent": _tk_percent,
        "logs": list(_tk_logs),
        "result": dict(_tk_result),
    }


def cancel():
    global _cancel
    _cancel = True
    _log("⛔ Nhận lệnh dừng từ người dùng...", "warning")


# ── Khoảng ngày ──────────────────────────────────────────────────────────────
def get_date_range(today: date = None) -> tuple[date, date]:
    """Ngày đầu tiên của tháng trước → ngày cuối cùng của tháng hiện tại."""
    today = today or date.today()
    if today.month == 1:
        first = date(today.year - 1, 12, 1)
    else:
        first = date(today.year, today.month - 1, 1)
    last = date(today.year, today.month, calendar.monthrange(today.year, today.month)[1])
    return first, last


# ── Tiện ích Selenium (tìm phần tử xuyên frame) ──────────────────────────────
def _search_frames(d, xpath, visible=True, depth=0, max_depth=3):
    """Tìm phần tử trong frame hiện tại rồi đệ quy vào iframe con. Giữ nguyên frame khi tìm thấy."""
    try:
        for el in d.find_elements(By.XPATH, xpath):
            try:
                if not visible or el.is_displayed():
                    return el
            except Exception:
                continue
    except Exception:
        pass
    if depth >= max_depth:
        return None
    try:
        n = len(d.find_elements(By.CSS_SELECTOR, "iframe,frame"))
    except Exception:
        return None
    for i in range(n):
        try:
            frames = d.find_elements(By.CSS_SELECTOR, "iframe,frame")
            d.switch_to.frame(frames[i])
        except Exception:
            continue
        found = _search_frames(d, xpath, visible, depth + 1, max_depth)
        if found is not None:
            return found
        try:
            d.switch_to.parent_frame()
        except Exception:
            d.switch_to.default_content()
            return None
    return None


def _locate(d, xpath, timeout=20, visible=True):
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        try:
            d.switch_to.default_content()
        except Exception:
            pass
        el = _search_frames(d, xpath, visible)
        if el is not None:
            return el
        time.sleep(1)
    return None


_FIND_TEXT_JS = """
var targets = arguments[0], exact = arguments[1];
var best = null, bestLen = 1e9;
document.querySelectorAll('body *').forEach(function(el){
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  var tag = el.tagName;
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'OPTION') return;
  var t = (el.textContent || '').replace(/\\s+/g, ' ').trim().toUpperCase();
  if (!t || t.length > 60) return;
  for (var i = 0; i < targets.length; i++) {
    var x = targets[i];
    var ok = exact ? (t === x) : (t.indexOf(x) >= 0);
    if (ok && t.length <= bestLen) { best = el; bestLen = t.length; }
  }
});
return best;
"""

_FIND_NUMBER_JS = """
var best = null, bestVal = 0;
document.querySelectorAll('body *').forEach(function(el){
  if (el.children.length > 0 || el.offsetWidth === 0 || el.offsetHeight === 0) return;
  var t = (el.textContent || '').trim();
  if (!/^[0-9][0-9.,]*$/.test(t)) return;
  var v = parseInt(t.replace(/[.,]/g, ''), 10);
  if (!(v > 0)) return;
  var clickable = el.closest('a') || window.getComputedStyle(el).cursor === 'pointer' ||
                  el.onclick || el.closest('[onclick]');
  if (!clickable) return;
  if (v > bestVal) { best = el; bestVal = v; }
});
return best;
"""


def _find_text(d, texts, exact=True, timeout=20):
    """Tìm phần tử hiển thị theo chữ (không phân biệt hoa thường), duyệt mọi frame."""
    targets = [t.upper() for t in texts]
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        d.switch_to.default_content()
        el = _walk_frames(d, lambda drv: drv.execute_script(_FIND_TEXT_JS, targets, exact))
        if el is not None:
            return el
        if exact:
            # Fallback sang matching tương đối (chứa từ) nếu exact=True không khớp được phần tử có chứa số đếm/badge
            el = _walk_frames(d, lambda drv: drv.execute_script(_FIND_TEXT_JS, targets, False))
            if el is not None:
                return el
        time.sleep(1)
    return None


def _find_number(d):
    d.switch_to.default_content()
    return _walk_frames(d, lambda drv: drv.execute_script(_FIND_NUMBER_JS))


_SAVE_PICKER_STUB_JS = """
if (!window.__mybaePickerStubbed) {
  window.__mybaePickerStubbed = true;
  window.showSaveFilePicker = async function(opts) {
    var name = (opts && opts.suggestedName) || 'export.xlsx';
    var chunks = [];
    return {
      kind: 'file',
      name: name,
      createWritable: async function() {
        return {
          write: async function(data) {
            if (data && data.type === 'write' && data.data !== undefined) { data = data.data; }
            chunks.push(data);
          },
          seek: async function() {},
          truncate: async function() {},
          abort: async function() {},
          close: async function() {
            var blob = new Blob(chunks, {type: 'application/octet-stream'});
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = name;
            document.body.appendChild(a);
            a.click();
            setTimeout(function(){ a.remove(); }, 2000);
          }
        };
      },
      getFile: async function() { return new File(chunks, name); }
    };
  };
}
return true;
"""


def _accept_alerts(d, timeout=10) -> bool:
    """Bấm OK popup JS (alert/confirm) nếu xuất hiện trong khoảng timeout. Trả về True nếu đã bấm."""
    end = time.time() + timeout
    accepted = False
    while time.time() < end:
        try:
            alert = d.switch_to.alert
            _log(f"Popup: {alert.text}")
            alert.accept()
            accepted = True
            time.sleep(1)  # có thể còn popup kế tiếp
            continue
        except Exception:
            if accepted:
                return True
        time.sleep(0.5)
    return accepted


def _click(d, el):
    from selenium.common.exceptions import UnexpectedAlertPresentException
    try:
        d.execute_script("arguments[0].scrollIntoView({block:'center'});", el)
    except UnexpectedAlertPresentException:
        return
    except Exception:
        pass
    try:
        el.click()
    except UnexpectedAlertPresentException:
        return
    except Exception:
        try:
            d.execute_script("arguments[0].click();", el)
        except UnexpectedAlertPresentException:
            return


def _shot(d, name):
    try:
        os.makedirs(DEBUG_DIR, exist_ok=True)
        d.save_screenshot(os.path.join(DEBUG_DIR, name))
    except Exception:
        pass


_FIND_DATE_JS = """
var out = [];
var re = /^\\d{2}\\/\\d{2}\\/\\d{4}$/;
document.querySelectorAll('input').forEach(function(el){
  var v = (el.value || '').trim();
  var vis = el.offsetWidth > 0 && el.offsetHeight > 0;
  if (vis && (el.type === 'date' || re.test(v))) { out.push(el); }
});
return out;
"""

_DUMP_INPUTS_JS = """
return Array.prototype.map.call(document.querySelectorAll('input'), function(e){
  return [e.id, e.name, e.type, e.className, e.value, e.readOnly, e.offsetWidth>0].join('|');
}).slice(0, 40);
"""

_SET_DATE_JS = """
var el = arguments[0], dmy = arguments[1], iso = arguments[2];
var isDateType = (el.type === 'date');
var val = isDateType ? iso : dmy;
var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
if (setter && setter.set) { setter.set.call(el, val); } else { el.value = val; }
try {
  var jq = window.jQuery || window.$;
  if (jq) {
    var $el = jq(el);
    var parts = dmy.split('/');
    var dt = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0]));
    var kendo = $el.data && $el.data('kendoDatePicker');
    if (kendo) { kendo.value(dt); kendo.trigger('change'); }
    else if ($el.datepicker) { try { $el.datepicker('setDate', dt); } catch (e) {} }
    $el.trigger('change');
  }
} catch (e) {}
['input','change','blur'].forEach(function(t){ el.dispatchEvent(new Event(t, {bubbles:true})); });
return el.value;
"""


def _walk_frames(d, fn, depth=0, max_depth=3):
    """Chạy fn(d) ở frame hiện tại rồi đệ quy vào iframe con; dừng và giữ frame khi fn trả về truthy."""
    try:
        r = fn(d)
        if r:
            return r
    except Exception:
        pass
    if depth >= max_depth:
        return None
    try:
        n = len(d.find_elements(By.CSS_SELECTOR, "iframe,frame"))
    except Exception:
        return None
    for i in range(n):
        try:
            d.switch_to.frame(d.find_elements(By.CSS_SELECTOR, "iframe,frame")[i])
        except Exception:
            continue
        r = _walk_frames(d, fn, depth + 1, max_depth)
        if r:
            return r
        try:
            d.switch_to.parent_frame()
        except Exception:
            d.switch_to.default_content()
            return None
    return None


def _set_date_range(d, d_from: date, d_to: date, prefer_maintenance_frame: bool = True) -> bool:
    def finder(drv):
        els = drv.execute_script(_FIND_DATE_JS)
        return els if els and len(els) >= 2 else None

    inputs = None
    end = time.time() + 25
    while time.time() < end and not inputs:
        _check_cancel()
        if prefer_maintenance_frame and inside_fpt._switch_to_maintenance_frame(d, timeout=4):
            inputs = finder(d)
        if not inputs:
            d.switch_to.default_content()
            inputs = _walk_frames(d, finder)
        if not inputs:
            time.sleep(1)
    if not inputs:
        try:
            d.switch_to.default_content()
            dump = _walk_frames(d, lambda drv: drv.execute_script(_DUMP_INPUTS_JS) or None)
            _log("Danh sách input tìm thấy: " + " ; ".join(dump or []), "warning")
        except Exception:
            pass
        return False

    f_dmy, t_dmy = d_from.strftime("%d/%m/%Y"), d_to.strftime("%d/%m/%Y")

    # Cách 1 (giống người dùng): bấm icon lịch → chọn tháng → bấm ngày
    for inp, target, dmy in ((inputs[0], d_from, f_dmy), (inputs[1], d_to, t_dmy)):
        try:
            if not _pick_date(d, inp, target):
                _log(f"Chọn lịch cho {dmy} chưa thành công, thử ghi trực tiếp giá trị...", "warning")
                d.execute_script(_SET_DATE_JS, inp, dmy, target.isoformat())
        except _Cancelled:
            raise
        except Exception as e:
            _log(f"Lỗi khi chọn ngày {dmy}: {e}", "warning")
            d.execute_script(_SET_DATE_JS, inp, dmy, target.isoformat())
        finally:
            _close_calendar(d)

    v_from = d.execute_script("return arguments[0].value;", inputs[0])
    v_to = d.execute_script("return arguments[0].value;", inputs[1])
    _log(f"Đã đặt Từ ngày = {v_from} | Đến ngày = {v_to}")
    return v_from in (f_dmy, d_from.isoformat()) and v_to in (t_dmy, d_to.isoformat())


_MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july",
     "august", "september", "october", "november", "december"], 1)}

# Tìm tiêu đề lịch dạng "2026 October" đang hiển thị
_CAL_HEADER_JS = """
var re = /^\\d{4}\\s+[A-Za-z]+$/;
var best = null;
document.querySelectorAll('*').forEach(function(el){
  if (el.children.length > 0) return;
  var t = (el.textContent || '').trim();
  if (re.test(t) && el.offsetWidth > 0 && el.offsetHeight > 0) { best = el; }
});
return best;
"""

# Đóng popup lịch MudBlazor nếu còn đang mở (tránh che mất tab TỒN POP)
_CLOSE_CAL_JS = """
var closed = false;
document.querySelectorAll('.mud-overlay').forEach(function(ov){
  if (ov.offsetWidth > 0 && ov.offsetHeight > 0) {
    ov.click();
    closed = true;
  }
});
if (document.activeElement) {
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', code:'Escape', keyCode:27, bubbles:true}));
}
return closed;
"""

# Click nút chuyển tháng bên trái (dir=-1) / bên phải (dir=1) tiêu đề lịch
_CAL_NAV_JS = """
var h = arguments[0], dir = arguments[1];
var mudRoot = h.closest('.mud-picker-calendar-content, .mud-picker-container, .mud-popover, .mud-picker');
if (mudRoot) {
  var navBtn = mudRoot.querySelector(dir < 0 ? '.mud-picker-nav-button-prev' : '.mud-picker-nav-button-next');
  if (navBtn) { navBtn.click(); return true; }
}
var hr = h.getBoundingClientRect();
var root = mudRoot || h;
if (!mudRoot) {
  for (var i = 0; i < 6 && root.parentElement; i++) {
    root = root.parentElement;
    if ((root.textContent || '').indexOf('Sun') >= 0) break;
  }
}
var cands = [];
root.querySelectorAll('*').forEach(function(el){
  var r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || r.width > 60 || r.height > 60) return;
  var cy = r.top + r.height / 2;
  if (Math.abs(cy - (hr.top + hr.height / 2)) > 20) return;
  if (dir < 0 && r.right <= hr.left) cands.push([r, el]);
  if (dir > 0 && r.left >= hr.right) cands.push([r, el]);
});
if (!cands.length) return false;
cands.sort(function(a, b){ return dir < 0 ? b[0].right - a[0].right : a[0].left - b[0].left; });
var r = cands[0][0];
var target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || cands[0][1];
['mousedown','mouseup','click'].forEach(function(t){
  target.dispatchEvent(new MouseEvent(t, {bubbles:true, cancelable:true, view:window}));
});
return true;
"""

# Bấm vào ô ngày (số) trong bảng lịch (hỗ trợ chuẩn MudBlazor .mud-picker-calendar-day)
_CAL_DAY_JS = """
var h = arguments[0], day = String(arguments[1]);
var root = h.closest('.mud-picker-calendar-content, .mud-picker-container, .mud-popover, .mud-picker');
if (!root) {
  root = h;
  for (var i = 0; i < 8 && root.parentElement; i++) {
    root = root.parentElement;
    if (root.querySelectorAll('button').length >= 28) break;
  }
}
var dayBtns = root.querySelectorAll('.mud-picker-calendar button.mud-picker-calendar-day, .mud-picker-calendar button');
for (var j = 0; j < dayBtns.length; j++) {
  var btn = dayBtns[j];
  var cls = (btn.className && btn.className.toString) ? btn.className.toString() : '';
  if (btn.disabled || /mud-hidden|mud-day-itudin|disabled|outside|other/i.test(cls)) continue;
  if (btn.offsetWidth === 0 || btn.offsetHeight === 0) continue;
  if ((btn.textContent || '').trim() === day) {
    btn.click();
    return true;
  }
}
var hr = h.getBoundingClientRect();
var found = null;
root.querySelectorAll('*').forEach(function(el){
  if (found || el.children.length > 0) return;
  if ((el.textContent || '').trim() !== day) return;
  var r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || r.top <= hr.bottom) return;
  var cls = (el.className && el.className.toString ? el.className.toString() : '') + ' ' +
            ((el.parentElement && el.parentElement.className) ? el.parentElement.className.toString() : '');
  if (/mud-hidden|other|outside|disabled|off|prev|next/i.test(cls)) return;
  found = el.closest('button') || el;
});
if (!found) return false;
found.click();
return true;
"""


def _close_calendar(d):
    """Đảm bảo popup lịch đã đóng hoàn toàn trước khi thao tác tiếp."""
    try:
        for _ in range(3):
            if d.execute_script(_CAL_HEADER_JS) is None:
                return
            d.execute_script(_CLOSE_CAL_JS)
            time.sleep(0.4)
    except Exception:
        pass


def _pick_date(d, inp, target: date) -> bool:
    """Mở lịch của ô `inp` bằng icon, chuyển đúng tháng/năm rồi bấm ngày `target`."""
    from selenium.webdriver.common.action_chains import ActionChains

    def header():
        return d.execute_script(_CAL_HEADER_JS)

    # Đóng lịch cũ nếu đang mở
    _close_calendar(d)

    def open_calendar():
        d.execute_script("arguments[0].scrollIntoView({block:'center'});", inp)
        # Ưu tiên bấm nút icon lịch bên trong .mud-input-adornment của ô inp
        try:
            clicked_icon = d.execute_script("""
                var inp = arguments[0];
                var wrap = inp.closest('.mud-input-control, .mud-input') || inp.parentElement;
                var btn = wrap ? wrap.querySelector('.mud-input-adornment button, button') : null;
                if (btn) { btn.click(); return true; }
                return false;
            """, inp)
            if clicked_icon:
                time.sleep(0.8)
                h = header()
                if h is not None:
                    return h
        except Exception:
            pass

        w = inp.size.get("width", 100)
        # Fallback: bấm vào icon lịch (sát mép phải ô nhập) hoặc chính ô nhập
        for off in (int(w / 2) - 14, 0):
            try:
                ActionChains(d).move_to_element_with_offset(inp, off, 0).click().perform()
            except Exception:
                d.execute_script("arguments[0].click();", inp)
            time.sleep(0.8)
            h = header()
            if h is not None:
                return h
        return None

    h = open_calendar()
    if h is None:
        return False

    for _ in range(36):  # tối đa 3 năm
        _check_cancel()
        h = header()
        if h is None:
            return False
        parts = h.text.strip().split()
        try:
            cur_year, cur_month = int(parts[0]), _MONTHS[parts[1].lower()]
        except Exception:
            return False
        diff = (target.year - cur_year) * 12 + (target.month - cur_month)
        if diff == 0:
            break
        if not d.execute_script(_CAL_NAV_JS, h, -1 if diff < 0 else 1):
            return False
        time.sleep(0.4)
    else:
        return False

    h = header()
    if h is None or not d.execute_script(_CAL_DAY_JS, h, target.day):
        return False
    time.sleep(0.8)
    val = d.execute_script("return arguments[0].value;", inp)
    return val in (target.strftime("%d/%m/%Y"), target.isoformat())


def _clear_old_downloads(target_dir: str) -> None:
    """Xóa best-effort các file Excel/tạm cũ trong thư mục tải trước khi bấm Xuất Excel để tránh trùng tên cùng ngày."""
    if not os.path.isdir(target_dir):
        return
    for name in os.listdir(target_dir):
        path = os.path.join(target_dir, name)
        if os.path.isfile(path):
            try:
                os.unlink(path)
            except OSError:
                pass


def _snapshot_dir(target_dir: str) -> dict[str, tuple[int, int]]:
    """Chụp trạng thái {tên_file: (mtime_ns, size)} để nhận diện cả file mới lẫn file bị Chrome ghi đè cùng tên."""
    snap: dict[str, tuple[int, int]] = {}
    if not os.path.isdir(target_dir):
        return snap
    for name in os.listdir(target_dir):
        path = os.path.join(target_dir, name)
        try:
            st = os.stat(path)
            snap[name] = (st.st_mtime_ns, st.st_size)
        except OSError:
            continue
    return snap


def _changed_files(target_dir: str, before) -> list[str]:
    """Trả về danh sách tên file mới xuất hiện hoặc vừa bị ghi đè (thay đổi mtime_ns/size)."""
    if not os.path.isdir(target_dir):
        return []
    is_dict = isinstance(before, dict)
    changed: list[str] = []
    for name in os.listdir(target_dir):
        path = os.path.join(target_dir, name)
        if not os.path.isfile(path):
            continue
        if is_dict:
            prev = before.get(name)
            if prev is None:
                changed.append(name)
            else:
                try:
                    st = os.stat(path)
                    if (st.st_mtime_ns, st.st_size) != prev:
                        changed.append(name)
                except OSError:
                    continue
        else:
            if name not in before:
                changed.append(name)
    return changed


def _wait_download(before, timeout=300, download_dir: str = None, poll_interval: float = 1.0) -> str | None:
    """Chờ file Excel mới (hoặc file cùng tên vừa được Chrome ghi đè) tải xong ổn định."""
    target_dir = download_dir or DOWNLOAD_DIR
    end = time.time() + timeout
    last_size, stable = {}, 0
    while time.time() < end:
        _check_cancel()
        all_names = os.listdir(target_dir) if os.path.isdir(target_dir) else []
        partial = [f for f in all_names if f.lower().endswith((".crdownload", ".tmp"))]
        changed = _changed_files(target_dir, before)
        done = [f for f in changed if not f.lower().endswith((".crdownload", ".tmp"))]
        if done and not partial:
            done.sort(key=lambda f: os.path.getmtime(os.path.join(target_dir, f)), reverse=True)
            path = os.path.join(target_dir, done[0])
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            if size > 0 and last_size.get(path) == size:
                stable += 1
                if stable >= 2:
                    return path
            else:
                stable = 0
            last_size[path] = size
        time.sleep(poll_interval)
    return None


# ── Helpers riêng cho tab TRIỂN KHAI (ton_tk) ────────────────────────────────
_FIND_PTC_TRIGGER_JS = """
function norm(s) {
  return (s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/\\s+/g, ' ').trim().toLowerCase();
}
var labelEl = null, bestLen = 1e9;
document.querySelectorAll('body *').forEach(function(el) {
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
  var t = norm(el.textContent);
  if (t.indexOf('tinh trang ptc') >= 0 && t.length <= 35 && t.length < bestLen) {
    labelEl = el;
    bestLen = t.length;
  }
});
if (!labelEl) return null;
var lr = labelEl.getBoundingClientRect();
var lcy = lr.top + lr.height / 2;

// 1. Tìm ô select nằm cùng hàng ngay bên phải nhãn "Tình trạng PTC"
var cands = [];
document.querySelectorAll('.mud-select, .mud-input-control, .mud-select-input, [role="button"], select, input').forEach(function(el) {
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  if (el.contains(labelEl) || labelEl.contains(el)) return;
  var r = el.getBoundingClientRect();
  if (r.width < 60 || r.height < 18 || r.height > 80) return;
  var cy = r.top + r.height / 2;
  if (Math.abs(cy - lcy) <= 28 && r.left >= lr.right - 20) {
    cands.push({ el: el, dist: Math.abs(r.left - lr.right) + Math.abs(cy - lcy) * 2 });
  }
});
if (cands.length > 0) {
  cands.sort(function(a, b) { return a.dist - b.dist; });
  var box = cands[0].el;
  return box.querySelector('.mud-select-input, input, .mud-input-slot') || box;
}
return null;
"""

_GET_OPEN_PTC_OPTIONS_JS = """
function norm(s) {
  return (s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/\\s+/g, ' ').trim().toLowerCase();
}
var selectors = [
  '.mud-popover-open .mud-list-item',
  '.mud-popover-open [role="option"]',
  '[role="listbox"] [role="option"]',
  '.mud-list .mud-list-item'
];
var items = [];
for (var s = 0; s < selectors.length; s++) {
  var found = Array.prototype.filter.call(document.querySelectorAll(selectors[s]), function(el) {
    return el.offsetWidth > 0 && el.offsetHeight > 0;
  });
  if (found.length >= 2) {
    items = found;
    break;
  }
}
if (!items.length) return [];
return items.map(function(el) {
  var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
  var n = norm(txt);
  var cb = el.querySelector('input[type="checkbox"]');
  var svgPath = el.querySelector('svg path');
  var pathD = svgPath ? (svgPath.getAttribute('d') || '') : '';
  var cls = (el.className && el.className.toString ? el.className.toString() : '');
  var checked = false;
  if (cb && cb.checked) checked = true;
  else if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') checked = true;
  else if (/mud-selected-item|mud-checkbox-checked|active/i.test(cls)) checked = true;
  else if (pathD && pathD.indexOf('M19 3H5') >= 0 && pathD.indexOf('M19 5v14') < 0) checked = true;
  return {
    el: el,
    text: txt,
    norm: n,
    isHuy: n.indexOf('huy thi cong') >= 0,
    isPlaceholder: (n === '' || n === 'khong chon' || n === 'tat ca' || n === 'chon tat ca' || n === 'select all'),
    isChecked: checked
  };
});
"""

_CLICK_HTML_EXPORT_OK_JS = """
function norm(s) {
  return (s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/\\s+/g, ' ').trim().toLowerCase();
}
var dialogs = document.querySelectorAll('.mud-dialog, .mud-dialog-container, [role="dialog"], .modal.show, .swal2-popup');
for (var i = 0; i < dialogs.length; i++) {
  var dlg = dialogs[i];
  if (dlg.offsetWidth === 0 || dlg.offsetHeight === 0) continue;
  var txt = norm(dlg.textContent);
  if (txt.indexOf('xuat excel') >= 0 || txt.indexOf('ban co muon') >= 0 || txt.indexOf('xac nhan') >= 0) {
    var btns = dlg.querySelectorAll('button, a.btn, input[type="button"], input[type="submit"]');
    for (var j = 0; j < btns.length; j++) {
      var bt = norm(btns[j].textContent || btns[j].value);
      if (bt === 'ok' || bt === 'dong y' || bt === 'xac nhan' || bt === 'co' || bt === 'yes') {
        btns[j].click();
        return bt;
      }
    }
  }
}
return null;
"""

_IS_LOADING_JS = """
var spinners = document.querySelectorAll('.mud-progress-circular, .mud-progress-linear, .mud-overlay-scrim, .loading-overlay');
for (var i = 0; i < spinners.length; i++) {
  var el = spinners[i];
  if (el.offsetWidth > 0 && el.offsetHeight > 0) {
    var st = window.getComputedStyle(el);
    if (st.visibility !== 'hidden' && st.display !== 'none' && parseFloat(st.opacity || '1') > 0.05) {
      return true;
    }
  }
}
return false;
"""


def _is_huy_thi_cong_label(text: str) -> bool:
    """Kiểm tra nhãn mục Tình trạng PTC có phải 'Hủy thi công' không (không phân biệt hoa thường/dấu)."""
    import unicodedata
    s = unicodedata.normalize("NFC", str(text or "").strip()).replace("đ", "d").replace("Đ", "D")
    s = "".join(ch for ch in unicodedata.normalize("NFD", s) if unicodedata.category(ch) != "Mn")
    s = " ".join(s.lower().split())
    return "huy thi cong" in s


def _select_tinh_trang_ptc_all_except_huy(d) -> tuple[bool, list[str], list[str]]:
    """
    Mở dropdown 'Tình trạng PTC' trên tab TRIỂN KHAI, chọn tất cả mục TRỪ 'Hủy thi công'.
    Trả về (ok, selected_labels, excluded_labels).
    """
    trigger = None
    end = time.time() + 25
    while time.time() < end and trigger is None:
        _check_cancel()
        d.switch_to.default_content()
        trigger = _walk_frames(d, lambda drv: drv.execute_script(_FIND_PTC_TRIGGER_JS))
        if trigger is None:
            time.sleep(1)
    if trigger is None:
        return False, [], []

    _click(d, trigger)
    time.sleep(1.0)

    options = []
    end_opt = time.time() + 10
    while time.time() < end_opt:
        _check_cancel()
        options = d.execute_script(_GET_OPEN_PTC_OPTIONS_JS) or []
        if options:
            break
        # Thử click lại vào icon mũi tên nếu popover chưa mở
        _click(d, trigger)
        time.sleep(0.8)

    if not options:
        return False, [], []

    selected_labels: list[str] = []
    excluded_labels: list[str] = []

    for opt in options:
        _check_cancel()
        if opt.get("isPlaceholder"):
            continue
        label = str(opt.get("text") or "").strip()
        is_huy = bool(opt.get("isHuy")) or _is_huy_thi_cong_label(label)
        is_checked = bool(opt.get("isChecked"))
        el = opt.get("el")

        if is_huy:
            excluded_labels.append(label)
            if is_checked and el is not None:
                _click(d, el)
                time.sleep(0.2)
            continue

        selected_labels.append(label)
        if not is_checked and el is not None:
            _click(d, el)
            time.sleep(0.2)

    # Đóng popover Tình trạng PTC để không che ô Từ ngày / nút Xem danh sách
    try:
        _close_calendar(d)
        time.sleep(0.3)
        d.execute_script("""
            var h = Array.prototype.find.call(document.querySelectorAll('*'), function(e) {
                return e.children.length === 0 && (e.textContent || '').trim() === 'Thông tin thi công';
            });
            if (h) h.click();
        """)
        time.sleep(0.4)
    except Exception:
        pass

    return len(selected_labels) > 0, selected_labels, excluded_labels


def _accept_export_confirm_popup(d, timeout=15) -> bool:
    """Bấm OK cho cả popup JS native (alert/confirm) lẫn dialog HTML/MudBlazor ('Bạn có muốn xuất Excel')."""
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        # 1. Kiểm tra native browser alert/confirm
        try:
            alert = d.switch_to.alert
            _log(f"Popup xác nhận: {alert.text}")
            alert.accept()
            time.sleep(0.8)
            return True
        except Exception:
            pass
        # 2. Kiểm tra dialog HTML/MudBlazor xuyên các frame
        try:
            d.switch_to.default_content()
            clicked = _walk_frames(d, lambda drv: drv.execute_script(_CLICK_HTML_EXPORT_OK_JS))
            if clicked:
                _log(f"Đã bấm nút '{clicked.upper()}' ở hộp thoại xác nhận Xuất Excel")
                time.sleep(0.8)
                return True
        except Exception:
            pass
        time.sleep(0.5)
    return False


def _wait_data_load(d, min_seconds: float = 5.0, max_seconds: float = 25.0) -> None:
    """Chờ tối thiểu min_seconds (mặc định 5s) và đợi spinner loading kết thúc."""
    start = time.time()
    while time.time() - start < min_seconds:
        _check_cancel()
        time.sleep(0.5)
    while time.time() - start < max_seconds:
        _check_cancel()
        try:
            d.switch_to.default_content()
            loading = _walk_frames(d, lambda drv: drv.execute_script(_IS_LOADING_JS))
            if not loading:
                return
        except Exception:
            return
        time.sleep(0.7)


# ── Job chính ────────────────────────────────────────────────────────────────
def run_auto_import(on_file, account=None, password=None, use_otp=True, totp_secret=None):
    """
    on_file(path) -> (ok: bool, message: str, count: int): import file lên Supabase.
    """
    global _running, _active_target, _status, _cancel, _percent, _logs, _result
    _running, _active_target, _status, _cancel, _percent, _logs, _result = True, "ton_bao_tri", "logging_in", False, 0, [], {}

    try:
        d_from, d_to = get_date_range()
        _log("═══════════════════════════════════════")
        _log(f"🚀 Import tự động Tồn Bảo Trì ({d_from:%d/%m/%Y} → {d_to:%d/%m/%Y})")
        _log("═══════════════════════════════════════")

        # ── Bước 1: Đăng nhập ───────────────────────────────────────────
        ok, msg = inside_fpt.login_inside_fpt(account=account, password=password, use_otp=use_otp, totp_secret=totp_secret)
        _log(msg, "info" if ok else "error")
        if not ok:
            _set("error")
            _result.update(success=False, error=msg)
            return
        _set("navigating", 15)
        _check_cancel()

        d = inside_fpt._inside_driver
        os.makedirs(DOWNLOAD_DIR, exist_ok=True)
        for cmd, args in (
            ("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": DOWNLOAD_DIR}),
            ("Page.setDownloadBehavior", {"behavior": "allow", "downloadPath": DOWNLOAD_DIR}),
        ):
            try:
                d.execute_cdp_cmd(cmd, args)
            except Exception:
                pass

        # ── Bước 2: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab BẢO TRÌ ──
        ok, msg = inside_fpt.navigate_to_bao_tri()
        _log(msg, "info" if ok else "warning")
        if not ok:
            _shot(d, "import_navigate_fail.png")
            raise RuntimeError(f"Điều hướng trang Bảo Trì thất bại: {msg}")
        _set("filtering", 30)
        _check_cancel()

        # ── Bước 3: Từ ngày / Đến ngày ──────────────────────────────────
        _log(f"Đặt khoảng ngày: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}")
        if not _set_date_range(d, d_from, d_to):
            _shot(d, "import_date_fail.png")
            raise RuntimeError("Không đặt được Từ ngày / Đến ngày (xem debug_shots/import_date_fail.png)")
        _check_cancel()

        # ── Bước 4: TỒN POP → Xem báo cáo ───────────────────────────────
        _log("Bấm tab 'TỒN POP'...")
        tab = _find_text(d, ["TỒN POP", "TON POP"], exact=False, timeout=20)
        if tab is None:
            _shot(d, "import_tab_fail.png")
            raise RuntimeError("Không tìm thấy tab 'TỒN POP'")
        _click(d, tab)
        time.sleep(1.5)

        _log("Bấm 'Xem báo cáo'...")
        btn = _find_text(d, ["XEM BÁO CÁO"], exact=False, timeout=20)
        if btn is None:
            _shot(d, "import_view_fail.png")
            raise RuntimeError("Không tìm thấy nút 'Xem báo cáo'")
        _click(d, btn)
        _set("exporting", 50)

        # ── Bước 5: Bấm vào số lượng → Xuất Excel ───────────────────────
        _log("Chờ bảng TỒN POP hiển thị số lượng...")
        link = None
        end = time.time() + 90
        retried_tab = False
        while time.time() < end and link is None:
            _check_cancel()
            time.sleep(2)
            link = _find_number(d)
            if link is None and not retried_tab and time.time() > end - 60:
                retried_tab = True
                t = _find_text(d, ["TỒN POP", "TON POP"], exact=False, timeout=5)
                if t is not None:
                    _click(d, t)
                    b = _find_text(d, ["XEM BÁO CÁO"], exact=False, timeout=5)
                    if b is not None:
                        _click(d, b)
        if link is None:
            _shot(d, "import_count_fail.png")
            raise RuntimeError("Không thấy số lượng Tồn POP (có thể không có dữ liệu)")

        _log(f"Bấm vào số lượng: {link.text.strip()}")
        _click(d, link)
        time.sleep(4)
        _shot(d, "import_after_count.png")
        _check_cancel()

        # Chrome chạy ẩn không hiện được cửa sổ "Save As" của hệ điều hành:
        # thay showSaveFilePicker bằng bản giả để file được tải thẳng vào thư mục downloads.
        d.switch_to.default_content()
        _walk_frames(d, lambda drv: (drv.execute_script(_SAVE_PICKER_STUB_JS), None)[1])
        _check_cancel()

        _log("Bấm 'XUẤT EXCEL'...")
        exp = _find_text(d, ["XUẤT EXCEL"], exact=False, timeout=60)
        if exp is None:
            _shot(d, "import_export_fail.png")
            raise RuntimeError("Không tìm thấy nút 'XUẤT EXCEL'")
        try:
            d.execute_script(_SAVE_PICKER_STUB_JS)  # đảm bảo frame chứa nút cũng đã được thay
        except Exception:
            pass

        _clear_old_downloads(DOWNLOAD_DIR)
        before = _snapshot_dir(DOWNLOAD_DIR)
        _click(d, exp)

        # Popup xác nhận "Xuất Excel?" → bấm OK
        if _accept_alerts(d, timeout=15):
            _log("Đã bấm OK ở popup 'Xuất Excel?'")
        else:
            _log("Không thấy popup xác nhận 'Xuất Excel?' (bỏ qua)", "warning")
        time.sleep(3)
        try:
            _log(f"Sau khi bấm Xuất Excel: {len(d.window_handles)} cửa sổ, file mới/cập nhật: {sorted(_changed_files(DOWNLOAD_DIR, before))}")
        except Exception:
            pass
        _shot(d, "import_after_export.png")
        _log("Đang chờ Inside xuất Excel (tối đa 5 phút)...")
        _set("exporting", 70)
        path = _wait_download(before, timeout=300)
        if not path:
            _shot(d, "import_download_fail.png")
            raise RuntimeError("Hết thời gian chờ tải file Excel")
        _log(f"✅ Đã tải file Excel: {os.path.basename(path)}")

        # ── Import lên Supabase ─────────────────────────────────────────
        _set("importing", 85)
        _check_cancel()
        ok, msg, count = on_file(path)
        if not ok:
            raise RuntimeError(f"Import Supabase thất bại: {msg}")
        _log(msg)
        _result.update(success=True, message=msg, count=count, file=os.path.basename(path))
        _set("done", 100)
        _log("═══ Hoàn tất import tự động Tồn Bảo Trì ═══")

    except _Cancelled:
        _log("⛔ Đã dừng import tự động", "warning")
        _set("cancelled")
        _result.update(success=False, error="Đã dừng")
    except Exception as e:
        _log(f"❌ Lỗi import tự động: {e}", "error")
        _set("error")
        _result.update(success=False, error=str(e))
    finally:
        _running = False
        _active_target = ""
        try:
            inside_fpt.close_inside_driver()
        except Exception:
            pass



def run_auto_import_tk(on_file, account=None, password=None, use_otp=True, totp_secret=None):
    """
    Import tự động DATA Trước Triển Khai (bảng `ton_tk`) từ FPT Inside:
      1. Đăng nhập inside.fpt.net
      2. Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab TRIỂN KHAI
      3. Tình trạng PTC: chọn tất cả trừ 'Hủy thi công'
      4. Từ ngày: ngày 1 tháng trước → ngày cuối tháng hiện tại
      5. Bấm 'Xem danh sách' → chờ >= 5s để đổ dữ liệu
      6. Bấm 'Xuất Excel' → Popup 'Bạn có muốn xuất Excel' → bấm OK → chờ tải file
      7. Gọi callback on_file(path) xóa dữ liệu cũ của chi nhánh & lưu mới lên Supabase `ton_tk`
    """
    global _running, _active_target, _cancel, _tk_status, _tk_percent, _tk_logs, _tk_result
    _running, _active_target, _cancel = True, "ton_tk", False
    _tk_status, _tk_percent, _tk_logs, _tk_result = "logging_in", 0, [], {}

    try:
        d_from, d_to = get_date_range()
        _log("═══════════════════════════════════════")
        _log(f"🚀 Import tự động DATA Trước Triển Khai - ton_tk ({d_from:%d/%m/%Y} → {d_to:%d/%m/%Y})")
        _log("═══════════════════════════════════════")

        # ── Bước 1: Đăng nhập ───────────────────────────────────────────
        ok, msg = inside_fpt.login_inside_fpt(
            account=account, password=password, use_otp=use_otp, totp_secret=totp_secret
        )
        _log(msg, "info" if ok else "error")
        if not ok:
            _set("error")
            _tk_result.update(success=False, error=msg)
            return
        _set("navigating", 15)
        _check_cancel()

        d = inside_fpt._inside_driver
        os.makedirs(DOWNLOAD_DIR_TK, exist_ok=True)
        for cmd, args in (
            ("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": DOWNLOAD_DIR_TK}),
            ("Page.setDownloadBehavior", {"behavior": "allow", "downloadPath": DOWNLOAD_DIR_TK}),
        ):
            try:
                d.execute_cdp_cmd(cmd, args)
            except Exception:
                pass

        # ── Bước 2: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → TRIỂN KHAI ──
        ok, msg = inside_fpt.navigate_to_trien_khai()
        _log(msg, "info" if ok else "warning")
        if not ok:
            _shot(d, "import_tk_navigate_fail.png")
            raise RuntimeError(f"Điều hướng trang Triển Khai thất bại: {msg}")
        _set("filtering", 30)
        _check_cancel()

        # ── Bước 3: Tình trạng PTC — chọn tất cả trừ 'Hủy thi công' ─────
        _log("Mở 'Tình trạng PTC' và chọn tất cả trừ 'Hủy thi công'...")
        ptc_ok, selected_ptc, excluded_ptc = _select_tinh_trang_ptc_all_except_huy(d)
        if not ptc_ok:
            _shot(d, "import_tk_ptc_fail.png")
            raise RuntimeError("Không chọn được bộ lọc 'Tình trạng PTC' (xem debug_shots/import_tk_ptc_fail.png)")
        _log(f"Đã chọn {len(selected_ptc)} Tình trạng PTC: {', '.join(selected_ptc)}")
        if excluded_ptc:
            _log(f"Đã loại trừ: {', '.join(excluded_ptc)}")
        _set("filtering", 45)
        _check_cancel()

        # ── Bước 4: Từ ngày = ngày 1 tháng trước → ngày cuối tháng hiện tại ──
        _log(f"Đặt khoảng ngày: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}")
        if not _set_date_range(d, d_from, d_to, prefer_maintenance_frame=False):
            _shot(d, "import_tk_date_fail.png")
            raise RuntimeError("Không đặt được Từ ngày / Đến ngày (xem debug_shots/import_tk_date_fail.png)")
        _set("filtering", 55)
        _check_cancel()

        # ── Bước 5: Bấm 'Xem danh sách' và chờ >= 5s để đổ dữ liệu ──────
        _log("Bấm nút 'Xem danh sách'...")
        btn_list = _find_text(d, ["XEM DANH SÁCH", "XEM DANH SACH"], exact=False, timeout=20)
        if btn_list is None:
            _shot(d, "import_tk_list_btn_fail.png")
            raise RuntimeError("Không tìm thấy nút 'Xem danh sách'")
        _click(d, btn_list)
        _log("Chờ dữ liệu Triển Khai đổ ra (tối thiểu 5 giây)...")
        _wait_data_load(d, min_seconds=5.5, max_seconds=25.0)
        _shot(d, "import_tk_after_list.png")
        _set("exporting", 65)
        _check_cancel()

        # ── Bước 6: Bấm 'Xuất Excel' → Popup xác nhận → bấm OK ──────────
        d.switch_to.default_content()
        _walk_frames(d, lambda drv: (drv.execute_script(_SAVE_PICKER_STUB_JS), None)[1])

        _log("Bấm nút 'Xuất Excel'...")
        exp = _find_text(d, ["XUẤT EXCEL", "XUAT EXCEL"], exact=False, timeout=30)
        if exp is None:
            _shot(d, "import_tk_export_fail.png")
            raise RuntimeError("Không tìm thấy nút 'Xuất Excel'")
        try:
            d.execute_script(_SAVE_PICKER_STUB_JS)
        except Exception:
            pass

        _clear_old_downloads(DOWNLOAD_DIR_TK)
        before = _snapshot_dir(DOWNLOAD_DIR_TK)
        _click(d, exp)

        if _accept_export_confirm_popup(d, timeout=15):
            _log("Đã xác nhận OK ở popup 'Bạn có muốn xuất Excel'")
        else:
            _log("Không thấy popup xác nhận 'Xuất Excel' (tiếp tục chờ tải file)", "warning")

        _shot(d, "import_tk_after_export.png")
        try:
            _log(f"File mới/cập nhật trong thư mục tải: {sorted(_changed_files(DOWNLOAD_DIR_TK, before))}")
        except Exception:
            pass
        _log("Đang chờ tải file Excel Tồn Triển Khai (tối đa 5 phút)...")
        _set("exporting", 75)
        path = _wait_download(before, timeout=300, download_dir=DOWNLOAD_DIR_TK)
        if not path:
            _shot(d, "import_tk_download_fail.png")
            raise RuntimeError("Hết thời gian chờ tải file Excel Tồn Triển Khai")
        _log(f"✅ Đã tải file Excel: {os.path.basename(path)}")

        # ── Bước 7: Lưu lên Supabase bảng ton_tk (xóa sạch data cũ trước) ──
        _set("importing", 88)
        _check_cancel()
        ok, msg, count = on_file(path)
        if not ok:
            raise RuntimeError(f"Import Supabase ton_tk thất bại: {msg}")
        _log(msg)
        _tk_result.update(success=True, message=msg, count=count, file=os.path.basename(path))
        _set("done", 100)
        _log("═══ Hoàn tất import tự động DATA Trước Triển Khai (ton_tk) ═══")

    except _Cancelled:
        _log("⛔ Đã dừng import tự động Tồn Triển Khai", "warning")
        _set("cancelled")
        _tk_result.update(success=False, error="Đã dừng")
    except Exception as e:
        _log(f"❌ Lỗi import tự động Tồn Triển Khai: {e}", "error")
        _set("error")
        _tk_result.update(success=False, error=str(e))
    finally:
        _running = False
        _active_target = ""
        try:
            inside_fpt.close_inside_driver()
        except Exception:
            pass



# ─────────────────────────────────────────────────────────────────────────────
#  AUTO ĐỔ DATA KPIs TỔNG QUAN (TK, BT, CLL30N) TỪ INSIDE NEW V5 → BÁO CÁO
# ─────────────────────────────────────────────────────────────────────────────
_KPI_LOADING_JS = """
var sels = '.k-loading-mask, .k-loading-image, .k-i-loading, .mud-progress-circular, .mud-progress-linear, .loading-overlay, .blockUI, .spinner-border';
var els = document.querySelectorAll(sels);
for (var i = 0; i < els.length; i++) {
  var el = els[i];
  if (el.offsetWidth > 0 && el.offsetHeight > 0) {
    var st = window.getComputedStyle(el);
    if (st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0.05) {
      return true;
    }
  }
}
return false;
"""

_KPI_SCROLL_TOP_JS = """
try {
  window.scrollTo(0, 0);
  if (document.documentElement) document.documentElement.scrollTop = 0;
  if (document.body) document.body.scrollTop = 0;
  var all = document.querySelectorAll('div, main, section, .k-content, .tab-content, .content-wrapper');
  for (var i = 0; i < all.length; i++) {
    if (all[i].scrollTop > 0) {
      all[i].scrollTop = 0;
    }
  }
} catch (e) {}
return false;
"""

_KPI_CLICK_TOP_TAB_JS = """
var target = (arguments[0] || '').trim().toUpperCase();
var norm = function(s){ return (s || '').replace(/\\s+/g, ' ').trim().toUpperCase(); };
var KNOWN_TABS = ['DASHBOARD', 'TRIỂN KHAI', 'TRIEN KHAI', 'BẢO TRÌ', 'BAO TRI', 'PHÂN CÔNG TỐI ƯU', 'CSKH MỞ RỘNG'];

// Luôn cuộn frame về đầu trang trước khi tìm tab (tránh r.top âm sau khi TK/BT cuộn xuống nút Xuất Excel)
try {
  window.scrollTo(0, 0);
  if (document.documentElement) document.documentElement.scrollTop = 0;
  if (document.body) document.body.scrollTop = 0;
  document.querySelectorAll('div, main, section, .k-content, .tab-content, .content-wrapper').forEach(function(sc){
    if (sc.scrollTop > 0) sc.scrollTop = 0;
  });
} catch (e) {}

var scrollY = window.pageYOffset || (document.documentElement && document.documentElement.scrollTop) || (document.body && document.body.scrollTop) || 0;
var cands = [];
var nodes = document.querySelectorAll('a, button, li, span, div[role="tab"]');
for (var i = 0; i < nodes.length; i++) {
  var el = nodes[i];
  if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
  if (el.children.length > 2) continue;
  var t = norm(el.textContent);
  if (t !== target) continue;

  var r = el.getBoundingClientRect();
  var docTop = r.top + scrollY;

  // Nhận diện thanh tab Báo cáo dựa vào các tab anh em (DASHBOARD / TRIỂN KHAI / BẢO TRÌ / ...)
  var inTabBar = false;
  var anc = el.parentElement;
  for (var depth = 0; depth < 4 && anc; depth++, anc = anc.parentElement) {
    var ancTxt = norm(anc.textContent);
    var hits = 0;
    for (var k = 0; k < KNOWN_TABS.length; k++) {
      if (ancTxt.indexOf(KNOWN_TABS[k]) >= 0) hits++;
    }
    if (hits >= 2 && ancTxt.length < 400) {
      inTabBar = true;
      break;
    }
  }

  // Nếu không nằm trong cụm tab anh em thì chỉ xét vùng phía trên trang (tính theo tọa độ tài liệu, không loại r.top âm)
  if (!inTabBar && (docTop < -20 || docTop > 420)) continue;

  var tag = (el.tagName || '').toUpperCase();
  var score = 0;
  if (inTabBar) score += 1000;
  if (tag === 'A' || tag === 'BUTTON' || el.getAttribute('role') === 'tab') score += 50;
  else if (tag === 'LI') score += 20;
  score -= Math.max(0, docTop) * 0.1;

  cands.push({el: el, score: score, docTop: docTop, inTabBar: inTabBar});
}

if (!cands.length) return null;
cands.sort(function(a, b){ return (b.score - a.score) || (a.docTop - b.docTop); });
var best = cands[0];
var clickTarget = best.el;
if (clickTarget.tagName === 'LI' || clickTarget.tagName === 'SPAN') {
  var innerClickable = clickTarget.querySelector('a, button, [role="tab"]');
  if (innerClickable && innerClickable.offsetWidth > 0 && innerClickable.offsetHeight > 0) {
    clickTarget = innerClickable;
  }
}
try { clickTarget.scrollIntoView({block: 'center', inline: 'nearest'}); } catch (e) {}
clickTarget.click();
if (clickTarget !== best.el) {
  try { best.el.click(); } catch (e) {}
}
return {ok: true, inTabBar: best.inTabBar, docTop: Math.round(best.docTop), tag: clickTarget.tagName};
"""

_KPI_VERIFY_TAB_JS = """
var tab = (arguments[0] || '').trim().toUpperCase();
var norm = function(s){ return (s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); };
var markers = [];
if (tab.indexOf('BẢO TRÌ') >= 0 || tab.indexOf('BAO TRI') >= 0) {
  markers = ['trung tâm', 'xem theo tg', 'loại bc', 'ttsc ban đầu'];
} else if (tab.indexOf('TRIỂN KHAI') >= 0 || tab.indexOf('TRIEN KHAI') >= 0) {
  markers = ['khách hàng của', 'thuộc tính nhân viên', 'loại báo cáo', 'tài khoản siêu tốc'];
} else {
  return true;
}
var hits = 0;
var seen = {};
var all = document.querySelectorAll('label, span, div, td, th, p, b, strong');
for (var i = 0; i < all.length; i++) {
  var el = all[i];
  if (el.offsetWidth === 0 || el.offsetHeight === 0 || el.children.length > 1) continue;
  var t = norm(el.textContent).replace(/:$/, '');
  for (var m = 0; m < markers.length; m++) {
    if (t === markers[m] && !seen[markers[m]]) {
      seen[markers[m]] = true;
      hits++;
    }
  }
}
return hits >= 2;
"""

_KPI_SELECT_DROPDOWN_JS = """
var labels = (arguments[0] || []).map(function(s){ return s.toLowerCase(); });
var optTarget = (arguments[1] || '').toLowerCase();
var preferBelow = !!arguments[2];
var maxTop = arguments[3] || 99999;

var norm = function(s){
  return (s || '')
    .replace(/\\u00a0/g, ' ')
    .replace(/\\s*>=\\s*/g, '>=')
    .replace(/\\s*<=\\s*/g, '<=')
    .replace(/\\s*-\\s*/g, '-')
    .replace(/\\s+/g, ' ')
    .trim()
    .toLowerCase();
};
var targetNorm = norm(optTarget);

// 1. Tìm nhãn khớp trong frame hiện tại (dùng tọa độ tài liệu docTop để không lỗi khi trang đã cuộn xuống)
var scrollY = window.pageYOffset || (document.documentElement && document.documentElement.scrollTop) || (document.body && document.body.scrollTop) || 0;
var labelEls = [];
var all = document.querySelectorAll('label, span, div, td, th, p, b, strong');
for (var i = 0; i < all.length; i++) {
  var el = all[i];
  if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
  if (el.children.length > 1) continue;
  var r = el.getBoundingClientRect();
  var docTop = r.top + scrollY;
  if (docTop < -20 || docTop > maxTop) continue;
  var t = norm(el.textContent).replace(/:$/, '');
  for (var j = 0; j < labels.length; j++) {
    if (t === norm(labels[j])) {
      labelEls.push({el: el, rect: r, docTop: docTop});
      break;
    }
  }
}
if (!labelEls.length) return null;

// Nếu ưu tiên header trên cùng -> lấy label có docTop nhỏ nhất; ngược lại ưu tiên label bên trong form
labelEls.sort(function(a, b){ return preferBelow ? (a.docTop - b.docTop) : (b.docTop - a.docTop); });
if (!preferBelow && labelEls.length > 1) {
  // Với 'Đối tác' hoặc 'Nhân viên' xuất hiện ở top bar (y < 150): loại top bar khi chọn field trong form
  var inForm = labelEls.filter(function(x){ return x.docTop > 150; });
  if (inForm.length) labelEls = inForm;
  labelEls.sort(function(a, b){ return a.docTop - b.docTop; });
}

var lbl = labelEls[0];
var lr = lbl.rect;

// 2. Tìm tất cả control dropdown khả dĩ (native select, Kendo, Select2, Bootstrap-Select, Chosen, MudBlazor...)
var widgets = [];
var wSel = [
  'select',
  '.k-dropdown',
  '.k-combobox',
  '.k-picker',
  '.select2-container',
  '.chosen-container',
  '.bootstrap-select',
  '.btn-group > button.dropdown-toggle',
  'button.dropdown-toggle',
  '.multiselect',
  '[role="combobox"]',
  '[role="listbox"]'
].join(', ');
document.querySelectorAll(wSel).forEach(function(w){
  var vis = (w.offsetWidth > 0 && w.offsetHeight > 0);
  var wr = vis ? w.getBoundingClientRect() : (w.parentElement ? w.parentElement.getBoundingClientRect() : {top:0,left:0,width:0,height:0});
  if (wr.width === 0 || wr.height === 0) return;
  var wDocTop = wr.top + scrollY;
  if (wDocTop < -20 || wDocTop > maxTop + 110) return;
  widgets.push({el: w, rect: wr});
});

var bestWidget = null, bestScore = 1e9;
for (var k = 0; k < widgets.length; k++) {
  var w = widgets[k];
  var wr = w.rect;
  if (preferBelow) {
    // Label nằm trên box (top header bar)
    var dy = wr.top - lr.bottom;
    var dx = Math.abs(wr.left - lr.left);
    if (dy >= -8 && dy <= 55 && dx <= 70) {
      var sc = dy * 2 + dx;
      if (sc < bestScore) { bestScore = sc; bestWidget = w.el; }
    }
  } else {
    // Label nằm bên trái box (form filter)
    var dyMid = Math.abs((wr.top + wr.height / 2) - (lr.top + lr.height / 2));
    var dxRight = wr.left - lr.right;
    if (dyMid <= 26 && dxRight >= -10 && dxRight <= 280) {
      var sc2 = dyMid * 4 + Math.max(0, dxRight);
      if (sc2 < bestScore) { bestScore = sc2; bestWidget = w.el; }
    }
  }
}

// Fallback khoảng cách gần nhất trong cùng vùng
if (!bestWidget) {
  for (var k2 = 0; k2 < widgets.length; k2++) {
    var w2 = widgets[k2], wr2 = w2.rect;
    var dist = Math.hypot((wr2.left - lr.left), (wr2.top - lr.top));
    if (dist < bestScore && dist < 240) { bestScore = dist; bestWidget = w2.el; }
  }
}
if (!bestWidget) return null;

// 3a. Thử Kendo UI widget API trước (nhanh và ổn định nhất trên Inside New V5)
try {
  var jq = window.jQuery || window.$;
  if (jq) {
    var targets = [bestWidget];
    var innerSel = bestWidget.querySelector ? bestWidget.querySelector('select, input') : null;
    if (innerSel) targets.push(innerSel);
    for (var ti = 0; ti < targets.length; ti++) {
      var $t = jq(targets[ti]);
      var kw = ($t.data && ($t.data('kendoDropDownList') || $t.data('kendoComboBox') || $t.data('kendoMultiSelect'))) || null;
      if (kw && kw.dataSource) {
        var view = kw.dataSource.view ? kw.dataSource.view() : (kw.dataSource.data ? kw.dataSource.data() : []);
        var textField = (kw.options && kw.options.dataTextField) || '';
        for (var vi = 0; vi < view.length; vi++) {
          var item = view[vi];
          var txt = textField ? (item[textField] || '') : (item.Text || item.text || item.Name || item.name || String(item));
          var tn = norm(txt);
          if (tn === targetNorm || (targetNorm.length >= 6 && tn.indexOf(targetNorm) >= 0)) {
            if (kw.select) {
              kw.select(vi);
            } else if (kw.value) {
              var vf = (kw.options && kw.options.dataValueField) || '';
              kw.value(vf ? item[vf] : item);
            }
            if (kw.trigger) kw.trigger('change');
            $t.trigger('change');
            return {ok: true, method: 'kendo', selected: String(txt)};
          }
        }
      }
    }
  }
} catch (e) {}

// 3b. Thử native <select> (kể cả select ẩn đứng sau Select2 / Bootstrap-Select / Chosen)
var sel = bestWidget.tagName === 'SELECT' ? bestWidget : (bestWidget.querySelector ? bestWidget.querySelector('select') : null);
if (!sel && bestWidget.parentElement) {
  sel = bestWidget.parentElement.querySelector('select');
}
if (sel && sel.options && sel.options.length > 0) {
  var matchedIdx = -1;
  for (var oi = 0; oi < sel.options.length; oi++) {
    var ot = norm(sel.options[oi].textContent || sel.options[oi].label || '');
    if (ot === targetNorm) { matchedIdx = oi; break; }
  }
  if (matchedIdx < 0) {
    for (var oi2 = 0; oi2 < sel.options.length; oi2++) {
      var ot2 = norm(sel.options[oi2].textContent || sel.options[oi2].label || '');
      if (targetNorm.length >= 6 && ot2.indexOf(targetNorm) >= 0) { matchedIdx = oi2; break; }
    }
  }
  if (matchedIdx >= 0) {
    sel.selectedIndex = matchedIdx;
    sel.options[matchedIdx].selected = true;
    sel.value = sel.options[matchedIdx].value;
    ['input', 'change'].forEach(function(ev){ sel.dispatchEvent(new Event(ev, {bubbles: true})); });
    try {
      var jq2 = window.jQuery || window.$;
      if (jq2) {
        var $s = jq2(sel);
        $s.val(sel.options[matchedIdx].value).trigger('change');
        if ($s.selectpicker) { try { $s.selectpicker('refresh'); } catch (e) {} }
        if ($s.trigger) { try { $s.trigger('chosen:updated'); } catch (e) {} }
      }
    } catch (e) {}
    return {ok: true, method: 'select', selected: (sel.options[matchedIdx].textContent || '').trim()};
  }
}

// 3c. Trả về trigger hiển thị để Python bấm mở popup rồi chọn option bằng click UI
var triggerEl = bestWidget;
if (triggerEl.offsetWidth === 0 || triggerEl.offsetHeight === 0) {
  triggerEl =
    triggerEl.closest('.k-dropdown, .k-combobox, .k-picker, .bootstrap-select, .select2-container, .chosen-container, .btn-group') ||
    triggerEl.parentElement ||
    triggerEl;
}
return {ok: false, reason: 'need_click_open', trigger: triggerEl};
"""

_KPI_CLICK_OPEN_OPTION_JS = """
var optTarget = (arguments[0] || '').toLowerCase();
var norm = function(s){
  return (s || '')
    .replace(/\\u00a0/g, ' ')
    .replace(/\\s*>=\\s*/g, '>=')
    .replace(/\\s*<=\\s*/g, '<=')
    .replace(/\\s*-\\s*/g, '-')
    .replace(/\\s+/g, ' ')
    .trim()
    .toLowerCase();
};
var targetNorm = norm(optTarget);
var items = document.querySelectorAll(
  '.k-animation-container li, ul.k-list li, .k-list-item, .select2-results__option, ' +
  '.chosen-results li, [role="option"], .dropdown-menu a, .dropdown-menu li, ' +
  '.dropdown-menu label, .mud-list-item'
);
var fallback = null;
for (var i = 0; i < items.length; i++) {
  var el = items[i];
  if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
  var t = norm(el.textContent);
  if (t === targetNorm) {
    el.scrollIntoView({block: 'nearest'});
    el.click();
    return {ok: true, selected: (el.textContent || '').trim()};
  }
  if (!fallback && targetNorm.length >= 6 && t.indexOf(targetNorm) >= 0) {
    fallback = el;
  }
}
if (fallback) {
  fallback.scrollIntoView({block: 'nearest'});
  fallback.click();
  return {ok: true, selected: (fallback.textContent || '').trim()};
}
return null;
"""

_KPI_SET_DATES_JS = """
var fDmy = arguments[0], fIso = arguments[1], tDmy = arguments[2], tIso = arguments[3];
var re = /^\\d{2}\\/\\d{2}\\/\\d{4}$/;
var inputs = [];
document.querySelectorAll('input').forEach(function(el){
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  if (el.type === 'hidden' || el.disabled) return;
  var v = (el.value || '').trim();
  var role = (el.getAttribute('data-role') || '').toLowerCase();
  var cls = (el.className || '').toLowerCase();
  if (el.type === 'date' || role === 'datepicker' || re.test(v) || cls.indexOf('datepicker') >= 0) {
    inputs.push(el);
  }
});
if (inputs.length < 2) return null;

function setOne(el, dmy, iso) {
  var cur = (el.value || '').trim();
  if (cur === dmy || cur === iso) return cur;
  var val = (el.type === 'date') ? iso : dmy;
  var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (setter && setter.set) setter.set.call(el, val); else el.value = val;
  try {
    var jq = window.jQuery || window.$;
    if (jq) {
      var $el = jq(el);
      var p = dmy.split('/');
      var dt = new Date(parseInt(p[2], 10), parseInt(p[1], 10) - 1, parseInt(p[0], 10));
      var kd = $el.data && ($el.data('kendoDatePicker') || $el.data('kendoDateTimePicker'));
      if (kd) { kd.value(dt); kd.trigger('change'); }
      else if ($el.datepicker) { try { $el.datepicker('setDate', dt); } catch (e) {} }
      $el.trigger('change');
    }
  } catch (e) {}
  ['input', 'change', 'blur'].forEach(function(ev){ el.dispatchEvent(new Event(ev, {bubbles: true})); });
  return el.value;
}

var v1 = setOne(inputs[0], fDmy, fIso);
var v2 = setOne(inputs[1], tDmy, tIso);
return {ok: (v1 === fDmy || v1 === fIso) && (v2 === tDmy || v2 === tIso), v1: v1, v2: v2};
"""

_KPI_CLICK_SUMMARY_CELL_JS = """
var targetGroup = (arguments[0] || '').toLowerCase();
var targetLeaf = (arguments[1] || '').toLowerCase();

var norm = function(s){
  return (s || '')
    .replace(/\\u00a0/g, ' ')
    .replace(/\\s*>=\\s*/g, '>=')
    .replace(/\\s*<=\\s*/g, '<=')
    .replace(/\\s+/g, ' ')
    .trim()
    .toLowerCase();
};
var gNorm = norm(targetGroup);
var lNorm = norm(targetLeaf);

function parseHeaderMatrix(thead) {
  var rows = thead ? Array.prototype.slice.call(thead.querySelectorAll('tr')) : [];
  if (!rows.length) return [];
  var grid = [];
  for (var r = 0; r < rows.length; r++) {
    grid[r] = grid[r] || [];
    var c = 0;
    var cells = rows[r].querySelectorAll('th, td');
    for (var i = 0; i < cells.length; i++) {
      while (grid[r][c] !== undefined) c++;
      var cell = cells[i];
      var rs = parseInt(cell.getAttribute('rowspan') || '1', 10) || 1;
      var cs = parseInt(cell.getAttribute('colspan') || '1', 10) || 1;
      var txt = norm(cell.textContent);
      for (var dr = 0; dr < rs; dr++) {
        grid[r + dr] = grid[r + dr] || [];
        for (var dc = 0; dc < cs; dc++) {
          grid[r + dr][c + dc] = txt;
        }
      }
      c += cs;
    }
  }
  var nCols = 0;
  for (var ri = 0; ri < grid.length; ri++) {
    if (grid[ri].length > nCols) nCols = grid[ri].length;
  }
  var cols = [];
  for (var ci = 0; ci < nCols; ci++) {
    var topText = (grid[0] && grid[0][ci]) || '';
    var leafText = (grid[grid.length - 1] && grid[grid.length - 1][ci]) || topText;
    cols.push({index: ci, group: topText, leaf: leafText});
  }
  return cols;
}

// Tập hợp các cặp (thead, tbody) hiển thị: hỗ trợ cả Kendo Grid tách header/content lẫn table thường
var pairs = [];
document.querySelectorAll('.k-grid').forEach(function(g){
  if (g.offsetWidth === 0 || g.offsetHeight === 0) return;
  var th = g.querySelector('.k-grid-header thead') || g.querySelector('thead');
  var tb = g.querySelector('.k-grid-content tbody') || g.querySelector('tbody');
  if (th && tb) pairs.push({thead: th, tbody: tb});
});
document.querySelectorAll('table').forEach(function(tbl){
  if (tbl.offsetWidth === 0 || tbl.offsetHeight === 0) return;
  if (tbl.closest('.k-grid')) return;
  var th = tbl.querySelector('thead');
  var tb = tbl.querySelector('tbody');
  if (th && tb) pairs.push({thead: th, tbody: tb});
});

for (var p = 0; p < pairs.length; p++) {
  var cols = parseHeaderMatrix(pairs[p].thead);
  var colIdx = -1;
  for (var ci = 0; ci < cols.length; ci++) {
    var col = cols[ci];
    var leafOk = (col.leaf === lNorm);
    var groupOk = !gNorm || (col.group === gNorm || col.group.indexOf(gNorm) >= 0);
    if (leafOk && groupOk) {
      colIdx = col.index;
      break;
    }
  }
  if (colIdx < 0) continue;

  var trs = Array.prototype.slice.call(pairs[p].tbody.querySelectorAll('tr')).filter(function(tr){
    return tr.offsetWidth > 0 && tr.offsetHeight > 0 && tr.cells && tr.cells.length > colIdx;
  });
  if (!trs.length) continue;

  // Chọn dòng đầu tiên (ưu tiên dòng chứa 'ho chi minh' / 'hồ chí minh', tránh dòng 'Tổng')
  var targetTr = null;
  for (var ti = 0; ti < trs.length; ti++) {
    var rowTxt = norm(trs[ti].textContent);
    if (rowTxt.indexOf('ho chi minh') >= 0 || rowTxt.indexOf('hồ chí minh') >= 0) {
      targetTr = trs[ti];
      break;
    }
  }
  if (!targetTr) {
    for (var ti2 = 0; ti2 < trs.length; ti2++) {
      var firstTxt = norm((trs[ti2].cells[0] && trs[ti2].cells[0].textContent) || '');
      if (firstTxt !== 'tổng' && firstTxt !== 'tong' && firstTxt !== 'total') {
        targetTr = trs[ti2];
        break;
      }
    }
  }
  if (!targetTr) targetTr = trs[0];

  var td = targetTr.cells[colIdx];
  if (!td) continue;
  var rawTxt = (td.textContent || '').trim();
  var digits = rawTxt.replace(/[.,\\s]/g, '');
  var numVal = /^[0-9]+$/.test(digits) ? parseInt(digits, 10) : -1;
  if (numVal === 0) {
    return {found: true, zero: true, value: 0, text: rawTxt, colIdx: colIdx};
  }
  var clickable = td.querySelector('a, button, span[onclick], [role="button"], span') || td;
  clickable.scrollIntoView({block: 'center'});
  clickable.click();
  if (clickable !== td) {
    try { td.click(); } catch (e) {}
  }
  return {found: true, zero: false, value: numVal, text: rawTxt, colIdx: colIdx};
}
return null;
"""

_KPI_CLICK_DETAIL_EXPORT_JS = """
var norm = function(s){ return (s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); };
var cands = [];
document.querySelectorAll('button, a, input[type="button"], .k-button, .btn, span, div').forEach(function(el){
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  if ((el.tagName === 'SPAN' || el.tagName === 'DIV') && el.children.length > 2) return;
  var t = norm(el.textContent || el.value || '');
  if (t.length > 35) return;
  if (t.indexOf('xuất excel') >= 0 || t.indexOf('xuat excel') >= 0 || t.indexOf('xuất file excel') >= 0) {
    var score = 0;
    var cls = (el.className || '').toLowerCase();
    // Ưu tiên nút nằm trong toolbar của bảng Chi tiết (bên cạnh ô Tìm kiếm / .k-grid-toolbar / Danh sách chi tiết)
    var parentTxt = norm((el.parentElement && el.parentElement.textContent) || '');
    var box = el.closest('.tab-pane, .k-content, .k-grid, [role="tabpanel"], section, div');
    var boxTxt = norm((box && box.textContent) || '').slice(0, 400);
    if (el.tagName === 'BUTTON' || el.tagName === 'A' || cls.indexOf('btn') >= 0 || cls.indexOf('k-button') >= 0) score += 10;
    if (cls.indexOf('k-grid-excel') >= 0 || el.closest('.k-grid-toolbar')) score += 50;
    if (parentTxt.indexOf('tìm kiếm') >= 0 || parentTxt.indexOf('tim kiem') >= 0) score += 40;
    if (boxTxt.indexOf('danh sách chi tiết') >= 0 || boxTxt.indexOf('danh sach chi tiet') >= 0) score += 30;
    if (boxTxt.indexOf('số hđ') >= 0 || boxTxt.indexOf('số hợp đồng') >= 0) score += 20;
    // Trừ điểm nút Xuất Excel màu xanh ở tab Báo cáo tổng hợp
    if (boxTxt.indexOf('báo cáo đúng hẹn triển khai') >= 0 || boxTxt.indexOf('khg >= 3 checklist') >= 0) score -= 25;
    cands.push({el: el, score: score, text: t, top: el.getBoundingClientRect().top});
  }
});
if (!cands.length) return null;
cands.sort(function(a, b){ return (b.score - a.score) || (b.top - a.top); });
var best = cands[0];
best.el.scrollIntoView({block: 'center'});
best.el.click();
return {ok: true, text: best.text, score: best.score};
"""

_KPI_DETAIL_READY_JS = """
var norm = function(s){ return (s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); };
var hasDetailHeading = false;
var els = document.querySelectorAll('h1,h2,h3,h4,h5,div,span,p,th');
for (var i = 0; i < els.length; i++) {
  var el = els[i];
  if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
  var t = norm(el.textContent);
  if (t.indexOf('danh sách chi tiết') >= 0 || t === 'số hđ' || t === 'số hợp đồng') {
    hasDetailHeading = true;
    break;
  }
}
var hasExport = false;
document.querySelectorAll('button, a, .k-button').forEach(function(el){
  if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
  var t = norm(el.textContent || '');
  if (t.indexOf('xuất excel') >= 0 || t.indexOf('xuất file excel') >= 0) hasExport = true;
});
return hasDetailHeading && hasExport;
"""


def _kpi_wait_idle(d, min_seconds: float = 5.0, max_seconds: float = 35.0) -> None:
    start = time.time()
    while time.time() - start < min_seconds:
        _check_cancel()
        time.sleep(0.5)
    while time.time() - start < max_seconds:
        _check_cancel()
        try:
            d.switch_to.default_content()
            busy = _walk_frames(d, lambda drv: drv.execute_script(_KPI_LOADING_JS), max_depth=4)
            if not busy:
                return
        except Exception:
            return
        time.sleep(0.7)


def _kpi_select_dropdown(
    d,
    label_texts: list[str],
    option_text: str,
    *,
    prefer_below: bool = False,
    max_top: int = 99999,
    timeout: int = 18,
) -> tuple[bool, str]:
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        d.switch_to.default_content()
        res = _walk_frames(
            d,
            lambda drv: drv.execute_script(
                _KPI_SELECT_DROPDOWN_JS, label_texts, option_text, prefer_below, max_top
            ),
            max_depth=4,
        )
        if isinstance(res, dict) and res.get("ok"):
            return True, f"{res.get('selected')} ({res.get('method')})"
        if isinstance(res, dict) and res.get("reason") == "need_click_open" and res.get("trigger") is not None:
            try:
                _click(d, res["trigger"])
                time.sleep(0.7)
                picked = d.execute_script(_KPI_CLICK_OPEN_OPTION_JS, option_text)
                if not (isinstance(picked, dict) and picked.get("ok")):
                    d.switch_to.default_content()
                    picked = _walk_frames(
                        d, lambda drv: drv.execute_script(_KPI_CLICK_OPEN_OPTION_JS, option_text), max_depth=4
                    )
                if isinstance(picked, dict) and picked.get("ok"):
                    return True, f"{picked.get('selected')} (popup)"
            except Exception:
                pass
        time.sleep(0.8)
    return False, f"Không chọn được '{option_text}' cho '{label_texts[0]}'"


def _kpi_ensure_main_window(d) -> None:
    """Đảm bảo Chrome đang ở cửa sổ chính của Inside và đóng các tab trống phụ (nếu tải Excel mở tab mới)."""
    try:
        _accept_alerts(d, timeout=0.4)
    except Exception:
        pass
    try:
        handles = list(d.window_handles or [])
        if len(handles) > 1:
            main_h = handles[0]
            for h in handles[1:]:
                try:
                    d.switch_to.window(h)
                    cur_u = (d.current_url or "").lower()
                    if cur_u in ("", "about:blank") or "export" in cur_u or "download" in cur_u:
                        d.close()
                except Exception:
                    pass
            d.switch_to.window(main_h)
    except Exception:
        pass


def _kpi_reset_scroll(d) -> None:
    """Cuộn tất cả frame/container về đầu trang để thanh tab và bộ lọc phía trên luôn trong vùng nhìn thấy."""
    try:
        d.switch_to.default_content()
        _walk_frames(d, lambda drv: drv.execute_script(_KPI_SCROLL_TOP_JS), max_depth=4)
    except Exception:
        pass


def _kpi_is_tab_active(d, tab_name: str) -> bool:
    try:
        d.switch_to.default_content()
        return bool(_walk_frames(d, lambda drv: drv.execute_script(_KPI_VERIFY_TAB_JS, tab_name), max_depth=4))
    except Exception:
        return False


def _kpi_click_top_tab(d, tab_name: str, timeout: int = 20) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        _kpi_ensure_main_window(d)
        _kpi_reset_scroll(d)
        d.switch_to.default_content()
        res = _walk_frames(d, lambda drv: drv.execute_script(_KPI_CLICK_TOP_TAB_JS, tab_name), max_depth=4)
        if res:
            # Chờ form của tab đích thực sự xuất hiện (tránh click trúng lúc đang tải/overlay)
            verify_end = min(end, time.time() + 5.0)
            while time.time() < verify_end:
                _check_cancel()
                if _kpi_is_tab_active(d, tab_name):
                    time.sleep(0.8)
                    return True
                time.sleep(0.5)
            # Nếu vẫn tìm thấy trong thanh tab nhưng Inside chậm tải thêm chút -> chờ idle rồi kiểm tra lại 1 lần nữa
            _kpi_wait_idle(d, min_seconds=1.2, max_seconds=8.0)
            if _kpi_is_tab_active(d, tab_name):
                return True
        time.sleep(0.8)
    return False


def _kpi_ensure_report_tab(d, tab_name: str, partner: str, target_key: str, log_fn) -> bool:
    """
    Chuyển sang tab Báo cáo (`TRIỂN KHAI` / `BẢO TRÌ`) với cơ chế tự phục hồi:
    Nếu không tìm thấy/chuyển được (VD iframe bị kẹt hoặc reload sau khi tải Excel trước đó),
    tự động chụp ảnh chẩn đoán, mở lại Inside New V5 → Báo cáo, chọn lại Đối tác và thử lại.
    """
    if _kpi_click_top_tab(d, tab_name, timeout=18):
        return True

    _shot(d, f"kpi_{target_key}_tab_fail.png")
    try:
        cur_url = d.current_url
        n_win = len(d.window_handles or [])
    except Exception:
        cur_url, n_win = "?", 0
    log_fn(
        f"⚠️ [{target_key.upper()}] Chưa chuyển được sang tab '{tab_name}' (URL={cur_url}, tabs={n_win}) → "
        f"tự động mở lại trang Báo cáo & chọn lại Đối tác '{partner}'...",
        "warning",
    )

    _kpi_ensure_main_window(d)
    ok_nav, msg_nav = inside_fpt.navigate_to_bao_cao()
    log_fn(f"[{target_key.upper()}] Phục hồi Báo cáo: {msg_nav}", "info" if ok_nav else "error")
    if not ok_nav:
        return False

    ok_dt, dt_msg = _kpi_select_dropdown(
        d, ["Đối tác", "Doi tac"], partner, prefer_below=True, max_top=220, timeout=20
    )
    if ok_dt:
        log_fn(f"[{target_key.upper()}] Đã chọn lại Đối tác: {dt_msg}")
    else:
        log_fn(f"⚠️ [{target_key.upper()}] {dt_msg}", "warning")
    time.sleep(1.0)

    return _kpi_click_top_tab(d, tab_name, timeout=20)


def _kpi_set_dates(d, d_from: date, d_to: date, timeout: int = 20) -> bool:
    f_dmy, f_iso = d_from.strftime("%d/%m/%Y"), d_from.isoformat()
    t_dmy, t_iso = d_to.strftime("%d/%m/%Y"), d_to.isoformat()
    end = time.time() + timeout
    while time.time() < end:
        _check_cancel()
        d.switch_to.default_content()
        res = _walk_frames(
            d,
            lambda drv: drv.execute_script(_KPI_SET_DATES_JS, f_dmy, f_iso, t_dmy, t_iso),
            max_depth=4,
        )
        if isinstance(res, dict) and res.get("ok"):
            return True
        time.sleep(0.8)
    return False


def _kpi_click_view_report(d, timeout: int = 20) -> bool:
    btn = _find_text(d, ["XEM BÁO CÁO", "XEM BAO CAO"], exact=False, timeout=timeout)
    if btn is None:
        return False
    _click(d, btn)
    return True


def _kpi_set_download_dir(d, target_dir: str) -> None:
    os.makedirs(target_dir, exist_ok=True)
    for cmd, args in (
        ("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": target_dir}),
        ("Page.setDownloadBehavior", {"behavior": "allow", "downloadPath": target_dir}),
    ):
        try:
            d.execute_cdp_cmd(cmd, args)
        except Exception:
            pass


def _kpi_export_current_report(
    d,
    *,
    target: str,
    summary_group: str,
    summary_leaf: str,
    log_fn,
) -> tuple[str, str | None]:
    """
    Chờ bảng Báo cáo hiển thị -> bấm vào đúng ô số tổng -> chờ bảng Chi tiết -> bấm Xuất Excel -> chờ tải file.
    Trả về `(status, file_path_or_error)` trong đó status ∈ {"ok", "zero", "error"}.
    """
    log_fn(f"[{target.upper()}] Chờ bảng kết quả báo cáo (tối thiểu 5 giây)...")
    _kpi_wait_idle(d, min_seconds=5.2, max_seconds=40.0)

    # Tìm và bấm đúng ô số tổng trên bảng Báo cáo
    clicked_info = None
    end_cell = time.time() + 45
    while time.time() < end_cell:
        _check_cancel()
        d.switch_to.default_content()
        res = _walk_frames(
            d,
            lambda drv: drv.execute_script(_KPI_CLICK_SUMMARY_CELL_JS, summary_group, summary_leaf),
            max_depth=4,
        )
        if isinstance(res, dict) and res.get("found"):
            clicked_info = res
            break
        time.sleep(1.2)

    if not clicked_info:
        _shot(d, f"kpi_{target}_summary_fail.png")
        return "error", f"Không tìm thấy cột '{summary_leaf}' trên bảng báo cáo {target.upper()}."

    if clicked_info.get("zero"):
        log_fn(f"[{target.upper()}] Số lượng báo cáo = 0 trong khoảng ngày đã chọn → bỏ qua an toàn.", "warning")
        return "zero", None

    log_fn(f"[{target.upper()}] Đã bấm vào số lượng ({summary_leaf}): {clicked_info.get('text')}")

    # Chờ sub-tab Chi tiết tải xong (tối thiểu 5s + hết spinner)
    _kpi_wait_idle(d, min_seconds=5.5, max_seconds=60.0)
    end_det = time.time() + 30
    while time.time() < end_det:
        _check_cancel()
        d.switch_to.default_content()
        ready = _walk_frames(d, lambda drv: drv.execute_script(_KPI_DETAIL_READY_JS), max_depth=4)
        if ready:
            break
        time.sleep(1.0)

    # Bật stub showSaveFilePicker cho Chrome ẩn + đổi thư mục tải riêng cho target
    target_dir = os.path.join(DOWNLOAD_DIR_KPI, target)
    _kpi_set_download_dir(d, target_dir)
    _clear_old_downloads(target_dir)
    before = _snapshot_dir(target_dir)

    d.switch_to.default_content()
    _walk_frames(d, lambda drv: (drv.execute_script(_SAVE_PICKER_STUB_JS), None)[1])

    exp_res = None
    end_exp = time.time() + 25
    while time.time() < end_exp:
        _check_cancel()
        d.switch_to.default_content()
        res = _walk_frames(d, lambda drv: drv.execute_script(_KPI_CLICK_DETAIL_EXPORT_JS), max_depth=4)
        if isinstance(res, dict) and res.get("ok"):
            exp_res = res
            break
        time.sleep(1.0)

    if not exp_res:
        _shot(d, f"kpi_{target}_export_btn_fail.png")
        return "error", f"Không tìm thấy nút Xuất Excel ở bảng Chi tiết {target.upper()}."

    log_fn(f"[{target.upper()}] Đã bấm '{exp_res.get('text')}' → chờ tải file Excel...")
    _accept_export_confirm_popup(d, timeout=8)

    path = _wait_download(before, timeout=300, download_dir=target_dir)
    if not path:
        _shot(d, f"kpi_{target}_download_fail.png")
        return "error", f"Hết thời gian chờ tải file Excel {target.upper()}."

    log_fn(f"[{target.upper()}] ✅ Đã tải file Excel: {os.path.basename(path)}")
    _kpi_reset_scroll(d)
    return "ok", path


def _kpi_is_driver_alive(d) -> bool:
    """Kiểm tra phiên ChromeDriver còn sống hay đã sập (VD: WinError 10061 sau khi tải file lớn)."""
    if d is None:
        return False
    try:
        handles = d.window_handles
        if not handles:
            return False
        d.switch_to.default_content()
        return True
    except Exception:
        return False


def _kpi_open_fresh_report_session(
    *,
    partner: str,
    account,
    password,
    use_otp: bool,
    totp_secret,
    emit_prog,
    emit_log,
    is_recovery: bool = False,
):
    """Đóng phiên Chrome cũ/chết (nếu có), đăng nhập mới Inside V5 → Báo cáo và chọn Đối tác."""
    if is_recovery:
        try:
            inside_fpt.close_inside_driver()
        except Exception:
            pass
        time.sleep(2.5)

    prefix = "[Khôi phục Chrome] " if is_recovery else ""
    emit_prog("logging_in", 8, f"{prefix}Đang đăng nhập inside.fpt.net...")
    ok, msg = inside_fpt.login_inside_fpt(
        account=account, password=password, use_otp=use_otp, totp_secret=totp_secret
    )
    emit_log(f"{prefix}{msg}", "info" if ok else "error")
    if not ok:
        return False, None, msg
    _check_cancel()

    d = inside_fpt._inside_driver
    emit_prog("logging_in", 16, f"{prefix}Đang mở Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo...")
    ok_nav, msg_nav = inside_fpt.navigate_to_bao_cao()
    emit_log(f"{prefix}{msg_nav}", "info" if ok_nav else "error")
    if not ok_nav:
        _shot(d, "kpi_navigate_bao_cao_fail.png")
        return False, d, msg_nav
    _check_cancel()

    emit_prog("logging_in", 22, f"{prefix}Đang chọn Đối tác: {partner}...")
    ok_dt, dt_msg = _kpi_select_dropdown(
        d, ["Đối tác", "Doi tac"], partner, prefer_below=True, max_top=220, timeout=20
    )
    if not ok_dt:
        _shot(d, "kpi_select_partner_fail.png")
        emit_log(f"⚠️ {prefix}{dt_msg} (tiếp tục kiểm tra bộ lọc)", "warning")
    else:
        emit_log(f"✅ {prefix}Đã chọn Đối tác: {dt_msg}")
    time.sleep(1.2)
    return True, d, ""


def _kpi_run_single_target(
    d,
    *,
    t: str,
    partner: str,
    d_from: date,
    d_to: date,
    base_pct: int,
    emit_prog,
    emit_log,
) -> tuple[str, str | None]:
    """Chạy xuất Excel cho 1 target KPI (`tk` | `bt` | `cll30n`). Trả về `(status, path_or_err)`."""
    if t == "tk":
        emit_prog("tk", base_pct, "Đang đổ Data Triển Khai (TK) từ Inside...")
        emit_log("── [1/TK] Mở tab TRIỂN KHAI → Báo cáo đúng hẹn - đúng hạn (theo Block) ──")
        if not _kpi_ensure_report_tab(d, "TRIỂN KHAI", partner, "tk", emit_log):
            return "error", "Không chuyển được sang tab TRIỂN KHAI."

        if not _kpi_set_dates(d, d_from, d_to):
            emit_log(f"⚠️ Chưa xác nhận được Từ ngày/Đến ngày TK ({d_from:%d/%m/%Y} - {d_to:%d/%m/%Y})", "warning")
        else:
            emit_log(f"[TK] Đã đặt ngày: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}")

        _kpi_select_dropdown(d, ["Xem theo"], "Hoàn tất phiếu thi công", prefer_below=False)
        ok_lbc, lbc_msg = _kpi_select_dropdown(
            d, ["Loại báo cáo", "Loại BC"], "Báo cáo đúng hẹn - đúng hạn", prefer_below=False
        )
        emit_log(f"[TK] Loại báo cáo: {lbc_msg}", "info" if ok_lbc else "warning")
        ok_bct, bct_msg = _kpi_select_dropdown(d, ["Báo cáo theo"], "Block", prefer_below=False)
        emit_log(f"[TK] Báo cáo theo: {bct_msg}", "info" if ok_bct else "warning")

        if not _kpi_click_view_report(d):
            return "error", "Không tìm thấy nút Xem Báo Cáo trên tab TRIỂN KHAI."

        return _kpi_export_current_report(
            d,
            target="tk",
            summary_group="",
            summary_leaf="Tổng",
            log_fn=emit_log,
        )

    if t == "bt":
        emit_prog("bt", base_pct, "Đang đổ Data Bảo Trì (BT) từ Inside...")
        emit_log("── [2/BT] Mở tab BẢO TRÌ → Báo cáo đúng hẹn - đúng hạn (theo Block) ──")
        if not _kpi_ensure_report_tab(d, "BẢO TRÌ", partner, "bt", emit_log):
            return "error", "Không chuyển được sang tab BẢO TRÌ."

        if not _kpi_set_dates(d, d_from, d_to):
            emit_log(f"⚠️ Chưa xác nhận được Từ/Đến ngày BT ({d_from:%d/%m/%Y} - {d_to:%d/%m/%Y})", "warning")
        else:
            emit_log(f"[BT] Đã đặt ngày: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}")

        _kpi_select_dropdown(d, ["Xem Theo TG", "Xem theo TG"], "Xem Theo TG Hoàn tất", prefer_below=False)
        ok_lbc, lbc_msg = _kpi_select_dropdown(
            d, ["Loại BC", "Loại báo cáo"], "Báo cáo đúng hẹn - đúng hạn", prefer_below=False
        )
        emit_log(f"[BT] Loại BC: {lbc_msg}", "info" if ok_lbc else "warning")
        ok_bct, bct_msg = _kpi_select_dropdown(d, ["Báo cáo theo"], "Block", prefer_below=False)
        emit_log(f"[BT] Báo cáo theo: {bct_msg}", "info" if ok_bct else "warning")

        if not _kpi_click_view_report(d):
            return "error", "Không tìm thấy nút Xem Báo Cáo trên tab BẢO TRÌ."

        return _kpi_export_current_report(
            d,
            target="bt",
            summary_group="",
            summary_leaf="Tổng SLg",
            log_fn=emit_log,
        )

    if t == "cll30n":
        emit_prog("cll30n", base_pct, "Đang đổ Data CLL30N (KHG >= 3 Checklist trong 30 ngày)...")
        emit_log("── [3/CLL30N] Tab BẢO TRÌ → KHG >= 3 Checklist trong 30 ngày (theo Nhân viên) ──")
        if not _kpi_ensure_report_tab(d, "BẢO TRÌ", partner, "cll30n", emit_log):
            return "error", "Không chuyển được sang tab BẢO TRÌ cho CLL30N."

        if not _kpi_set_dates(d, d_from, d_to):
            emit_log(f"⚠️ Chưa xác nhận được Từ/Đến ngày CLL30N ({d_from:%d/%m/%Y} - {d_to:%d/%m/%Y})", "warning")
        else:
            emit_log(f"[CLL30N] Đã đặt ngày: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}")

        _kpi_select_dropdown(d, ["Xem Theo TG", "Xem theo TG"], "Xem Theo TG Hoàn tất", prefer_below=False)
        ok_lbc, lbc_msg = _kpi_select_dropdown(
            d, ["Loại BC", "Loại báo cáo"], "KHG >= 3 Checklist trong 30 ngày", prefer_below=False
        )
        emit_log(f"[CLL30N] Loại BC: {lbc_msg}", "info" if ok_lbc else "warning")
        ok_bct, bct_msg = _kpi_select_dropdown(d, ["Báo cáo theo"], "Nhân viên", prefer_below=False)
        emit_log(f"[CLL30N] Báo cáo theo: {bct_msg}", "info" if ok_bct else "warning")

        if not _kpi_click_view_report(d):
            return "error", "Không tìm thấy nút Xem Báo Cáo cho CLL30N."

        return _kpi_export_current_report(
            d,
            target="cll30n",
            summary_group="Theo nguyên nhân đầu vào",
            summary_leaf="KH>=2CL",
            log_fn=emit_log,
        )

    return "error", f"Target KPI không hợp lệ: {t}"


def run_auto_import_kpi_reports(
    *,
    targets: list[str],
    partner: str,
    d_from: date,
    d_to: date,
    on_file,
    on_progress=None,
    on_log=None,
    account=None,
    password=None,
    use_otp=True,
    totp_secret=None,
) -> dict:
    """
    Kéo tự động các báo cáo KPI (`tk`, `bt`, `cll30n`) từ Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo
    (Đối tác = `partner`, mặc định `Phương Nam-01`).
    Có cơ chế tự khôi phục phiên Chrome riêng cho từng bảng: nếu ChromeDriver sập (VD: WinError 10061)
    hoặc lỗi điều hướng ở BT / CLL30N, tự đóng phiên chết, mở Chrome mới đăng nhập lại và chạy tiếp bảng đó.
    """
    global _running, _active_target, _cancel
    _running, _active_target, _cancel = True, "kpi_reports", False

    def _emit_log(msg: str, level: str = "info"):
        if callable(on_log):
            on_log(msg, level)
        else:
            _log(msg, level)

    def _emit_prog(phase: str, pct: int, msg: str):
        if callable(on_progress):
            on_progress(phase, pct, msg)

    out = {"ok": False, "cancelled": False, "error": "", "target_errors": [], "zero_targets": []}

    try:
        ok_sess, d, sess_err = _kpi_open_fresh_report_session(
            partner=partner,
            account=account,
            password=password,
            use_otp=use_otp,
            totp_secret=totp_secret,
            emit_prog=_emit_prog,
            emit_log=_emit_log,
            is_recovery=False,
        )
        if not ok_sess:
            out["error"] = sess_err
            return out

        total_steps = max(1, len(targets))
        for idx, t in enumerate(targets):
            _check_cancel()
            base_pct = 25 + int(idx * (65 / total_steps))
            st = "error"
            payload: str | None = ""

            for attempt in (1, 2):
                _check_cancel()
                need_reopen = (attempt > 1) or (not _kpi_is_driver_alive(d))
                if need_reopen:
                    _emit_log(
                        f"🔄 [{t.upper()}] Tự động khởi tạo lại phiên Chrome Inside mới (lần thử {attempt}/2)...",
                        "warning",
                    )
                    ok_rec, d, rec_err = _kpi_open_fresh_report_session(
                        partner=partner,
                        account=account,
                        password=password,
                        use_otp=use_otp,
                        totp_secret=totp_secret,
                        emit_prog=_emit_prog,
                        emit_log=_emit_log,
                        is_recovery=True,
                    )
                    if not ok_rec:
                        st, payload = "error", f"Khôi phục phiên Inside thất bại: {rec_err}"
                        continue

                try:
                    st, payload = _kpi_run_single_target(
                        d,
                        t=t,
                        partner=partner,
                        d_from=d_from,
                        d_to=d_to,
                        base_pct=base_pct,
                        emit_prog=_emit_prog,
                        emit_log=_emit_log,
                    )
                except _Cancelled:
                    raise
                except Exception as t_exc:
                    st, payload = "error", str(t_exc)
                    _emit_log(
                        f"⚠️ [{t.upper()}] Lỗi phiên trình duyệt ở lần thử {attempt}/2: {t_exc}",
                        "warning",
                    )

                if st in ("ok", "zero"):
                    break

                if attempt == 1:
                    _emit_log(
                        f"⚠️ [{t.upper()}] Chưa thành công ({payload}) → tự động mở lại Chrome sạch để thử lại...",
                        "warning",
                    )

            if st == "ok" and payload:
                on_file(t, payload)
            elif st == "zero":
                out["zero_targets"].append(t)
            else:
                err_final = f"{t.upper()}: {payload or 'Lỗi không xác định'}"
                _emit_log(f"❌ {err_final}", "error")
                out["target_errors"].append(err_final)

        out["ok"] = len(out["target_errors"]) == 0
        return out
    except _Cancelled:
        _emit_log("⛔ Đã dừng Auto Đổ Data KPI theo yêu cầu.", "warning")
        out["cancelled"] = True
        return out
    except Exception as exc:
        _emit_log(f"❌ Lỗi Auto Đổ Data KPI: {exc}", "error")
        out["error"] = str(exc)
        return out
    finally:
        _running = False
        _active_target = ""
        try:
            inside_fpt.close_inside_driver()
        except Exception:
            pass


def run_auto_import_realtime_progress(
    *,
    targets: list[str],
    partner: str,
    target_date: date,
    on_file,
    on_progress=None,
    on_log=None,
    account=None,
    password=None,
    use_otp=True,
    totp_secret=None,
) -> dict:
    """
    Kéo tự động báo cáo Tiến Độ RealTime (Triển Khai & Bảo Trì) cho 1 ngày cụ thể từ
    Inside New V5 → Hỗ trợ kỹ thuật → Báo Cáo:
      - tk: Tab TRIỂN KHAI → Loại báo cáo: "BC SL hoàn thành theo ngày/tháng" → click số xanh cột "Tổng" → Xuất Excel
      - bt: Tab BẢO TRÌ → Loại BC: "Số lượng phát sinh/hoàn thành theo ngày/tháng" → click số xanh cột "SLHT" → Xuất Excel
    """
    global _running, _active_target, _cancel
    _running, _active_target, _cancel = True, "realtime_progress", False

    def _emit_log(msg: str, level: str = "info"):
        if callable(on_log):
            on_log(msg, level)
        else:
            _log(msg, level)

    def _emit_prog(phase: str, pct: int, msg: str):
        if callable(on_progress):
            on_progress(phase, pct, msg)

    out = {"ok": False, "cancelled": False, "error": "", "target_errors": [], "zero_targets": []}

    try:
        _emit_prog("logging_in", 8, "Đang đăng nhập inside.fpt.net...")
        ok, msg = inside_fpt.login_inside_fpt(
            account=account, password=password, use_otp=use_otp, totp_secret=totp_secret
        )
        _emit_log(msg, "info" if ok else "error")
        if not ok:
            out["error"] = msg
            return out
        _check_cancel()

        d = inside_fpt._inside_driver
        _emit_prog("logging_in", 16, "Đang mở Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo...")
        ok_nav, msg_nav = inside_fpt.navigate_to_bao_cao()
        _emit_log(msg_nav, "info" if ok_nav else "error")
        if not ok_nav:
            _shot(d, "rt_navigate_bao_cao_fail.png")
            out["error"] = msg_nav
            return out
        _check_cancel()

        _emit_prog("logging_in", 22, f"Đang chọn Đối tác: {partner}...")
        ok_dt, dt_msg = _kpi_select_dropdown(
            d, ["Đối tác", "Doi tac"], partner, prefer_below=True, max_top=220, timeout=20
        )
        _emit_log(f"{'✅' if ok_dt else '⚠️'} Đối tác: {dt_msg}", "info" if ok_dt else "warning")
        time.sleep(1.0)

        total_steps = max(1, len(targets))
        for idx, t in enumerate(targets):
            _check_cancel()
            base_pct = 26 + int(idx * (64 / total_steps))
            if t == "tk":
                _emit_prog("tk", base_pct, f"Đang đổ Triển Khai ({target_date:%d/%m/%Y})...")
                _emit_log("── [1/TK RealTime] Tab TRIỂN KHAI → BC SL hoàn thành theo ngày/tháng ──")
                if not _kpi_ensure_report_tab(d, "TRIỂN KHAI", partner, "rt_tk", _emit_log):
                    err = "Không chuyển được sang tab TRIỂN KHAI."
                    _emit_log(f"❌ {err}", "error")
                    out["target_errors"].append(f"TK: {err}")
                    continue

                if not _kpi_set_dates(d, target_date, target_date):
                    _emit_log(f"⚠️ Chưa xác nhận được ngày TK ({target_date:%d/%m/%Y})", "warning")
                else:
                    _emit_log(f"[TK] Đã đặt ngày: {target_date:%d/%m/%Y} → {target_date:%d/%m/%Y}")

                _kpi_select_dropdown(d, ["Xem theo"], "Hoàn tất phiếu thi công", prefer_below=False)
                ok_lbc, lbc_msg = _kpi_select_dropdown(
                    d, ["Loại báo cáo", "Loại BC"], "BC SL hoàn thành theo ngày/tháng", prefer_below=False
                )
                _emit_log(f"[TK] Loại báo cáo: {lbc_msg}", "info" if ok_lbc else "warning")
                _kpi_select_dropdown(d, ["Báo cáo theo"], "Block", prefer_below=False)

                if not _kpi_click_view_report(d):
                    err = "Không tìm thấy nút Xem Báo Cáo trên tab TRIỂN KHAI."
                    _emit_log(f"❌ {err}", "error")
                    out["target_errors"].append(f"TK: {err}")
                    continue

                st, payload = _kpi_export_current_report(
                    d,
                    target="rt_tk",
                    summary_group="",
                    summary_leaf="Tổng",
                    log_fn=_emit_log,
                )
                if st == "ok" and payload:
                    on_file("tk", payload)
                elif st == "zero":
                    out["zero_targets"].append("tk")
                elif st == "error":
                    out["target_errors"].append(f"TK: {payload}")

            elif t == "bt":
                _emit_prog("bt", base_pct, f"Đang đổ Bảo Trì ({target_date:%d/%m/%Y})...")
                _emit_log("── [2/BT RealTime] Tab BẢO TRÌ → Số lượng phát sinh/hoàn thành theo ngày/tháng ──")
                if not _kpi_ensure_report_tab(d, "BẢO TRÌ", partner, "rt_bt", _emit_log):
                    err = "Không chuyển được sang tab BẢO TRÌ."
                    _emit_log(f"❌ {err}", "error")
                    out["target_errors"].append(f"BT: {err}")
                    continue

                if not _kpi_set_dates(d, target_date, target_date):
                    _emit_log(f"⚠️ Chưa xác nhận được ngày BT ({target_date:%d/%m/%Y})", "warning")
                else:
                    _emit_log(f"[BT] Đã đặt ngày: {target_date:%d/%m/%Y} → {target_date:%d/%m/%Y}")

                _kpi_select_dropdown(d, ["Xem Theo TG", "Xem theo TG"], "Xem Theo TG Hoàn tất", prefer_below=False)
                ok_lbc, lbc_msg = _kpi_select_dropdown(
                    d, ["Loại BC", "Loại báo cáo"], "Số lượng phát sinh/hoàn thành theo ngày/tháng", prefer_below=False
                )
                _emit_log(f"[BT] Loại BC: {lbc_msg}", "info" if ok_lbc else "warning")

                if not _kpi_click_view_report(d):
                    err = "Không tìm thấy nút Xem Báo Cáo trên tab BẢO TRÌ."
                    _emit_log(f"❌ {err}", "error")
                    out["target_errors"].append(f"BT: {err}")
                    continue

                st, payload = _kpi_export_current_report(
                    d,
                    target="rt_bt",
                    summary_group="",
                    summary_leaf="SLHT",
                    log_fn=_emit_log,
                )
                if st == "ok" and payload:
                    on_file("bt", payload)
                elif st == "zero":
                    out["zero_targets"].append("bt")
                elif st == "error":
                    out["target_errors"].append(f"BT: {payload}")

        out["ok"] = len(out["target_errors"]) == 0
        return out
    except _Cancelled:
        _emit_log("⛔ Đã dừng Đổ Data Tiến Độ RealTime theo yêu cầu.", "warning")
        out["cancelled"] = True
        return out
    except Exception as exc:
        _emit_log(f"❌ Lỗi Đổ Data Tiến Độ RealTime: {exc}", "error")
        out["error"] = str(exc)
        return out
    finally:
        _running = False
        _active_target = ""
        try:
            inside_fpt.close_inside_driver()
        except Exception:
            pass
