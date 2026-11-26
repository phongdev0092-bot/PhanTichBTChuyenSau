"""
inside_fpt.py - Tự động đăng nhập FPT Inside & ghi chú kết quả phân tích Bảo Trì
Luồng:
  1. Đăng nhập login.fpt.net bằng account + password + TOTP (Google Authenticator)
  2. Điều hướng: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab Bảo Trì
  3. Với mỗi HĐ có cảnh báo/cần xử lý:
     - Nhập số HĐ → Bấm Xem CL
     - Chuyển sang tab mới → Ghi chú → dấu + → Nhập nội dung → Cập nhật
"""
import logging
import time
import re
import os
import sys
import json
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import config

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.chrome.service import Service
from selenium.common.exceptions import (
    TimeoutException, NoSuchElementException, WebDriverException
)
from webdriver_manager.chrome import ChromeDriverManager

log = logging.getLogger("inside_fpt")

# ── Singleton driver cho session Inside FPT ──────────────────────────────────
_inside_driver = None
_inside_logged_in = False

# ── Global job state cho Auto Note ───────────────────────────────────────────
_auto_note_running   = False
_auto_note_status    = "idle"   # idle | logging_in | running | done | error | cancelled
_auto_note_cancel    = False
_auto_note_progress  = 0
_auto_note_total     = 0
_auto_note_log       = []       # list of {time, level, msg}
_auto_note_results   = []       # list of {so_hd, status, msg}
_auto_note_percent   = 0
_auto_note_current   = ""


def _log(msg: str, level: str = "info"):
    """Ghi log vào bộ nhớ để stream lên giao diện + console."""
    ts = time.strftime("%H:%M:%S")
    _auto_note_log.append({"time": ts, "level": level, "msg": msg})
    if level == "error":
        log.error(msg)
    elif level == "warning":
        log.warning(msg)
    else:
        log.info(msg)


# ─────────────────────────────────────────────────────────────────────────────
#  TOTP - Tự động generate mã OTP từ secret key
# ─────────────────────────────────────────────────────────────────────────────
def get_totp_code(secret: str) -> str | None:
    """Generate mã OTP hiện tại từ TOTP secret key (Base32)."""
    if not secret:
        return None
    try:
        import pyotp
        totp = pyotp.TOTP(secret.strip().upper())
        code = totp.now()
        log.info(f"TOTP generated: {code} (valid ~{30 - int(time.time()) % 30}s)")
        return code
    except Exception as e:
        log.error(f"Lỗi generate TOTP: {e}")
        return None


def decode_qr_secret(image_path: str) -> str | None:
    """
    Giải mã QR code Google Authenticator từ ảnh để lấy secret key.
    Hỗ trợ định dạng: otpauth://totp/...?secret=XXXX&...
    """
    try:
        from PIL import Image
        from pyzbar.pyzbar import decode as pyzbar_decode

        img = Image.open(image_path)
        decoded_list = pyzbar_decode(img)
        for item in decoded_list:
            data = item.data.decode("utf-8", errors="ignore")
            log.info(f"QR decoded: {data[:80]}...")
            # Trích xuất secret từ otpauth URI
            match = re.search(r"[?&]secret=([A-Z2-7a-z]+)", data)
            if match:
                secret = match.group(1).upper()
                log.info(f"✅ Đã lấy được TOTP secret: {secret[:6]}****")
                return secret
        log.warning("QR code không chứa thông tin TOTP hợp lệ (otpauth://totp/...)")
        return None
    except ImportError:
        log.error("Thiếu thư viện pyzbar/Pillow - chạy: pip install pyzbar Pillow")
        return None
    except Exception as e:
        log.error(f"Lỗi giải mã QR: {e}")
        return None


def save_totp_secret(secret: str) -> bool:
    """Lưu TOTP secret vào config.py để dùng lần sau."""
    try:
        import config
        config.TOTP_SECRET = secret

        config_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.py")
        with open(config_path, "r", encoding="utf-8") as f:
            content = f.read()

        if "TOTP_SECRET" in content:
            content = re.sub(r"TOTP_SECRET\s*=\s*['\"].*?['\"]", f"TOTP_SECRET = '{secret}'", content)
        else:
            content += f"\nTOTP_SECRET = '{secret}'\n"

        with open(config_path, "w", encoding="utf-8") as f:
            f.write(content)

        log.info("✅ Đã lưu TOTP secret vào config.py")
        return True
    except Exception as e:
        log.error(f"Lỗi lưu TOTP secret: {e}")
        return False


# ─────────────────────────────────────────────────────────────────────────────
#  SELENIUM DRIVER (Dùng riêng cho Inside FPT, không dùng chung với management)
# ─────────────────────────────────────────────────────────────────────────────
def _get_inside_driver(headless: bool = True):
    global _inside_driver
    if _inside_driver is not None:
        try:
            _ = _inside_driver.title
            return _inside_driver
        except Exception:
            _inside_driver = None

    _log("Khởi động Chrome driver cho Inside FPT...")
    options = webdriver.ChromeOptions()
    if headless:
        options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--disable-gpu")
    options.add_argument("--window-size=1920,1080")
    options.add_argument("--lang=vi")
    options.add_argument("--disable-blink-features=AutomationControlled")
    options.add_experimental_option("excludeSwitches", ["enable-logging", "enable-automation"])
    options.add_experimental_option("useAutomationExtension", False)

    # Chrome bản mới (HTTPS-First / "Luôn dùng kết nối bảo mật") chặn trang http://
    # → inside.fpt.net & login.fpt.net hiện trang trắng. Tắt cơ chế này cho driver Inside.
    options.add_argument(
        "--disable-features=HttpsUpgrades,HttpsFirstModeV2,HttpsFirstBalancedModeAutoEnable,"
        "HttpsFirstModeV2ForEngagedSites,HttpsFirstModeIncognito,HttpsFirstModeForTypicallySecureUsers,"
        "BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks"
    )
    options.add_argument("--allow-running-insecure-content")
    options.add_argument("--unsafely-treat-insecure-origin-as-secure=http://inside.fpt.net,http://login.fpt.net")

    # Tải file thẳng vào downloads/inside_import, không hiện hộp thoại chọn nơi lưu
    _dl_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "downloads", "inside_import")
    os.makedirs(_dl_dir, exist_ok=True)
    options.add_experimental_option("prefs", {
        "https_only_mode_enabled": False,
        "https_first_balanced_mode_enabled": False,
        "download.default_directory": _dl_dir,
        "download.prompt_for_download": False,
        "download.directory_upgrade": True,
        "safebrowsing.enabled": True,
        "profile.default_content_setting_values.automatic_downloads": 1,
    })

    for chrome_path in ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]:
        if os.path.exists(chrome_path):
            options.binary_location = chrome_path
            break

    try:
        service = Service(ChromeDriverManager().install())
        _inside_driver = webdriver.Chrome(service=service, options=options)
    except Exception as e:
        _log(f"ChromeDriverManager thất bại ({e}), thử fallback...", "warning")
        _inside_driver = webdriver.Chrome(options=options)

    _inside_driver.set_page_load_timeout(45)
    _inside_driver.execute_cdp_cmd("Page.addScriptToEvaluateOnNewDocument", {
        "source": "Object.defineProperty(navigator,'webdriver',{get:()=>undefined})"
    })
    return _inside_driver


def close_inside_driver():
    global _inside_driver, _inside_logged_in
    if _inside_driver:
        try:
            _inside_driver.quit()
        except Exception:
            pass
        _inside_driver = None
    _inside_logged_in = False


def _is_driver_alive(d, timeout: float = 5.0) -> bool:
    """
    Kiểm tra driver còn phản hồi không trong vòng `timeout` giây.
    Trả về True nếu OK, False nếu treo/chết.
    """
    import threading
    result = [False]

    def _probe():
        try:
            _ = d.title
            result[0] = True
        except Exception:
            result[0] = False

    t = threading.Thread(target=_probe, daemon=True)
    t.start()
    t.join(timeout)
    return result[0]


