@echo off
title NextSu Ai HCM-DNI - MYBAE AUTO Dashboard
color 0A
cd /d "%~dp0"

echo =====================================================
echo      NextSu Ai HCM-DNI - MYBAE AUTO DASHBOARD
echo =====================================================
echo.

REM Kiem tra Node.js cho tinh nang Mail ^> Zalo Alert (khong chan MYBAE neu thieu)
set "NODE_FOUND=0"
if defined ZALO_NODE_BIN (
    if exist "%ZALO_NODE_BIN%" set "NODE_FOUND=1"
)
if "%NODE_FOUND%"=="0" (
    where node >nul 2>&1
    if %errorlevel%==0 set "NODE_FOUND=1"
)

if "%NODE_FOUND%"=="0" (
    echo [CANH BAO] Khong tim thay Node.js ^(^>= 18 LTS^).
    echo            Tinh nang Mail ^> Zalo Alert se tam tat, MYBAE AUTO van chay binh thuong.
    echo            Cai Node.js LTS hoac dat bien ZALO_NODE_BIN trong .env de bat Zalo Alert.
    echo.
) else (
    if not exist "services\zalo_alert\node_modules\" (
        if /I "%ZALO_AUTO_INSTALL%"=="true" (
            echo [*] Dang cai thu vien Node cho Zalo Alert ^(npm ci --omit=dev --ignore-scripts^)...
            call npm --prefix services\zalo_alert ci --omit=dev --ignore-scripts
        ) else (
            echo [CANH BAO] Chua co thu vien services\zalo_alert\node_modules.
            echo            De dung Mail ^> Zalo Alert, chay lenh sau 1 lan:
            echo            npm --prefix services\zalo_alert ci --omit=dev --ignore-scripts
            echo.
        )
    )
    if not exist "frontend\dist\index.html" (
        echo [*] Chua co ban build frontend\dist — dang build tu dong...
        if not exist "frontend\node_modules\" call npm --prefix frontend install
        call npm --prefix frontend run build
    )
)

echo [*] Dang khoi dong Web Dashboard ^(KPIs Tong Quan + Lich Truc + Ton TK-BT + QA/QS + Zalo^)...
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
