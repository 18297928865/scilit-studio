@echo off
chcp 65001 >nul
title SciLit Studio - 本机与内网启动器 (0.0.0.0:8765)
cd /d "%~dp0"

echo ==============================================================
echo   📚 SciLit Studio 本机与内网 (校园网/局域网) 服务启动器
echo ==============================================================
echo.

python -c "from backend.auth import get_lan_urls; urls = get_lan_urls(8765); print('🖥️  本机浏览器访问地址：\n    http://127.0.0.1:8765\n'); print('📡 同内网 / 校园网 / 实验室 Wi-Fi 其他设备直接打开：'); print('\n'.join('    👉 ' + u for u in urls) if urls else '    (未检测到局域网网卡)')"

echo.
echo --------------------------------------------------------------
echo 💡 重要提示：
echo   1. 若只需查阅云端/本机文献、管理 PDF、零 Token 翻译或使用自填 API Key，
echo      直接双击本脚本即可在内网其他设备上登录 host 使用！
echo   2. 若重启电脑后还需要【免 Key 调用本机 Antigravity】，请打开 Antigravity
echo      并在对话框发送一句：「启动 SciLit Studio」（自动刷新当次动态令牌）。
echo --------------------------------------------------------------
echo 正在启动服务并打开本机页面（保持本窗口最小化即可持续供内网访问）...
echo.

start "" "http://127.0.0.1:8765"
python server.py
pause