def _reset_and_relogin(
    account: str = None,
    password: str = None,
    use_otp: bool = True,
    totp_secret: str = None,
) -> tuple[bool, str]:
    """
    Reset hoàn toàn trình duyệt (đóng driver cũ) rồi đăng nhập lại FPT Inside.
    Dùng khi phát hiện driver đang bị treo hoặc session đã đăng nhập sẵn cần làm mới.
    """
    global _inside_driver, _inside_logged_in

    _log("🔄 Reset trình duyệt: đóng driver cũ và khởi động lại...")
    close_inside_driver()          # đóng driver cũ hoàn toàn
    time.sleep(1)                  # chờ OS giải phóng tiến trình Chrome

    _log("🔄 Đăng nhập lại FPT Inside sau khi reset...")
    return login_inside_fpt(
        account=account,
        password=password,
        use_otp=use_otp,
        totp_secret=totp_secret,
    )


def _safe_click(driver, element, use_js=False):
    """Click an element safely with fallback to JS click."""
    try:
        if use_js:
            driver.execute_script("arguments[0].scrollIntoView({block:'center'}); arguments[0].click();", element)
        else:
            element.click()
        return True
    except Exception:
        try:
            driver.execute_script("arguments[0].click();", element)
            return True
        except Exception:
            return False


def _wait_for(driver, by, value, timeout=15, condition="clickable"):
    wait = WebDriverWait(driver, timeout)
    try:
        if condition == "clickable":
            return wait.until(EC.element_to_be_clickable((by, value)))
        elif condition == "visible":
            return wait.until(EC.visibility_of_element_located((by, value)))
        else:
            return wait.until(EC.presence_of_element_located((by, value)))
    except TimeoutException:
        return None


# ─────────────────────────────────────────────────────────────────────────────
# ─────────────────────────────────────────────────────────────────────────────
#  ĐĂNG NHẬP FPT INSIDE
# ─────────────────────────────────────────────────────────────────────────────
_IAM_BTN_XPATH = (
    "//button[contains(normalize-space(.), 'ĐĂNG NHẬP VỚI IAM') or contains(normalize-space(.), 'Đăng nhập với IAM')] | "
    "//a[(contains(normalize-space(.), 'ĐĂNG NHẬP VỚI IAM') or contains(normalize-space(.), 'Đăng nhập với IAM')) and not(contains(@href, '.docx'))] | "
    "//input[(@type='button' or @type='submit') and (contains(@value, 'ĐĂNG NHẬP VỚI IAM') or contains(@value, 'IAM'))]"
)


def _should_use_iam_login(d) -> bool:
    """Kiểm tra trang hiện tại có yêu cầu đăng nhập qua IAM/AM hay không."""
    cur = (d.current_url or "").lower()
    if "iam.fpt." in cur or "login.microsoftonline.com" in cur:
        return True
    iam_btns = d.find_elements(By.XPATH, _IAM_BTN_XPATH)
    if any(b.is_displayed() for b in iam_btns):
        return True
    p_els = d.find_elements(By.ID, "fPassword")
    if p_els and p_els[0].get_attribute("disabled") is not None:
        return True
    return False


def _login_inside_via_iam_am(d, am_email: str, am_pwd: str) -> None:
    """Đăng nhập Inside bằng nút ĐĂNG NHẬP VỚI IAM + tài khoản AM (Azure AD / Microsoft)."""
    if "@" not in am_email:
        am_email = f"{am_email}@fpt.net"
    wait = WebDriverWait(d, 15)

    cur = (d.current_url or "").lower()
    if "login.fpt.net" in cur or "inside.fpt.net" in cur:
        iam_btns = [b for b in d.find_elements(By.XPATH, _IAM_BTN_XPATH) if b.is_displayed()]
        if iam_btns:
            _log("Đang bấm nút [ĐĂNG NHẬP VỚI IAM]...")
            try:
                iam_btns[0].click()
            except Exception:
                d.execute_script("arguments[0].click();", iam_btns[0])
            time.sleep(2.5)

    cur = (d.current_url or "").lower()
    if "iam.fpt." in cur:
        try:
            btn_az = WebDriverWait(d, 10).until(
                EC.element_to_be_clickable((
                    By.XPATH,
                    "//a[contains(., 'Azure AD')] | //button[contains(., 'Azure AD')] | //*[@id='zocial-azure-ad'] | //*[contains(text(), 'Azure AD')]",
                ))
            )
            _log("Đang chọn phương thức [Azure AD] trên IAM...")
            d.execute_script("arguments[0].click();", btn_az)
            time.sleep(2.5)
        except Exception:
            u_inps = [e for e in d.find_elements(By.XPATH, "//input[@id='username' or @name='username' or @type='email']") if e.is_displayed()]
            p_inps = [e for e in d.find_elements(By.XPATH, "//input[@type='password']") if e.is_displayed()]
            if u_inps and p_inps:
                _log("Đang điền tài khoản AM trên trang IAM...")
                u_inps[0].send_keys(Keys.CONTROL, "a")
                u_inps[0].send_keys(am_email)
                p_inps[0].send_keys(Keys.CONTROL, "a")
                p_inps[0].send_keys(am_pwd)
                sub = d.find_elements(By.XPATH, "//input[@type='submit'] | //button[@type='submit']")
                if sub:
                    d.execute_script("arguments[0].click();", sub[0])
                time.sleep(2.5)

    try:
        WebDriverWait(d, 15).until(
            lambda drv: "login.microsoftonline.com" in (drv.current_url or "").lower()
            or ("inside.fpt.net" in (drv.current_url or "").lower() and "login.fpt.net" not in (drv.current_url or "").lower())
        )
    except Exception:
        pass

    cur = (d.current_url or "").lower()
    if "login.microsoftonline.com" in cur:
        base_user = am_email.split("@")[0].lower()
        picker = d.find_elements(
            By.XPATH,
            f"//div[contains(@data-test-id, '{am_email}') or contains(translate(text(), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), '{base_user}') or contains(translate(text(), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), '{am_email.lower()}') or contains(@data-username, '{am_email}')]",
        )
        displayed_pickers = [p for p in picker if p.is_displayed()]
        if displayed_pickers:
            _log(f"Chọn tài khoản AM đã lưu: {am_email}")
            try:
                displayed_pickers[0].click()
            except Exception:
                d.execute_script("arguments[0].click();", displayed_pickers[0])
            time.sleep(2.0)
        else:
            other_tiles = [e for e in d.find_elements(By.XPATH, "//*[@id='otherTile' or @data-test-id='otherTile']") if e.is_displayed()]
            if other_tiles:
                _log("Chọn 'Use another account' để nhập tài khoản AM khác...")
                try:
                    other_tiles[0].click()
                except Exception:
                    d.execute_script("arguments[0].click();", other_tiles[0])
                time.sleep(1.5)
            emails = [e for e in d.find_elements(By.XPATH, "//input[@type='email' or @name='loginfmt' or @id='i0116']") if e.is_displayed()]
            if emails:
                _log(f"Điền email tài khoản AM: {am_email}")
                emails[0].send_keys(Keys.CONTROL, "a")
                emails[0].send_keys(Keys.BACKSPACE)
                time.sleep(0.2)
                emails[0].send_keys(am_email)
                time.sleep(0.5)
                btn_next = wait.until(EC.element_to_be_clickable((
                    By.XPATH, "//input[@type='submit' or @id='idSIButton9' or @value='Next'] | //button[@type='submit' or @id='idSIButton9']"
                )))
                d.execute_script("arguments[0].click();", btn_next)
                time.sleep(2.5)

        pass_elem = None
        for _ in range(12):
            c_url = (d.current_url or "").lower()
            if "inside.fpt.net" in c_url and "login.fpt.net" not in c_url:
                break
            disp_pass = [p for p in d.find_elements(By.XPATH, "//input[@type='password' or @name='passwd' or @id='i0118']") if p.is_displayed()]
            if disp_pass:
                pass_elem = disp_pass[0]
                break
            btn_yes = d.find_elements(By.XPATH, "//input[@id='idSIButton9' or @value='Yes'] | //button[@id='idSIButton9' or contains(text(), 'Yes')]")
            if any(b.is_displayed() for b in btn_yes):
                break
            time.sleep(0.8)

        if pass_elem is not None:
            _log("Đang điền mật khẩu tài khoản AM...")
            pass_elem.send_keys(Keys.CONTROL, "a")
            pass_elem.send_keys(Keys.BACKSPACE)
            time.sleep(0.2)
            pass_elem.send_keys(am_pwd)
            time.sleep(0.5)
            btn_signin = wait.until(EC.element_to_be_clickable((
                By.XPATH, "//input[@type='submit' or @id='idSIButton9' or @value='Sign in'] | //button[@type='submit' or @id='idSIButton9']"
            )))
            d.execute_script("arguments[0].click();", btn_signin)
            time.sleep(2.5)

            err_boxes = d.find_elements(By.XPATH, "//*[@id='passwordError'] | //*[contains(@class, 'error') and (contains(text(), 'incorrect') or contains(text(), 'không đúng'))]")
            for eb in err_boxes:
                if eb.is_displayed() and eb.text.strip():
                    raise RuntimeError(f"Sai mật khẩu hoặc tài khoản Microsoft AM: {eb.text.strip()}")

        try:
            btn_yes = WebDriverWait(d, 8).until(EC.element_to_be_clickable((
                By.XPATH, "//input[@id='idSIButton9' or @value='Yes'] | //button[@id='idSIButton9' or contains(text(), 'Yes')]"
            )))
            _log("Nhấn [YES] duy trì trạng thái đăng nhập...")
            d.execute_script("arguments[0].click();", btn_yes)
            time.sleep(2.5)
        except Exception:
            pass

    _log("Đang chờ chuyển hướng vào inside.fpt.net (tối đa 45s)...")
    WebDriverWait(d, 45).until(
        lambda drv: "inside.fpt.net" in (drv.current_url or "").lower()
        and "login.fpt.net" not in (drv.current_url or "").lower()
        and "iam.fpt." not in (drv.current_url or "").lower()
        and "login.microsoftonline.com" not in (drv.current_url or "").lower()
    )


