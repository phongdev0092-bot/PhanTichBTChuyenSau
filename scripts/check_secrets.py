"""
scripts/check_secrets.py — Kiểm tra chuỗi giống bí mật trong repo / thư mục sắp đóng gói.
- TUYỆT ĐỐI không in giá trị bí mật ra stdout/stderr (chỉ in tên file, dòng, loại quy tắc).
- Exit code 0 nếu sạch; exit code 1 nếu phát hiện chuỗi nghi ngờ bí mật.

Cách dùng:
  python scripts/check_secrets.py                  # Quét mã nguồn repo
  python scripts/check_secrets.py --packaging      # Quét riêng phạm vi đóng gói (.spec + templates + static + frontend/dist + app.py + config.py + modules)
"""
from __future__ import annotations

import argparse
import os
import re
import sys

# Các mẫu nhận diện bí mật (chỉ dùng để phát hiện, không bao giờ in matched value)
SECRET_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("POSTGRES_URL_WITH_PASSWORD", re.compile(r"postgres(?:ql)?(?:\+\w+)?://[^:\s'\"]+:[^@\s'\"]+@")),
    ("SUPABASE_KEY_LITERAL", re.compile(r"sb_(?:publishable|secret)_[A-Za-z0-9_-]{12,}")),
    ("JWT_TOKEN_LITERAL", re.compile(r"eyJhbGciOi[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")),
    ("PRIVATE_KEY_HEADER", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    (
        "TOTP_BASE32_LITERAL",
        re.compile(r"(?i)\b(?:totp|otp_secret|2fa|secret)\w*\s*[:=]\s*['\"][A-Z2-7]{16,32}['\"]"),
    ),
    (
        "PASSWORD_ASSIGNMENT",
        re.compile(
            r"(?i)\b(?:[a-z0-9_]*password|smtp_pass)\s*=\s*['\"](?!replace-with|fake|test|dummy|<|\{|your_|example)[^'\"]{4,}['\"]"
        ),
    ),
    (
        "HARDCODED_SECRET_ASSIGNMENT",
        re.compile(
            r"\b(EMAIL_PASSWORD|INSIDE_PASSWORD|TOTP_SECRET|SUPABASE_KEY|SECRET_KEY|"
            r"AUTH_SECRET_KEY|SMTP_PASS|SHEET_WEBHOOK_SECRET|API_KEY|API_SECRET|"
            r"ACCESS_TOKEN|PRIVATE_KEY)\s*=\s*['\"](?!replace-with|fake|test|dummy|<|\{)[^'\"]{4,}['\"]"
        ),
    ),
    ("KNOWN_PASS_DOCSTRING_EXAMPLE", re.compile(r"Benngo@@\d{4}")),
]

SPEC_ENV_BUNDLE_RE = re.compile(r"\(\s*['\"]\.env['\"]\s*,")

SKIP_DIRS = {
    ".git",
    "node_modules",
    "__pycache__",
    "build",
    "dist",
    "logs",
    "debug_shots",
    "downloads",
    "graphify-out",
    ".venv",
    "venv",
}

SKIP_FILES = {
    ".env",
    ".env.local",
    ".env.example",
    "package-lock.json",
    "accounts.json",
    "user_config.json",
    "check_secrets.py",
}

BINARY_EXTS = {
    ".zst", ".pkl", ".exe", ".dll", ".pyd", ".png", ".jpg", ".jpeg", ".gif",
    ".ico", ".pdf", ".svg", ".woff", ".woff2", ".ttf", ".zip", ".apk", ".pyc",
}


def _scan_file(path: str, is_spec: bool = False) -> list[tuple[str, int, str]]:
    findings: list[tuple[str, int, str]] = []
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for lineno, line in enumerate(f, 1):
                if is_spec and SPEC_ENV_BUNDLE_RE.search(line):
                    findings.append((path, lineno, "SPEC_BUNDLES_DOTENV"))
                for rule_name, regex in SECRET_RULES:
                    if regex.search(line):
                        findings.append((path, lineno, rule_name))
    except OSError:
        pass
    return findings


def _walk_dir(base_dir: str, include_dist_frontend: bool = False) -> list[tuple[str, int, str]]:
    findings: list[tuple[str, int, str]] = []
    for root, dirs, files in os.walk(base_dir):
        norm_root = os.path.normpath(root)
        dirs[:] = [
            d for d in dirs
            if d not in SKIP_DIRS or (include_dist_frontend and d == "dist" and norm_root.endswith("frontend"))
        ]
        for fn in files:
            if fn in SKIP_FILES:
                continue
            _, ext = os.path.splitext(fn.lower())
            if ext in BINARY_EXTS:
                continue
            full_path = os.path.join(root, fn)
            findings.extend(_scan_file(full_path, is_spec=fn.endswith(".spec")))
    return findings


def scan_packaging(repo_root: str) -> list[tuple[str, int, str]]:
    findings: list[tuple[str, int, str]] = []
    single_files = [
        os.path.join(repo_root, "MYBAE_AUTO.spec"),
        os.path.join(repo_root, "app.py"),
        os.path.join(repo_root, "config.py"),
    ]
    for fp in single_files:
        if os.path.isfile(fp):
            findings.extend(_scan_file(fp, is_spec=fp.endswith(".spec")))

    dirs_to_pack = [
        os.path.join(repo_root, "modules"),
        os.path.join(repo_root, "templates"),
        os.path.join(repo_root, "static"),
        os.path.join(repo_root, "frontend", "dist"),
    ]
    for dp in dirs_to_pack:
        if os.path.isdir(dp):
            findings.extend(_walk_dir(dp, include_dist_frontend=True))
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Pre-packaging & repository secret scanner")
    parser.add_argument(
        "--all",
        action="store_true",
        help="Quét toàn bộ mã nguồn repo (mặc định nếu không truyền --packaging)",
    )
    parser.add_argument(
        "--packaging",
        action="store_true",
        help="Chỉ quét phạm vi sẽ đóng gói vào .exe (spec, app.py, config.py, modules, templates, static, frontend/dist)",
    )
    args = parser.parse_args()

    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    findings = scan_packaging(repo_root) if args.packaging else _walk_dir(repo_root)

    if findings:
        print(f"[BLOCKED] Phát hiện {len(findings)} vị trí nghi ngờ chứa bí mật (không in giá trị):")
        for path, lineno, rule in findings:
            rel = os.path.relpath(path, repo_root)
            print(f"  - {rel}:{lineno} [{rule}]")
        return 1

    scope = "phạm vi đóng gói (.exe)" if args.packaging else "toàn bộ mã nguồn"
    print(f"[OK] Không phát hiện chuỗi bí mật nào trong {scope}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
