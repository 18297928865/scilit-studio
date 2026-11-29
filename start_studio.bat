@echo off
chcp 65001 >nul
title SciLit Studio - 博士生文献精译与汇报工作台
cd /d "%~dp0"
echo ============================================================
echo   SciLit Studio · 博士生文献精译、批注与 AI 汇报工作台
echo   正在启动本地服务: http://127.0.0.1:8765
echo ============================================================
start "" "http://127.0.0.1:8765"
python server.py
pause