def login_inside_fpt(account: str = None, password: str = None, use_otp: bool = True, totp_secret: str = None) -> tuple[bool, str]:
    """
    Đăng nhập vào FPT Inside qua login.fpt.net.
    Luồng:
      - Nếu use_otp=True: tích cbOTP → nhập tài khoản → nhập mật khẩu → nhập OTP → bấm #btnLogin
      - Nếu use_otp=False: bỏ tích cbOTP (nếu được tích) → nhập tài khoản → nhập mật khẩu → bấm #btnLogin
    """
    global _inside_logged_in

    from modules import account_manager
    active = account_manager.get_active_account()
    active_email = (active.get("email") or "").strip()
    active_email_pwd = (active.get("email_password") or "").strip()

    am_email = active_email or (account if account and "@" in account else "") or getattr(config, "EMAIL", "")
    am_pwd = active_email_pwd or password or getattr(config, "EMAIL_PASSWORD", "")
    inside_url = getattr(config, "INSIDE_FPT_URL", "http://inside.fpt.net")
    login_url  = getattr(config, "INSIDE_FPT_LOGIN_URL", inside_url)

    d = _get_inside_driver(headless=True)

    # ── 1. Mở trang đăng nhập (qua http://inside.fpt.net) ─────────────────
    _log(f"Mở trang FPT Inside: {login_url}")
    try:
        d.get(login_url)
        # Chờ redirect sang login.fpt.net / iam.fpt hoặc vào thẳng default.asp nếu còn phiên
        for _ in range(10):
            time.sleep(0.8)
            cur = (d.current_url or "").lower()
            if "login.fpt.net" in cur or "iam.fpt." in cur or "default.asp" in cur:
                break
        if "default.asp" in (d.current_url or "").lower():
            _inside_logged_in = True
            _log(f"✅ Đã ở sẵn trang FPT Inside! (URL: {d.current_url})")
            return True, f"✅ Đã đăng nhập FPT Inside thành công! (URL: {d.current_url})"
        if "login.fpt.net" not in (d.current_url or "").lower() and "iam.fpt." not in (d.current_url or "").lower():
            d.get("http://login.fpt.net/?urlreturn=inside.fpt.net")
            time.sleep(2)
    except Exception as e:
        return False, f"❌ Không mở được trang đăng nhập: {e}"

    # ── 2. Đăng nhập FPT Inside duy nhất bằng IAM / AM ────────────────────
    try:
        _login_inside_via_iam_am(d, am_email, am_pwd)
        current_url = d.current_url or ""
        if "inside.fpt.net" in current_url.lower() and "default.asp" not in current_url.lower():
            d.get(inside_url)
            time.sleep(2)
        current_url = d.current_url or ""
        is_valid_inside = (
            "login.fpt.net" not in current_url.lower()
            and "iam.fpt." not in current_url.lower()
            and "functions/login.asp" not in current_url.lower()
            and ("default.asp" in current_url.lower() or "inside.fpt.net" in current_url.lower())
        )
        if is_valid_inside:
            _inside_logged_in = True
            _log(f"✅ Đã đăng nhập FPT Inside qua IAM/AM thành công! (URL: {current_url})")
            return True, f"✅ Đã đăng nhập FPT Inside qua IAM/AM thành công! (URL: {current_url})"
        try:
            os.makedirs(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "debug_shots"), exist_ok=True)
            d.save_screenshot(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "debug_shots", "inside_login_fail.png"))
        except Exception:
            pass
        return False, f"❌ Đăng nhập IAM/AM thất bại. Vẫn ở trang: {d.title} (URL: {current_url})"
    except Exception as e:
        return False, f"❌ Đăng nhập Inside qua IAM/AM thất bại: {e}"


# ─────────────────────────────────────────────────────────────────────────────
#  ĐIỀU HƯỚNG ĐẾN TRANG BẢO TRÌ
# ─────────────────────────────────────────────────────────────────────────────
def _switch_to_menu_frame(d, timeout: float = 15.0) -> bool:
    """Chuyển an toàn vào Frame Menu (Left.Asp hoặc frame 0) có cơ chế chờ/retry."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            d.switch_to.default_content()
            frames = d.find_elements(By.CSS_SELECTOR, "frame, iframe")
            for fr in frames:
                try:
                    src = (fr.get_attribute("src") or "").lower()
                    name = (fr.get_attribute("name") or "").lower()
                    if "left" in src or "left" in name or "menu" in name:
                        d.switch_to.frame(fr)
                        return True
                except Exception:
                    continue
            if len(frames) > 0:
                d.switch_to.frame(0)
                return True
        except Exception:
            pass
        time.sleep(1.0)
    return False


def _switch_to_content_frame(d, timeout: float = 20.0) -> bool:
    """Chuyển an toàn vào Frame Nội dung (Content.asp hoặc frame 1) có cơ chế chờ/retry."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            d.switch_to.default_content()
            frames = d.find_elements(By.CSS_SELECTOR, "frame, iframe")
            for fr in frames:
                try:
                    src = (fr.get_attribute("src") or "").lower()
                    name = (fr.get_attribute("name") or "").lower()
                    if "content" in src or "content" in name or "main" in name:
                        d.switch_to.frame(fr)
                        return True
                except Exception:
                    continue
            if len(frames) > 1:
                d.switch_to.frame(1)
                return True
        except Exception:
            pass
        time.sleep(1.0)
    return False


def _switch_to_maintenance_frame(d, timeout: float = 15.0) -> bool:
    """Chuyển an toàn vào iframe Bảo trì (#frameMaintenance) nằm trong Content.asp."""
    if not _switch_to_content_frame(d, timeout=max(5.0, timeout / 2)):
        return False
    end = time.time() + max(5.0, timeout / 2)
    while time.time() < end:
        try:
            d.switch_to.frame("frameMaintenance")
            return True
        except Exception:
            try:
                iframes = d.find_elements(By.CSS_SELECTOR, "iframe#frameMaintenance, iframe[id*='Maintenance'], iframe[src*='Maintenance']")
                if iframes:
                    d.switch_to.frame(iframes[0])
                    return True
            except Exception:
                pass
        time.sleep(1.0)
    return False


