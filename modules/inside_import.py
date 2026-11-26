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
