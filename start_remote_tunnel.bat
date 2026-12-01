@echo off
chcp 65001 >nul
title SciLit Studio - 外网 HTTPS 远程隧道启动器
cd /d "%~dp0"

echo ==============================================================
echo   🚀 SciLit Studio 外网 HTTPS 远程访问隧道启动器
echo ==============================================================
echo.

REM 1. 检查 8765 端口本地服务是否已运行，若未运行则后台自动拉起 server.py
powershell -NoProfile -Command "try { Invoke-WebRequest -Uri 'http://127.0.0.1:8765/api/status' -TimeoutSec 2 -UseBasicParsing | Out-Null; exit 0 } catch { exit 1 }"
if %errorlevel% neq 0 (
    echo [1/2] 正在后台启动本地 SciLit Studio 服务 ^(0.0.0.0:8765^)...
    start "SciLit Studio Backend" /min cmd /c "python server.py"
    timeout /t 3 /nobreak >nul
) else (
    echo [1/2] 本地 SciLit Studio 服务 ^(8765 端口^) 已在运行中。
)

echo.
echo [2/2] 正在通过系统自带 SSH 建立免配置 HTTPS 公网加密隧道...
echo --------------------------------------------------------------
echo 请复制下方出现的  https://xxxxxxxx.app.lhr.life  地址：
echo   方式 A（最省事）：手机 / 任意外网电脑直接浏览器打开该 https 地址，登录 host 即可！
echo   方式 B（GitHub Pages 桥接）：
echo       1. 打开 https://18297928865.github.io/scilit-studio/
echo       2. 点击右上角【🔐 账号】
echo       3. 在顶部【🌐 连接服务器地址】填入该 https 地址并点【连接测试】
echo       4. 使用账号 host 登录即可查看本机文献并调用本机 Antigravity！
echo --------------------------------------------------------------
echo ^(保持本窗口开启即可维持外网连接，关闭窗口即断开外网隧道^)
echo.

ssh.exe -T -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -R 80:127.0.0.1:8765 nokey@localhost.run
pause