# ─────────────────────────────────────────────────────────────────────────────
#  ĐIỀU HƯỚNG ĐẾN TRANG BẢO TRÌ
# ─────────────────────────────────────────────────────────────────────────────
def _navigate_to_thong_tin_chung(d) -> None:
    """Mở menu bên trái: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung."""
    try:
        cur_url = (d.current_url or "").lower()
        if "default.asp" not in cur_url:
            inside_url = getattr(config, "INSIDE_FPT_URL", "http://inside.fpt.net")
            d.get(inside_url)
            time.sleep(2)
    except Exception:
        pass

    # Bước 1: Chuyển sang Frame 0 (Left.Asp) với cơ chế chờ
    if not _switch_to_menu_frame(d, timeout=20):
        _log("⚠️ Không tìm thấy Frame Menu (Left.Asp), thử tiếp tục...", "warning")

    # Bước 2: Bấm menu 'Inside New V5'
    _log("Mở menu 'Inside New V5'...")
    try:
        for a in d.find_elements(By.TAG_NAME, "a"):
            if "Inside New V5" in a.text:
                d.execute_script("arguments[0].click();", a)
                break
    except Exception as e:
        _log(f"Lỗi bấm menu 'Inside New V5': {e}", "warning")
    time.sleep(1)

    # Bước 3: Bấm menu con 'Hỗ trợ kỹ thuật'
    _log("Mở menu 'Hỗ trợ kỹ thuật'...")
    try:
        for a in d.find_elements(By.TAG_NAME, "a"):
            if a.is_displayed() and "Hỗ trợ kỹ thuật" in a.text:
                d.execute_script("arguments[0].click();", a)
                break
    except Exception as e:
        _log(f"Lỗi bấm menu 'Hỗ trợ kỹ thuật': {e}", "warning")
    time.sleep(1)

    # Bước 4: Bấm 'Thông tin chung'
    _log("Bấm menu 'Thông tin chung'...")
    try:
        for a in d.find_elements(By.TAG_NAME, "a"):
            if a.is_displayed() and "Thông tin chung" in a.text:
                d.execute_script("arguments[0].click();", a)
                break
    except Exception as e:
        _log(f"Lỗi bấm menu 'Thông tin chung': {e}", "warning")
    time.sleep(3.5)


def navigate_to_bao_tri() -> tuple[bool, str]:
    """
    Điều hướng đến: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab Bảo Trì
    Inside default.asp dùng frameset:
      - Frame 0 (Left.Asp): Menu sidebar
      - Frame 1 (Content.asp): Nội dung chính chứa MudBlazor tabs
      - iframe#frameMaintenance: iframe Bảo trì chứa ô Nhập hợp đồng và nút Xem CL
    """
    d = _inside_driver
    if not d:
        return False, "❌ Driver chưa được khởi động"

    _log("Điều hướng đến trang Bảo Trì Inside...")
    _navigate_to_thong_tin_chung(d)

    # ── Bước 5 & 6: Chuyển sang Frame 1 (Content.asp) và chờ bấm tab 'BẢO TRÌ' ─
    _log("Chuyển sang frame nội dung chính (Content.asp) và bấm tab 'BẢO TRÌ'...")
    tab_clicked = False
    end_tab = time.time() + 25
    while time.time() < end_tab and not tab_clicked:
        if not _switch_to_content_frame(d, timeout=5):
            time.sleep(1)
            continue
        try:
            tabs = d.find_elements(By.XPATH, '//*[@class and contains(@class,"mud-tab") and not(contains(@class,"mud-tabs"))]')
            for t in tabs:
                if "bảo trì" in (t.text or "").lower():
                    _safe_click(d, t)
                    tab_clicked = True
                    break
            if not tab_clicked:
                for el in d.find_elements(By.XPATH, '//*[text()="BẢO TRÌ" or text()="Bảo Trì"]'):
                    if el.is_displayed():
                        _safe_click(d, el)
                        tab_clicked = True
                        break
        except Exception as e:
            _log(f"Lỗi bấm tab Bảo Trì: {e}", "warning")
        if not tab_clicked:
            time.sleep(1.0)

    time.sleep(3)

    # ── Bước 7: Chuyển vào iframe frameMaintenance ────────────────────────
    if _switch_to_maintenance_frame(d, timeout=20):
        _log("✅ Đã vào tab BẢO TRÌ (sẵn sàng thao tác hợp đồng)!")
        return True, "✅ Đã điều hướng đến trang Bảo Trì"
    else:
        _log("⚠️ Chưa switch được vào frameMaintenance", "warning")
        return False, "❌ Không vào được khung Bảo Trì (frameMaintenance)"


def navigate_to_trien_khai() -> tuple[bool, str]:
    """
    Điều hướng đến: Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → tab TRIỂN KHAI.
    """
    d = _inside_driver
    if not d:
        return False, "❌ Driver chưa được khởi động"

    _log("Điều hướng đến trang Triển Khai Inside...")
    _navigate_to_thong_tin_chung(d)

    _log("Chuyển sang frame nội dung chính (Content.asp) và chọn tab 'TRIỂN KHAI'...")
    tab_clicked = False
    end_tab = time.time() + 25
    while time.time() < end_tab and not tab_clicked:
        if not _switch_to_content_frame(d, timeout=5):
            time.sleep(1)
            continue
        try:
            tabs = d.find_elements(By.XPATH, '//*[@class and contains(@class,"mud-tab") and not(contains(@class,"mud-tabs"))]')
            for t in tabs:
                if "triển khai" in (t.text or "").lower():
                    _safe_click(d, t)
                    tab_clicked = True
                    break
            if not tab_clicked:
                for el in d.find_elements(By.XPATH, '//*[text()="TRIỂN KHAI" or text()="Triển Khai"]'):
                    if el.is_displayed():
                        _safe_click(d, el)
                        tab_clicked = True
                        break
        except Exception as e:
            _log(f"Lỗi bấm tab Triển Khai: {e}", "warning")
        if not tab_clicked:
            time.sleep(1.0)

    time.sleep(2.5)
    if tab_clicked:
        _log("✅ Đã vào tab TRIỂN KHAI!")
        return True, "✅ Đã điều hướng đến trang Triển Khai"
    return False, "❌ Không tìm thấy tab TRIỂN KHAI trong Thông tin chung"


