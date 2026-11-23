@echo off
title NextSu Ai HCM-DNI - MYBAE AUTO Dashboard
color 0A
cd /d "%~dp0"

echo =====================================================
echo      NextSu Ai HCM-DNI - MYBAE AUTO DASHBOARD
echo =====================================================
echo.
echo [*] Dang khoi dong Web Dashboard...
echo [*] Trinh duyet se tu dong mo http://localhost:5000
echo.

where python >nul 2>&1
if %errorlevel%==0 (
    python app.py
) else (
    where py >nul 2>&1
    if %errorlevel%==0 (
        echo [*] Khong tim thay "python", dang chay bang "py"...
        py app.py
    ) else (
        echo [LOI] Khong tim thay Python tren may. Vui long cai dat Python 3.10+
    )
)

echo.
pause