def navigate_to_bao_cao() -> tuple[bool, str]:
    """
    Điều hướng đến: Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo (cùng nhánh dưới Thông tin chung).
    Dùng cho Auto Đổ Data KPIs Tổng Quan (tk, bt, cll30n).
    """
    d = _inside_driver
    if not d:
        return False, "❌ Driver chưa được khởi động"

    _log("Điều hướng đến trang Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo...")
    try:
        cur_url = (d.current_url or "").lower()
        if "default.asp" not in cur_url:
            inside_url = getattr(config, "INSIDE_FPT_URL", "http://inside.fpt.net")
            d.get(inside_url)
            time.sleep(2)
    except Exception:
        pass

    if not _switch_to_menu_frame(d, timeout=20):
        _log("⚠️ Không tìm thấy Frame Menu (Left.Asp), thử tiếp tục...", "warning")

    # Bước 1: Mở 'Inside New V5'
    try:
        for a in d.find_elements(By.TAG_NAME, "a"):
            if "Inside New V5" in (a.text or ""):
                d.execute_script("arguments[0].click();", a)
                break
    except Exception as e:
        _log(f"Lỗi bấm menu 'Inside New V5': {e}", "warning")
    time.sleep(1.0)

    # Bước 2: Mở 'Hỗ trợ kỹ thuật' (ngay dưới Inside New V5)
    try:
        d.execute_script("""
            var links = Array.prototype.slice.call(document.querySelectorAll('a'));
            var v5 = links.find(function(a){ return (a.textContent || '').indexOf('Inside New V5') >= 0; });
            var v5Top = v5 ? v5.getBoundingClientRect().top : -1;
            var cand = null;
            for (var i = 0; i < links.length; i++) {
                var a = links[i];
                var t = (a.textContent || '').trim();
                if (t.indexOf('Hỗ trợ kỹ thuật') >= 0 && a.offsetWidth > 0 && a.offsetHeight > 0) {
                    if (v5Top < 0 || a.getBoundingClientRect().top >= v5Top) {
                        cand = a;
                        break;
                    }
                }
            }
            if (!cand) {
                cand = links.find(function(a){ return a.offsetWidth > 0 && (a.textContent || '').indexOf('Hỗ trợ kỹ thuật') >= 0; });
            }
            if (cand) cand.click();
        """)
    except Exception as e:
        _log(f"Lỗi bấm menu 'Hỗ trợ kỹ thuật': {e}", "warning")
    time.sleep(1.2)

    # Bước 3: Bấm đúng 'Báo cáo' nằm ngay dưới 'Thông tin chung' (tránh bấm nhầm 'Báo cáo' ở nhánh gốc phía trên)
    clicked_bc = False
    end_bc = time.time() + 15
    while time.time() < end_bc and not clicked_bc:
        try:
            clicked_bc = bool(d.execute_script("""
                var links = Array.prototype.slice.call(document.querySelectorAll('a'));
                var norm = function(s){ return (s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); };
                var visLinks = links.filter(function(a){ return a.offsetWidth > 0 && a.offsetHeight > 0; });
                var ttc = visLinks.find(function(a){ return norm(a.textContent) === 'thông tin chung'; });
                var ttcTop = ttc ? ttc.getBoundingClientRect().top : -1;
                var bcLinks = visLinks.filter(function(a){
                    var t = norm(a.textContent);
                    return t === 'báo cáo' || t === 'bao cao';
                });
                var chosen = null;
                if (ttcTop >= 0) {
                    var below = bcLinks.filter(function(a){ return a.getBoundingClientRect().top >= ttcTop; });
                    below.sort(function(a, b){ return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
                    if (below.length > 0) chosen = below[0];
                }
                if (!chosen && bcLinks.length > 0) {
                    chosen = bcLinks[bcLinks.length - 1];
                }
                if (chosen) {
                    chosen.scrollIntoView({block: 'center'});
                    chosen.click();
                    return true;
                }
                return false;
            """))
        except Exception as e:
            _log(f"Thử bấm menu 'Báo cáo': {e}", "warning")
        if not clicked_bc:
            time.sleep(0.8)

    if not clicked_bc:
        return False, "❌ Không tìm thấy mục 'Báo cáo' dưới Inside New V5 → Hỗ trợ kỹ thuật"

    time.sleep(4.0)
    _switch_to_content_frame(d, timeout=15)
    _log("✅ Đã mở trang Inside New V5 → Hỗ trợ kỹ thuật → Báo cáo!")
    return True, "✅ Đã điều hướng đến trang Báo cáo Inside"


# ─────────────────────────────────────────────────────────────────────────────
#  GHI CHÚ VÀO HỢP ĐỒNG
# ─────────────────────────────────────────────────────────────────────────────
def _compact_tap_diem_for_note(t: str) -> str:
    """Rút gọn thông tin tập điểm để vừa vặn khung ghi chú FPT Inside (500 ký tự)."""
    if not t:
        return ""
    import re
    m_eval = re.match(r'^(.*?\))\s*\|\s*(.*)$', t)
    if m_eval:
        prefix_eval = m_eval.group(1).strip()
        rest = m_eval.group(2).strip()
    else:
        prefix_eval = ""
        rest = t

    rest = re.sub(r':\s*HĐ\s*[-+]?\d+\.?\d*dBm\s*/\s*TB\s*[-+]?\d+\.?\d*dBm', '', rest)
    rest = re.sub(r'\s*\([A-Z0-9_]{4,12}[^\)]*\)', '', rest)
    rest = re.sub(r'Tập điểm này có\s*', '', rest)
    rest = re.sub(r'\d+/\d+\s*Online,\s*0/\d+\s*Offline;?\s*', '', rest)
    rest = re.sub(r'HĐ Rx Power không đạt <=\s*-23\.5dBm', 'HĐ suy hao', rest)
    rest = re.sub(r'HĐ không đạt chuẩn -10 đến -23\.5dBm', 'HĐ suy hao', rest)
    rest = re.sub(r'Rx Power ngoài chuẩn', 'Rx ngoài chuẩn', rest)
    rest = re.sub(r'Tập điểm có HĐ Unknown\s*\(\d+\s*HĐ;[^)]*\)', 'TĐ có HĐ Unknown (đều Unknown)', rest)
    rest = re.sub(r'\(.*?\)', '', rest)
    rest = re.sub(r'\s+', ' ', rest).strip()

    if prefix_eval:
        if rest and rest not in ("Tập điểm bình thường", "Rx Power đạt chuẩn"):
            return f"{prefix_eval} | {rest}"
        return prefix_eval
    return rest


def _compact_client_for_note(client_str: str) -> str:
    """Rút gọn phân tích client wifi yếu để không làm tràn 500 ký tự."""
    if not client_str or client_str == "—":
        return "Bình thường"
    import re
    if "Không ghi nhận" in client_str:
        return "Bình thường"
    c = re.sub(r'(\d{2}/\d{2})/\d{4}', r'\1', client_str)
    c = re.sub(r'thiết bị kém', 'tbi', c)
    c = re.sub(r'thiết bị', 'tbi', c)
    match = re.search(r'\[(.*?)\]', c)
    if match:
        items = [x.strip() for x in match.group(1).split(',') if x.strip()]
        if len(items) > 3:
            short_items = items[:3]
            rem = len(items) - 3
            c = c[:match.start()] + f"[{', '.join(short_items)}, +{rem} tbi]"
    return c.strip()


def _compact_rot_mang_for_note(doi_chieu_rot: str, rot_title: str) -> str:
    """Rút gọn thông tin rớt kết nối."""
    if not doi_chieu_rot or doi_chieu_rot == "—":
        return f"{rot_title}: Đảm bảo (0 lần rớt)"
    import re
    clean_rot = re.sub(r'\(Trong 48h qua\s*', '(', doi_chieu_rot)
    clean_rot = re.sub(r'\(Trong 24H sau HT\s*', '(', clean_rot)
    clean_rot = re.sub(r'Không ghi nhận mất kết nối[^)]*', '0 lần rớt', clean_rot)
    clean_rot = re.sub(r'chỉ ra Mạng\s*1\s*Lần', '1 lần ra mạng', clean_rot, flags=re.IGNORECASE)
    clean_rot = re.sub(r'1 Lần', '1 lần', clean_rot)
    clean_rot = re.sub(r'KH đã Ra Mạng\s+(.+?)\s+tính từ thời gian tạo', r'Phiếu bảo trì đã tồn \1', clean_rot, flags=re.IGNORECASE)
    return f"{rot_title}: {clean_rot}".strip()


def _build_note_contents(result: dict) -> list[str]:
    """
    Tổng hợp nội dung ghi chú từ kết quả phân tích theo hướng tối ưu cô đọng:
    - Bỏ dòng [AUTO NOTE - MYBAE]
    - Rút gọn thông minh các mục Cần Xử Lý, Client, Rớt KN (chỉ note khi chưa đảm bảo), Suy Hao (chỉ note khi chưa đạt).
    - Đảm bảo độ dài vừa vặn 1 Note duy nhất (<= 450 ký tự).
    """
    import re
    canh_bao = (result.get("canh_bao") or "").strip()
    can_xu_ly = (result.get("can_xu_ly") or "").strip()
    tu_dong = (result.get("xu_ly_loi_tu_dong") or "").strip()

    doi_chieu_rot = (result.get("doi_chieu_rot_mang") or "").strip()
    rot_title = "🔄 KN SAU HT" if "24h" in doi_chieu_rot.lower() else "🔄 KN TRONG 48H"
    rot_str = _compact_rot_mang_for_note(doi_chieu_rot, rot_title)

    doi_chieu_tap = (result.get("doi_chieu_tap_diem") or "").strip()
    tap_str = f"🌐 SUY HAO: {_compact_tap_diem_for_note(doi_chieu_tap)}" if (doi_chieu_tap and doi_chieu_tap != "—") else ""
    suy_hao = (result.get("cong_suat_thu") or "").strip()
    rot_mang = (result.get("so_lan_rot") or "").strip()
    loai_modem = (result.get("loai_modem") or "").strip()

    info_parts = []
    if suy_hao and suy_hao != "—":
        info_parts.append(f"Rx: {suy_hao}dBm")
    if rot_mang and rot_mang != "—":
        info_parts.append(f"📉 Rớt: {rot_mang}")
    if loai_modem and loai_modem != "—":
        info_parts.append(f"📦 {loai_modem}")
    info_str = " | ".join(info_parts)

    # 1. KN: Ẩn nếu Đảm bảo (kết nối ổn định)
    is_rot_dam_bao = (
        not doi_chieu_rot
        or doi_chieu_rot == "—"
        or ("đảm bảo" in doi_chieu_rot.lower() and "chưa đảm bảo" not in doi_chieu_rot.lower())
    )

    # 2. Suy Hao: Chỉ hiển thị nếu Chưa đạt (không phải đảm bảo / đạt)
    tap_low = doi_chieu_tap.lower()
    is_suy_hao_chua_dat = (
        bool(doi_chieu_tap)
        and doi_chieu_tap != "—"
        and not tap_low.startswith("đạt")
        and any(kw in tap_low for kw in ["chưa đạt", "đứt cáp", "lỗi cáp", "không đạt"])
    )

    # 3. Client: Ẩn nếu Bình thường hoặc không có thiết bị kém
    phan_tich_client = (result.get("phan_tich_client") or "").strip()
    client_compact = _compact_client_for_note(phan_tich_client)
    is_client_kem = (
        bool(phan_tich_client)
        and phan_tich_client != "—"
        and bool(client_compact)
        and client_compact.strip().lower() != "bình thường"
        and "không ghi nhận" not in phan_tich_client.lower()
    )
    client_str = f"📱 TBI WF KÉM: {client_compact}" if is_client_kem else ""

    items = []
    # Mô hình mạng: Nếu có AP / Camera / Box thì thêm vào vị trí đầu tiên (1. Mô hình mạng: ...)
    mo_hinh = (result.get("mo_hinh_mang") or "").strip()
    has_sub_devices = any(kw in mo_hinh for kw in ["AP", "Camera", "Box"])
    if has_sub_devices:
        items.append(f"Mô hình mạng: {mo_hinh}")

    if canh_bao and canh_bao != "—":
        items.append(f"⚠️ CẢNH BÁO: {canh_bao}")
    if can_xu_ly and can_xu_ly != "—":
        cx_text = can_xu_ly
        if cx_text.startswith("Kiểm tra các thành phần sau: "):
            cx_text = cx_text[len("Kiểm tra các thành phần sau: "):]
        cx_text = re.sub(r'Xem bảng thiết bị đang kết nối', 'Xem bảng tbi kết nối', cx_text)
        cx_text = re.sub(r'Tư vấn lắp AP', 'Tư vấn AP', cx_text)
        items.append(f"🔧 CẦN XỬ LÝ: {cx_text}")
    if tu_dong and tu_dong != "—":
        items.append(f"🤖 TỰ ĐỘNG: {tu_dong}")

    if not is_rot_dam_bao and rot_str:
        items.append(rot_str)
    if is_suy_hao_chua_dat and tap_str:
        items.append(tap_str)
    if is_client_kem and client_str:
        items.append(client_str)
    if info_str:
        items.append(f"📶 THÔNG SỐ: {info_str}")

    single_lines = [f"{i + 1}. {it}" for i, it in enumerate(items)]
    single_note = "\n".join(single_lines)
    # Tối ưu: Đảm bảo độ dài luôn nằm trong ngưỡng an toàn <= 450 ký tự
    if len(single_note) <= 450:
        return [single_note]

    # Nếu trường hợp ngoại lệ vẫn > 450 ký tự:
    # Tách thành 2 phần rõ rệt, KHÔNG lặp lại Cảnh Báo hay Cần Xử Lý
    part1_raw = []
    if has_sub_devices:
        part1_raw.append(f"Mô hình mạng: {mo_hinh}")
    if canh_bao and canh_bao != "—":
        part1_raw.append(f"⚠️ CẢNH BÁO: {canh_bao}")
    if can_xu_ly and can_xu_ly != "—":
        part1_raw.append(f"🔧 CẦN XỬ LÝ: {cx_text}")
    if tu_dong and tu_dong != "—":
        part1_raw.append(f"🤖 TỰ ĐỘNG: {tu_dong}")
    if info_str:
        part1_raw.append(f"📶 THÔNG SỐ: {info_str}")

    part2_raw = []
    if not is_rot_dam_bao and rot_str:
        part2_raw.append(rot_str)
    if is_suy_hao_chua_dat and tap_str:
        part2_raw.append(tap_str)
    if is_client_kem and client_str:
        part2_raw.append(client_str)

    part1_lines = [f"{i + 1}. {it}" for i, it in enumerate(part1_raw)]
    start_num2 = len(part1_lines) + 1
    part2_lines = [f"{start_num2 + j}. {it}" for j, it in enumerate(part2_raw)]

    note_1 = "\n".join(part1_lines)[:480]
    note_2 = "\n".join(part2_lines)[:480]

    parts = [n for n in [note_1, note_2] if n.strip()]
    return parts if parts else [single_note]


def _build_note_content(result: dict) -> str:
    """Trả về chuỗi đại diện (cho preview hoặc kiểm tra)."""
    parts = _build_note_contents(result)
    return "\n\n".join(parts)


def add_note_to_contract(so_hd: str, note_input) -> tuple[bool, str]:
    """
    Tự động ghi chú vào hợp đồng so_hd trên FPT Inside theo PA 1.
    Hỗ trợ note_input là str (1 note) hoặc list (2 phần note do dài quá 450 ký tự).
    """
    d = _inside_driver
    if not d:
        return False, "❌ Driver chưa sẵn sàng"

    _log(f"  → Xử lý HĐ: {so_hd}")

    # Chuyển input thành list
    if isinstance(note_input, str):
        note_list = [note_input]
    else:
        note_list = list(note_input)

    # Đảm bảo context ở Frame 1 -> frameMaintenance
    _switch_to_maintenance_frame(d, timeout=15)

    original_handles = set(d.window_handles)
    new_handles = set()

    try:
        # ── Bước 1: Tìm ô nhập hợp đồng ─────────────────────────────────
        contract_input = None
        for xpath in [
            '//div[contains(text(),"Nhập hợp đồng") or contains(.,"Nhập hợp đồng")]/following::input[1]',
            '//button[contains(.,"Xem CL")]/preceding::input[1]',
            '//input[contains(@placeholder,"Nhập hợp đồng") or contains(@placeholder,"hợp đồng")]',
            '//input[contains(@class,"mud-input-root-margin-dense")]',
        ]:
            try:
                el = d.find_element(By.XPATH, xpath)
                if el.is_displayed():
                    contract_input = el
                    break
            except Exception:
                pass

        if not contract_input:
            return False, f"❌ HĐ {so_hd}: Không tìm thấy ô nhập hợp đồng"

        # Click để focus và xóa sạch bằng phím
        contract_input.click()
        contract_input.send_keys(Keys.CONTROL + "a")
        contract_input.send_keys(Keys.BACKSPACE)
        time.sleep(0.2)
        contract_input.send_keys(so_hd)
        contract_input.send_keys(Keys.TAB)
        d.execute_script("arguments[0].dispatchEvent(new Event('input',{bubbles:true}));", contract_input)
        d.execute_script("arguments[0].dispatchEvent(new Event('change',{bubbles:true}));", contract_input)
        time.sleep(0.5)

        # ── Bước 2: Bấm "Xem CL" ────────────────────────────────────────
        xem_cl_btn = None
        for xpath in [
            '//button[contains(.,"Xem CL") or contains(.,"Xem Cls") or contains(.,"XEM CL")]',
            '//a[contains(.,"Xem CL")]',
        ]:
            try:
                btn = d.find_element(By.XPATH, xpath)
                if btn.is_displayed() and btn.is_enabled():
                    xem_cl_btn = btn
                    break
            except Exception:
                pass

        if not xem_cl_btn:
            return False, f"❌ HĐ {so_hd}: Không tìm thấy nút Xem CL"

        d.execute_script("arguments[0].click();", xem_cl_btn)
        time.sleep(3)

        # Kiểm tra alert hệ thống (nếu có)
        try:
            alert = d.switch_to.alert
            alert_text = alert.text
            alert.accept()
            _log(f"  ⚠️ Thông báo hệ thống cho HĐ {so_hd}: {alert_text}", "warning")
        except Exception:
            pass

        # ── Bước 3: Chuyển sang tab mới phiếu bảo trì ───────────────────
        new_handles = set(d.window_handles) - original_handles
        if not new_handles:
            for _ in range(4):
                time.sleep(1)
                new_handles = set(d.window_handles) - original_handles
                if new_handles:
                    break

        if not new_handles:
            _log(f"  ⚠️ Không có tab mới xuất hiện cho HĐ {so_hd} (có thể không có phiếu bảo trì hoặc lỗi hợp đồng)", "warning")
            return False, f"⚠️ HĐ {so_hd}: Không mở được phiếu bảo trì"

        new_tab = list(new_handles)[0]
        d.switch_to.window(new_tab)
        _log(f"  → Đã mở phiếu bảo trì HĐ {so_hd}: {d.title}")
        time.sleep(2)

        # Chụp màn hình debug phiếu ban đầu
        try:
            os.makedirs(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "debug_shots"), exist_ok=True)
            shot_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "debug_shots", f"{so_hd}_inside_ticket.png")
            d.save_screenshot(shot_path)
        except Exception:
            pass

        # ── LẶP QUA TỪNG PHẦN NOTE (PA 1: TÁCH THÀNH NHIỀU PHẦN NẾU DÀI) ──
        for part_idx, content_to_note in enumerate(note_list):
            part_label = f" (Phần {part_idx+1}/{len(note_list)})" if len(note_list) > 1 else ""

            # Nếu là phần thứ 2 trở đi, đảm bảo bất kỳ dialog / overlay trước đó đã biến mất hoàn toàn
            if part_idx > 0:
                try:
                    WebDriverWait(d, 8).until(
                        EC.invisibility_of_element_located((By.XPATH, '//div[contains(@class,"mud-dialog-container")] | //div[contains(@class,"mud-overlay")]'))
                    )
                except Exception:
                    pass
                time.sleep(1.5)

            # ── Bước 4: Tìm biểu tượng Ghi chú ⊕ và mở popup ───────────────
            note_icon = None
            for xpath in [
                '//div[contains(.,"Ghi chú") and not(contains(.,"Division"))]//*[local-name()="svg"]',
                '//*[text()="Ghi chú" or contains(text(),"Ghi chú")]/following-sibling::*[local-name()="svg"]',
                '//*[text()="Ghi chú" or contains(text(),"Ghi chú")]/..//*[local-name()="svg"]',
                '//*[contains(@class,"note-left")]//*[local-name()="svg"]',
                '//*[contains(text(),"Ghi chú")]/following-sibling::button',
                '//*[contains(text(),"Ghi chú")]/..//button',
                '//*[local-name()="svg" and contains(@class,"mud-icon-size-medium") and @style="cursor:pointer"]',
            ]:
                try:
                    for ic in d.find_elements(By.XPATH, xpath):
                        if ic.is_displayed():
                            note_icon = ic
                            break
                    if note_icon:
                        break
                except Exception:
                    pass

            if not note_icon:
                _log(f"  ⚠️ Phiếu {so_hd}: Không tìm thấy biểu tượng ⊕ Ghi chú{part_label} (phiếu đã hoàn tất hoặc đóng)", "warning")
                d.close()
                d.switch_to.window(list(original_handles)[0])
                _switch_to_maintenance_frame(d)
                return False, f"⚠️ HĐ {so_hd}: Phiếu không có nút ghi chú"

            # Bấm dấu ⊕ và xác thực popup dialog phải thực sự mở ra (thử tối đa 3 lần)
            dialog = None
            for attempt in range(3):
                _log(f"  → Bấm dấu ⊕ Ghi chú cho HĐ {so_hd}{part_label} (lần {attempt+1})...")
                d.execute_script("""
                    let el = arguments[0];
                    let btn = el.closest('button') || el.closest('[role="button"]') || el.parentElement || el;
                    btn.scrollIntoView({block: 'center'});
                    btn.click();
                """, note_icon)
                try:
                    note_icon.click()
                except Exception:
                    pass

                # Chờ xem mud-dialog đã mở chưa
                try:
                    dialog = WebDriverWait(d, 3).until(
                        EC.visibility_of_element_located((By.XPATH, '//div[contains(@class,"mud-dialog")]'))
                    )
                    if dialog and dialog.is_displayed():
                        break
                except Exception:
                    dialog = None
                time.sleep(1)

            if not dialog:
                _log(f"  ❌ Không mở được khung popup Ghi chú cho HĐ {so_hd}{part_label}", "error")
                d.close()
                d.switch_to.window(list(original_handles)[0])
                _switch_to_maintenance_frame(d)
                return False, f"❌ HĐ {so_hd}: Không mở được popup Ghi chú"

            # ── Bước 5: Nhập nội dung ghi chú vào textarea STRICTLY trong popup ───
            try:
                textarea = WebDriverWait(dialog, 4).until(
                    EC.visibility_of_element_located((By.XPATH, './/textarea'))
                )
            except Exception:
                textarea = None

            if not textarea:
                _log(f"  ❌ Popup Ghi chú HĐ {so_hd} không có ô nhập liệu", "error")
                d.close()
                d.switch_to.window(list(original_handles)[0])
                _switch_to_maintenance_frame(d)
                return False, f"❌ HĐ {so_hd}: Popup thiếu ô nhập"

            _log(f"  → Nhập nội dung ghi chú vào khung{part_label}...")
            d.execute_script("arguments[0].scrollIntoView({block:'center'}); arguments[0].focus();", textarea)
            try:
                textarea.click()
            except Exception:
                d.execute_script("arguments[0].click();", textarea)
            time.sleep(0.2)
            textarea.send_keys(Keys.CONTROL + "a")
            textarea.send_keys(Keys.BACKSPACE)
            time.sleep(0.2)

            # Giới hạn tối đa 480 ký tự cho mỗi phần
            content_clean = content_to_note[:480].strip()
            textarea.send_keys(content_clean)
            d.execute_script("arguments[0].dispatchEvent(new Event('input', {bubbles: true}));", textarea)
            d.execute_script("arguments[0].dispatchEvent(new Event('change', {bubbles: true}));", textarea)
            time.sleep(0.5)

            # ── Bước 6: Bấm nút Cập nhật STRICTLY trong popup dialog ─────────
            try:
                update_btn = dialog.find_element(By.XPATH, './/button[contains(.,"Cập nhật")]')
            except Exception:
                update_btn = None

            if not update_btn:
                _log(f"  ❌ HĐ {so_hd}: Không tìm thấy nút Cập nhật trong popup{part_label}", "error")
                d.close()
                d.switch_to.window(list(original_handles)[0])
                _switch_to_maintenance_frame(d)
                return False, f"❌ HĐ {so_hd}: Không thấy nút Cập nhật trong popup"

            _log(f"  → Bấm Cập nhật ghi chú{part_label}...")
            d.execute_script("arguments[0].click();", update_btn)

            # Chờ dialog đóng hoàn toàn (lưu thành công)
            try:
                WebDriverWait(d, 8).until(
                    EC.invisibility_of_element_located((By.XPATH, '//div[contains(@class,"mud-dialog")]'))
                )
            except Exception:
                pass
            time.sleep(2.0)

        # Chụp màn hình xác nhận ghi chú thành công
        try:
            shot_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "debug_shots", f"{so_hd}_done_note.png")
            d.save_screenshot(shot_path)
        except Exception:
            pass

        note_count_str = f" ({len(note_list)} phần note)" if len(note_list) > 1 else ""
        _log(f"  ✅ Đã ghi chú thành công cho HĐ {so_hd}{note_count_str}")

        # Đóng tab phiếu bảo trì và quay về tab chính
        d.close()
        d.switch_to.window(list(original_handles)[0])
        _switch_to_maintenance_frame(d)
        time.sleep(1)

        return True, f"✅ Đã ghi chú thành công HĐ {so_hd}{note_count_str}"

    except Exception as e:
        _log(f"  ❌ Lỗi xử lý HĐ {so_hd}: {e}", "error")
        if new_handles:
            try:
                current_handles = set(d.window_handles)
                leaked = current_handles - original_handles
                for h in leaked:
                    d.switch_to.window(h)
                    d.close()
                d.switch_to.window(list(original_handles)[0])
                _switch_to_maintenance_frame(d)
            except Exception:
                pass
        return False, f"❌ Lỗi xử lý HĐ {so_hd}: {e}"




# ─────────────────────────────────────────────────────────────────────────────
#  JOB CHÍNH: RUN AUTO NOTE
# ─────────────────────────────────────────────────────────────────────────────
def run_auto_note(results_to_note: list[dict], account: str = None, password: str = None, use_otp: bool = True, totp_secret: str = None):
    """
    Job chính chạy nền: đăng nhập → điều hướng → ghi chú từng HĐ.
    results_to_note: list of result dict từ phân tích (phải có so_hd, canh_bao/can_xu_ly).
    """
    global _auto_note_running, _auto_note_status, _auto_note_cancel
    global _auto_note_progress, _auto_note_total, _auto_note_log
    global _auto_note_results, _auto_note_percent, _auto_note_current

    # Reset state
    _auto_note_running  = True
    _auto_note_status   = "logging_in"
    _auto_note_cancel   = False
    _auto_note_progress = 0
    _auto_note_total    = len(results_to_note)
    _auto_note_log      = []
    _auto_note_results  = []
    _auto_note_percent  = 0
    _auto_note_current  = ""

    try:
        # ── Đăng nhập ──────────────────────────────────────────────────────
        _log("═══════════════════════════════════════")
        _log(f"🚀 Bắt đầu Auto Note {len(results_to_note)} hợp đồng")
        _log("═══════════════════════════════════════")

        # ── Kiểm tra driver cũ: nếu treo hoặc đã đăng nhập sẵn → reset ───
        if _inside_driver is not None:
            if not _is_driver_alive(_inside_driver, timeout=5.0):
                _log("⚠️ Phát hiện trình duyệt cũ bị treo → tự động reset...", "warning")
                ok, msg = _reset_and_relogin(
                    account=account, password=password,
                    use_otp=use_otp, totp_secret=totp_secret,
                )
            else:
                # Driver sống nhưng đã có session → reset để đảm bảo sạch
                _log("⚠️ Phát hiện trình duyệt đang mở session cũ → reset để đăng nhập lại...", "warning")
                ok, msg = _reset_and_relogin(
                    account=account, password=password,
                    use_otp=use_otp, totp_secret=totp_secret,
                )
        else:
            # Chưa có driver → đăng nhập bình thường
            ok, msg = login_inside_fpt(
                account=account, password=password,
                use_otp=use_otp, totp_secret=totp_secret,
            )

        if not ok:
            _log(f"Đăng nhập thất bại: {msg}", "error")
            _auto_note_status  = "error"
            _auto_note_running = False
            return

        _log(msg)
        _auto_note_status = "navigating"

        # ── Điều hướng đến trang Bảo Trì ───────────────────────────────────
        ok, msg = navigate_to_bao_tri()
        _log(msg, "info" if ok else "warning")

        _auto_note_status = "running"
        total = len(results_to_note)

        # ── Ghi chú từng hợp đồng ───────────────────────────────────────────
        for i, result in enumerate(results_to_note):
            if _auto_note_cancel:
                _log(f"⛔ Đã dừng tiến trình tại HĐ {i}/{total}")
                _auto_note_status  = "cancelled"
                _auto_note_running = False
                return

            so_hd = result.get("so_hd", "")
            _auto_note_current  = so_hd
            _auto_note_percent  = int((i / total) * 100)

            _log(f"──────── [{i+1}/{total}] HĐ: {so_hd} ────────")
            note_parts = _build_note_contents(result)

            success, note_msg = add_note_to_contract(so_hd, note_parts)

            _auto_note_results.append({
                "so_hd":      so_hd,
                "status":     "success" if success else "failed",
                "message":    note_msg,
                "note_parts": note_parts,
                "time":       time.strftime("%H:%M:%S"),
            })
            _auto_note_progress = i + 1
            _auto_note_percent  = int(((i + 1) / total) * 100)

            # Delay giữa các HĐ để tránh bị block
            time.sleep(2)

        # ── Hoàn tất ─────────────────────────────────────────────────────────
        success_count = sum(1 for r in _auto_note_results if r["status"] == "success")
        fail_count    = total - success_count
        _log(f"═══ Hoàn tất! ✅ {success_count} thành công | ❌ {fail_count} thất bại ═══")

        _auto_note_status  = "done"
        _auto_note_percent = 100
        _auto_note_running = False

    except Exception as e:
        _log(f"Lỗi tổng quát Auto Note: {e}", "error")
        _auto_note_status  = "error"
        _auto_note_running = False
    finally:
        # Lưu vào lịch sử note nếu có kết quả
        if _auto_note_results:
            try:
                success_c = sum(1 for r in _auto_note_results if r.get("status") == "success")
                rec = {
                    "id": f"note_{int(time.time() * 1000)}",
                    "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "total": total if 'total' in locals() else len(_auto_note_results),
                    "success_count": success_c,
                    "fail_count": len(_auto_note_results) - success_c,
                    "status": _auto_note_status,
                    "results": list(_auto_note_results),
                }
                save_note_history_run(rec)
            except Exception as he:
                log.error(f"Lỗi lưu lịch sử note: {he}")

        # Đảm bảo driver được đóng khi xong
        try:
            close_inside_driver()
        except Exception:
            pass


def get_auto_note_state() -> dict:
    """Trả về snapshot trạng thái hiện tại của job Auto Note."""
    return {
        "running":   _auto_note_running,
        "status":    _auto_note_status,
        "progress":  _auto_note_progress,
        "total":     _auto_note_total,
        "percent":   _auto_note_percent,
        "current":   _auto_note_current,
        "logs":      list(_auto_note_log),
        "results":   list(_auto_note_results),
    }


def cancel_auto_note():
    """Gửi lệnh dừng job Auto Note."""
    global _auto_note_cancel
    _auto_note_cancel = True
    _log("⛔ Nhận lệnh dừng từ người dùng...")


import config as _cfg
NOTE_HISTORY_FILE = os.path.join(_cfg.get_app_dir(), "note_history.json")


def load_note_history() -> list[dict]:
    from modules import zstore
    return zstore.load_json(NOTE_HISTORY_FILE, [])


def save_note_history_run(record: dict):
    from modules import zstore
    history = load_note_history()
    history.insert(0, record)
    try:
        zstore.save_json(NOTE_HISTORY_FILE, history)
    except Exception as e:
        log.error(f"Lỗi ghi lịch sử note: {e}")


def clear_note_history():
    from modules import zstore
    zstore.remove(NOTE_HISTORY_FILE)


def get_successful_noted_contracts_24h(hours: float = 24.0) -> set[str]:
    """
    Trả về tập hợp các mã HĐ (so_hd) đã được Auto Note THÀNH CÔNG trong vòng `hours` giờ qua.
    Mã HĐ được chuẩn hóa viết hoa & xén khoảng trắng (upper & strip).
    """
    history = load_note_history()
    noted_contracts = set()
    now = time.time()
    cutoff_time = now - (hours * 3600)

    for run in history:
        ts_str = run.get("timestamp", "")
        if not ts_str:
            continue
        try:
            run_dt = datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S")
            run_ts = run_dt.timestamp()
        except Exception:
            try:
                run_dt = datetime.fromisoformat(ts_str)
                run_ts = run_dt.timestamp()
            except Exception:
                continue

        if run_ts >= cutoff_time:
            for item in run.get("results", []):
                if item.get("status") == "success":
                    so_hd = (item.get("so_hd") or "").strip().upper()
                    if so_hd:
                        noted_contracts.add(so_hd)

    return noted_contracts

